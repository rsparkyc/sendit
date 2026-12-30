/**
 * The list a dropdown opens: the app's own, in place of the browser's (a system menu that looks different in every one).
 *
 * A dropdown stays a plain <select>. It holds the options, the value, the label and `disabled`, and tells of a change
 * as it always did, so whoever makes or fills one needs to know nothing of this. `ownSelects` takes over the presses
 * and keys that would open the browser's list, for every <select> on the page, those made later too. There is one
 * list for all of them, in the page only while it is open, so a row with a dropdown costs no more than its <select>.
 *
 * While it is open the list has the focus (a listbox that names its active option) and keeps its keys, presses and
 * wheel to itself. It is put inside the window, dialog or popover its dropdown is in: a dialog makes everything
 * outside it dead, and a popover closes on a press outside it. It shows in the page's top layer, so nothing clips it.
 */
import { el } from './dom';

const GAP = 2;
const EDGE = 4;
/** How tall it gets at most, px. */
const TALLEST = 380;
/** A pause in typing after which the next letter starts over, ms. */
const PAUSE = 900;
/** How far a press has to go to be a drag, px: a list that opens under the pointer is not chosen from by letting go. */
const DRAG = 5;

interface Box { left: number; top: number; right: number; bottom: number }

/** Where the list goes: under its box, or over it when it does not fit there and there is more room; always on the screen. */
export function placeList(box: Box, list: { width: number; height: number }, view: { width: number; height: number }): { left: number; top: number; height: number } {
  const below = view.height - EDGE - GAP - box.bottom, above = box.top - GAP - EDGE;
  const up = list.height > below && above > below;
  const height = Math.max(0, Math.min(list.height, TALLEST, up ? above : below));
  return {
    left: Math.max(EDGE, Math.min(view.width - EDGE - list.width, box.left)),
    top: up ? box.top - GAP - height : box.bottom + GAP,
    height,
  };
}

/** An option as the keys see it. */
export interface Choice { text: string; disabled: boolean }

/** The option `n` further on that can be chosen, or the last such one on the way. */
export function stepChoice(all: readonly Choice[], from: number, n: number): number {
  const dir = Math.sign(n);
  let at = from;
  for (let k = from + dir, left = Math.abs(n); k >= 0 && k < all.length && left > 0; k += dir) {
    if (all[k].disabled) continue;
    at = k;
    left--;
  }
  return at;
}

/**
 * The option that what was typed stands for: the next that starts with it, else the next with a word that does ("2" or
 * "geo" for "2. Geostationary"). One letter again and again goes through those that start with it. -1: none.
 */
export function findChoice(all: readonly Choice[], typed: string, from: number): number {
  const same = [...typed].every((c) => c === typed[0]);
  const want = (same ? typed[0] : typed).toLowerCase();
  const first = same ? from + 1 : Math.max(0, from);
  const texts = all.map((c) => c.text.toLowerCase());
  const starts = (t: string) => t.startsWith(want);
  const word = (t: string) => t.split(/[\s(/·–-]+/).some((w, i, ws) => ws.slice(i).join(' ').startsWith(want));
  for (const fits of [starts, word]) {
    for (let k = 0; k < all.length; k++) {
      const i = (first + k) % all.length;
      if (!all[i].disabled && fits(texts[i])) return i;
    }
  }
  return -1;
}

const list = 'document' in globalThis ? el('div', { className: 'ui-list', id: 'ui-list', tabIndex: -1 }) : null!;

interface Open {
  select: HTMLSelectElement;
  /** What is in it, to tell whether that changed. */
  key: string;
  /** The options shown, and a line for each. */
  options: HTMLOptionElement[];
  rows: HTMLElement[];
  choices: Choice[];
  active: number;
  /** Where the press that opened it was, while that is held; null: not opened by one, or let go. */
  press: { x: number; y: number; far: boolean } | null;
  box: DOMRect;
  frame: number;
  watch: MutationObserver;
}
let now: Open | null = null;
let typed = '', typedAt = 0;

const ours = (t: EventTarget | null): HTMLSelectElement | null => (t instanceof HTMLSelectElement && !t.multiple && t.size <= 1 ? t : null);

function nameOf(s: HTMLSelectElement): string {
  const label = s.labels?.[0];
  if (s.ariaLabel) return s.ariaLabel;
  if (label) {
    const copy = label.cloneNode(true) as HTMLElement;
    for (const x of copy.querySelectorAll('select')) x.remove();
    if (copy.textContent!.trim()) return copy.textContent!.trim();
  }
  return s.title;
}

/** Everything about the options that shows. */
const keyOf = (s: HTMLSelectElement): string => [...s.options].map((o) => `${o.value}\n${o.textContent}\n${o.disabled}${o.hidden}${o.title}\n${o.parentElement instanceof HTMLOptGroupElement ? `${o.parentElement.label}${o.parentElement.disabled}` : ''}`).join('\n\n');

/** Write the options into the list. */
function fill(o: Open): void {
  o.key = keyOf(o.select);
  o.options = [];
  o.rows = [];
  o.choices = [];
  list.replaceChildren();
  const add = (into: HTMLElement, x: HTMLOptionElement, off: boolean) => {
    if (x.hidden) return;
    // (The planner's body lists set a moon in from its planet with spaces.)
    const row = el('div', { className: `ui-list-row${/^\s/.test(x.textContent!) ? ' in' : ''}`, id: `ui-list-${o.rows.length}`, textContent: x.label || '\u00a0', title: x.title });
    row.setAttribute('role', 'option');
    if (off || x.disabled) row.setAttribute('aria-disabled', 'true');
    into.append(row);
    o.options.push(x);
    o.rows.push(row);
    o.choices.push({ text: x.label, disabled: off || x.disabled });
  };
  for (const c of o.select.children) {
    if (c instanceof HTMLOptionElement) add(list, c, false);
    else if (c instanceof HTMLOptGroupElement && !c.hidden) {
      const g = el('div', { className: 'ui-list-group' }, el('div', { className: 'ui-list-head', textContent: c.label }));
      g.setAttribute('role', 'group');
      g.setAttribute('aria-label', c.label);
      g.firstElementChild!.setAttribute('aria-hidden', 'true');
      for (const x of c.children) if (x instanceof HTMLOptionElement) add(g, x, c.disabled);
      list.append(g);
    }
  }
  mark(o);
}

/** Show which one is chosen: the select's, whoever set it. */
function mark(o: Open): void {
  const at = o.options.indexOf(o.select.selectedOptions[0]);
  o.rows.forEach((r, i) => { if (r.getAttribute('aria-selected') !== String(i === at)) r.setAttribute('aria-selected', String(i === at)); });
}

function activate(o: Open, i: number, scroll: 'near' | 'middle' | 'no' = 'near'): void {
  o.rows[o.active]?.classList.remove('active');
  o.active = i;
  const r = o.rows[i];
  if (!r) {
    list.removeAttribute('aria-activedescendant');
    return;
  }
  r.classList.add('active');
  list.setAttribute('aria-activedescendant', r.id);
  if (scroll === 'no') return;
  // (Not scrollIntoView: that also scrolls what the list stands in.)
  const a = r.getBoundingClientRect(), b = list.getBoundingClientRect(), pad = 4;
  const top = b.top + list.clientTop + pad, bottom = b.bottom - list.clientTop - pad;
  if (scroll === 'middle') list.scrollTop += (a.top + a.bottom - top - bottom) / 2;
  else if (i === 0) list.scrollTop = 0;
  else if (a.top < top) list.scrollTop -= top - a.top;
  else if (a.bottom > bottom) list.scrollTop += a.bottom - bottom;
}

function place(o: Open): void {
  o.box = o.select.getBoundingClientRect();
  const at = list.scrollTop;
  list.style.maxHeight = 'none';
  list.style.minWidth = `${o.box.width}px`;
  const p = placeList(o.box, { width: list.offsetWidth, height: list.offsetHeight }, { width: innerWidth, height: innerHeight });
  Object.assign(list.style, { left: `${p.left}px`, top: `${p.top}px`, maxHeight: `${p.height}px` });
  list.scrollTop = at;
}

/** Close it and choose nothing. */
export function closeList(refocus = true): void {
  const o = now;
  if (!o) return;
  now = null;
  cancelAnimationFrame(o.frame);
  o.watch.disconnect();
  o.select.removeAttribute('aria-expanded');
  o.select.removeAttribute('aria-controls');
  if (refocus && o.select.isConnected) o.select.focus({ preventScroll: true });
  list.remove();
}

/** Open the list of a dropdown, as a press on it does. */
export function openList(select: HTMLSelectElement, press: { x: number; y: number } | null = null): void {
  closeList(false);
  if (select.disabled || !select.options.length || select.closest('[inert]')) return;
  const o: Open = { select, key: '', options: [], rows: [], choices: [], active: -1, press: press && { ...press, far: false }, box: select.getBoundingClientRect(), frame: 0, watch: new MutationObserver(() => changed(o)) };
  now = o;
  typed = '';
  fill(o);
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', nameOf(select));
  list.setAttribute('popover', 'manual');
  select.setAttribute('aria-expanded', 'true');
  select.setAttribute('aria-controls', list.id);
  (select.closest('dialog, [popover], .float-win') ?? document.fullscreenElement ?? document.body).append(list);
  list.showPopover();
  place(o);
  list.focus({ preventScroll: true });
  activate(o, o.options.indexOf(select.selectedOptions[0]), 'middle');
  o.watch.observe(select, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['disabled', 'hidden', 'label', 'value', 'title'] });
  const follow = () => {
    if (now !== o) return;
    // Its window was closed or folded, or something else took the focus.
    if (!list.isConnected || !select.checkVisibility() || document.activeElement !== list) return closeList(false);
    const b = select.getBoundingClientRect();
    if (b.left !== o.box.left || b.top !== o.box.top || b.width !== o.box.width || b.height !== o.box.height) place(o);
    mark(o);
    o.frame = requestAnimationFrame(follow);
  };
  o.frame = requestAnimationFrame(follow);
}

/** The options were changed under it. The one the player is at stays, if it is still there. */
function changed(o: Open): void {
  if (now !== o) return;
  if (o.select.disabled || !o.select.options.length) return closeList();
  if (keyOf(o.select) === o.key) {
    // (Written anew, the same: the lines stand for the new ones.)
    o.options = [...o.select.options].filter((x) => !x.hidden && !(x.parentElement as HTMLElement).hidden);
    return;
  }
  const at = o.options[o.active]?.value;
  fill(o);
  place(o);
  o.active = -1;
  activate(o, o.options.findIndex((x) => x.value === at));
}

function choose(o: Open, i: number): void {
  const x = o.options[i];
  if (!x || o.choices[i].disabled) return;
  const { select } = o;
  closeList();
  // (Getting the focus back may have made it write its options anew.)
  const to = x.isConnected ? x : [...select.options].find((y) => y.value === x.value);
  if (!to || to.selected) return;
  to.selected = true;
  select.dispatchEvent(new Event('input', { bubbles: true }));
  select.dispatchEvent(new Event('change', { bubbles: true }));
}

function type(o: Open, letter: string): void {
  const t = performance.now();
  typed = t - typedAt > PAUSE ? letter : typed + letter;
  typedAt = t;
  const i = findChoice(o.choices, typed, o.active);
  if (i >= 0) activate(o, i);
}

const letterOf = (e: KeyboardEvent) => ([...e.key].length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey ? e.key : '');

/** A key on a closed dropdown: whatever would open the browser's list, or choose without showing what there is. */
function closedKey(e: KeyboardEvent): void {
  const select = ours(e.target);
  if (!select || select.disabled || e.isComposing) return;
  const letter = letterOf(e);
  if (e.ctrlKey || e.metaKey || !(letter || ['Enter', 'ArrowDown', 'ArrowUp', 'Home', 'End', 'PageUp', 'PageDown', 'F4'].includes(e.key))) return;
  e.preventDefault();
  e.stopPropagation();
  if (e.repeat && (letter === ' ' || e.key === 'Enter')) return;
  openList(select);
  if (!now) return;
  if (e.key === 'Home' || e.key === 'End') openKey(e);
  else if (letter.trim()) type(now, letter);
}

function openKey(e: KeyboardEvent): void {
  const o = now;
  if (!o || e.isComposing) return;
  if (e.key === 'Tab') {
    // As in a system menu: the one it is at is taken, and the focus goes on from the dropdown (the event goes on too).
    e.stopPropagation();
    choose(o, o.active);
    closeList();
    const dialog = o.select.closest('dialog');
    if (dialog) {
      e.preventDefault();
      o.select.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: e.shiftKey, bubbles: true, cancelable: true }));
    }
    return;
  }
  e.stopPropagation(); // not the window's, the dialog's or the map's
  const go = (n: number, from = o.active) => activate(o, stepChoice(o.choices, from, n));
  const letter = letterOf(e);
  const spelling = letter === ' ' && typed !== '' && performance.now() - typedAt < PAUSE;
  if (e.key === 'Escape') closeList();
  else if (e.key === 'Enter' || (letter === ' ' && !spelling)) { if (!e.repeat) { if (o.active < 0) closeList(); else choose(o, o.active); } }
  else if (e.key === 'ArrowUp' && e.altKey) choose(o, o.active);
  else if (e.key === 'ArrowDown') go(1);
  else if (e.key === 'ArrowUp') { if (o.active < 0) go(-1, o.rows.length); else go(-1); }
  else if (e.key === 'PageDown') go(10);
  else if (e.key === 'PageUp') go(-10, o.active < 0 ? o.rows.length : o.active);
  else if (e.key === 'Home') go(1, -1);
  else if (e.key === 'End') go(-1, o.rows.length);
  else if (letter) type(o, letter);
  else return;
  e.preventDefault();
}

const rowAt = (o: Open, t: EventTarget | null): number => (t instanceof Element ? o.rows.indexOf(t.closest<HTMLElement>('.ui-list-row')!) : -1);

/** The click that ends a press which chose something is not one on what the list was over. */
function swallowClick(): void {
  const stop = (e: Event) => { e.stopPropagation(); e.preventDefault(); };
  window.addEventListener('click', stop, { capture: true, once: true });
  setTimeout(() => window.removeEventListener('click', stop, true));
}

/** Give every <select> of the page the app's list. Once per page, before anything else listens. */
export function ownSelects(): void {
  document.addEventListener('mousedown', (e) => {
    const select = ours(e.target);
    if (!select || e.button !== 0) return;
    e.preventDefault(); // the browser's list
    if (now?.select === select) closeList();
    else openList(select, { x: e.clientX, y: e.clientY });
  }, true);
  document.addEventListener('keydown', closedKey, true);

  // A press anywhere else closes it, and does what it does there; on a dialog's backdrop it only closes the list.
  document.addEventListener('pointerdown', (e) => {
    if (!now || list.contains(e.target as Node) || e.target === now.select) return;
    if (e.target === now.select.closest('dialog')) e.stopPropagation();
    closeList();
  }, true);
  // What it stands in was scrolled away under it. (A scroll from before it opened is told of only now: that moved nothing.)
  document.addEventListener('scroll', (e) => {
    if (!now || !(e.target instanceof Node) || e.target === list || !e.target.contains(now.select)) return;
    const b = now.select.getBoundingClientRect();
    if (b.top !== now.box.top || b.left !== now.box.left) closeList();
  }, true);
  window.addEventListener('blur', () => closeList());

  // Pressed on the box, dragged into the list and let go: that one. Let go on the box: it stays open.
  document.addEventListener('pointermove', (e) => {
    const p = now?.press;
    if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > DRAG) p.far = true;
  }, true);
  document.addEventListener('mouseup', (e) => {
    const o = now;
    if (!o || e.button !== 0) return;
    const { press } = o;
    o.press = null;
    const inList = list.contains(e.target as Node);
    if (!press) {
      // A press in the list itself.
      const i = inList ? rowAt(o, e.target) : -1;
      if (i >= 0 && !o.choices[i].disabled) {
        swallowClick();
        choose(o, i);
      }
      return;
    }
    if (!press.far || e.target === o.select) return;
    if (!inList) {
      swallowClick();
      closeList();
      return;
    }
    const i = rowAt(o, e.target);
    if (i >= 0 && !o.choices[i].disabled) {
      swallowClick();
      choose(o, i);
    }
  }, true);

  // The pointer over the list. (Only a move that is one: the list scrolled by a key moves under a pointer at rest.)
  list.addEventListener('pointermove', (e) => {
    if (!now || (!e.movementX && !e.movementY)) return;
    const i = rowAt(now, e.target);
    if (i >= 0 && i !== now.active && !now.choices[i].disabled) activate(now, i, 'no');
  });
  list.addEventListener('mousedown', (e) => { if (e.target !== list) e.preventDefault(); });
  list.addEventListener('keydown', openKey);
  list.addEventListener('wheel', (e) => {
    e.stopPropagation(); // not the map's or a plot's
    if (list.scrollHeight <= list.clientHeight) e.preventDefault();
  }, { passive: false });
  for (const t of ['pointerdown', 'click', 'dblclick', 'contextmenu'] as const) list.addEventListener(t, (e) => e.stopPropagation());
}
