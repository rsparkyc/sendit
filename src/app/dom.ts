/**
 * Plain-DOM helpers shared by the panels. The UI stays framework-free: each
 * panel builds its elements once and updates them in place from the store,
 * never rebuilding an input that has focus (so typing and dragging are never
 * interrupted). With a single store and a handful of panels that is simpler
 * than adopting a UI library, and keeps the bundle to three.js plus our code.
 */
import { deriveMeta } from './body-meta';
import { BODIES } from './physics';

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> & { dataset?: Record<string, string> } = {}, ...children: (Node | string | null | undefined | false)[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  const { dataset, ...rest } = props;
  Object.assign(e, rest);
  if (dataset) for (const [k, v] of Object.entries(dataset)) e.dataset[k] = v;
  for (const c of children) if (c !== null && c !== undefined && c !== false) e.append(c);
  return e;
}

export function esc(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}

/** A time (or a text that ends in one) as HTML that breaks, if it must, between the day and the time of day only: never in 2028-06-12. */
export function dayAndTime(text: string): string {
  return text.replace(/(\d{4}-\d\d-\d\d|T[+−-]\d+d) (\S+(?: (?:UTC|TDB))?)$/, (_, day: string, time: string) => `<span class="nowrap">${day}</span> <span class="nowrap">${time}</span>`);
}

/** Set an input's value unless the user is editing it. */
export function setValue(input: HTMLInputElement | HTMLSelectElement, v: string): void {
  if (document.activeElement === input) return;
  if (input.value !== v) input.value = v;
}

export function setText(e: HTMLElement, text: string): void {
  if (e.textContent !== text) e.textContent = text;
}

const meta = deriveMeta(BODIES);

/**
 * Parent planet of each body for grouping: the data's `parent` field, else the
 * derived parent when that is not the root (the Moon has no `parent` in the
 * data; it is grouped under the Earth by its Hill sphere).
 */
export function groupParent(i: number): number {
  const b = BODIES[i];
  if (b.parentId) return BODIES.findIndex((x) => x.id === b.parentId);
  const p = meta[i].parent;
  return p >= 0 && meta[p].parent >= 0 ? p : -1;
}

/**
 * Fill a select with every body, moons grouped under their planet
 * (optgroup labeled with the planet, planet first). Values are body indices
 * unless `value` maps them (e.g. to ids); `options` gives a body other labels, or more than one option.
 */
export function fillBodySelect(sel: HTMLSelectElement, value: (i: number) => string = String, extra: { value: string; label: string }[] = [], options: (i: number) => { value: string; label: string }[] = (i) => [{ value: value(i), label: BODIES[i].name }]): void {
  sel.replaceChildren();
  for (const x of extra) sel.append(el('option', { value: x.value, textContent: x.label }));
  const opts = (i: number, indent = '') => options(i).map((o) => el('option', { value: o.value, textContent: indent + o.label }));
  const moons = new Map<number, number[]>();
  BODIES.forEach((_, i) => {
    const p = groupParent(i);
    if (p >= 0) moons.set(p, [...(moons.get(p) ?? []), i]);
  });
  BODIES.forEach((b, i) => {
    if (groupParent(i) >= 0) return;
    const ms = moons.get(i);
    if (!ms) {
      sel.append(...opts(i));
      return;
    }
    const g = el('optgroup', { label: `${b.name} system` });
    g.append(...opts(i));
    for (const m of ms) g.append(...opts(m, '  '));
    sel.append(g);
  });
}

/** A text with dates in it as HTML that never breaks inside a date. */
export const wholeDays = (text: string): string => esc(text).replace(/\d{4}-\d\d-\d\d/g, '<span class="nowrap">$&</span>');

/** Mission elapsed time, e.g. "T+2d 03:14:05.2" (s may be negative). */
export function formatMet(s: number, decimals = 1): string {
  if (!Number.isFinite(s)) return '—';
  const sign = s < 0 ? '−' : '+';
  const q = 10 ** decimals;
  let a = Math.round(Math.abs(s) * q) / q; // round first so 59.96 s shows as 01:00.0, not 00:60.0
  const d = Math.floor(a / 86400);
  a -= d * 86400;
  const h = Math.floor(a / 3600);
  a -= h * 3600;
  const m = Math.floor(a / 60);
  a -= m * 60;
  const sec = a.toFixed(decimals).padStart(decimals ? 3 + decimals : 2, '0');
  return `T${sign}${d ? `${d}d ` : ''}${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${sec}`;
}

/**
 * Parse a duration typed by the player: "3600", "1h 30m", "2d 4h", "01:30:00",
 * "T+1d 02:00:00", with optional sign. Returns seconds or null.
 */
export function parseDuration(text: string): number | null {
  let s = text.trim().replace(/^T/i, '').replace(/−/g, '-');
  let sign = 1;
  if (s.startsWith('-')) { sign = -1; s = s.slice(1); } else if (s.startsWith('+')) s = s.slice(1);
  s = s.trim();
  if (s === '') return null;
  if (/^\d+(\.\d+)?$/.test(s)) return sign * Number(s);
  let total = 0;
  let rest = s;
  const dm = /^(\d+(?:\.\d+)?)\s*d\s*/i.exec(rest);
  if (dm) { total += Number(dm[1]) * 86400; rest = rest.slice(dm[0].length); }
  const clock = /^(\d+):(\d{1,2})(?::(\d{1,2}(?:\.\d+)?))?$/.exec(rest);
  if (clock) return sign * (total + Number(clock[1]) * 3600 + Number(clock[2]) * 60 + Number(clock[3] ?? 0));
  const unitRe = /(\d+(?:\.\d+)?)\s*(d|h|m|s)\s*/iy;
  let pos = 0;
  while (pos < rest.length) {
    unitRe.lastIndex = pos;
    const m = unitRe.exec(rest);
    if (!m) return null;
    total += Number(m[1]) * { d: 86400, h: 3600, m: 60, s: 1 }[m[2].toLowerCase() as 'd' | 'h' | 'm' | 's'];
    pos = unitRe.lastIndex;
  }
  return sign * total;
}

/** A panel: a labeled section, put into a window as it is or behind a fold of its own (folds.ts). */
export function section(title: string, cls: string, ...children: (Node | string | null)[]): HTMLElement {
  const s = el('section', { className: `panel ed ${cls}` }, el('div', { className: 'sec-body' }, ...children));
  s.setAttribute('aria-label', title);
  return s;
}

/** What a modal does besides showModal: a click on its backdrop closes it (unless the press began inside, as when selecting text), and Tab stays within it. */
export function modalBehavior(root: HTMLDialogElement): void {
  const outside = (e: MouseEvent) => {
    if (e.target !== root) return false; // the box itself is the target only outside its content
    const r = root.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  let pressed = false;
  root.addEventListener('pointerdown', (e) => { pressed = outside(e); });
  root.addEventListener('click', (e) => { if (pressed && outside(e)) root.close(); });
  root.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab') return;
    const f = [...root.querySelectorAll<HTMLElement>('button, input, select, [tabindex="0"], a[href]')].filter((x) => x.offsetParent !== null);
    if (!f.length) return;
    // Every step, not only the wrap: Safari's own Tab skips buttons and would leave the modal.
    e.preventDefault();
    const at = f.indexOf(document.activeElement as HTMLElement);
    f[e.shiftKey ? (at <= 0 ? f.length : at) - 1 : (at + 1) % f.length].focus();
  });
}

const summaries = new WeakMap<HTMLElement, HTMLElement>();
/** The element that holds a panel's one-line summary (shown on its fold line). */
export function summaryOf(panel: HTMLElement): HTMLElement {
  let e = summaries.get(panel);
  if (!e) summaries.set(panel, (e = el('span', { className: 'ui-fold-note' })));
  return e;
}

/** What is in a panel, in one line, for when it is folded away. */
export function setSummary(panel: HTMLElement, text: string): void {
  setText(summaryOf(panel), text);
}

/** The one button (window.css `ui-btn`); `cls`: `primary`, `small` (and with it `tight`, in a narrow row), `icon`, and with it `grip` for what something is dragged by, `link` in a line of text, to go to another place in the app; `props`: its title, aria-label and so on. */
export function button(text: string, onClick: ((e: MouseEvent) => void) | null, cls = '', props: Partial<Omit<HTMLButtonElement, 'dataset'>> = {}): HTMLButtonElement {
  const b = el('button', { className: `ui-btn ${cls}`.trim(), textContent: text, type: 'button', ...props });
  b.onclick = onClick;
  return b;
}

/** The same as HTML, for a panel that writes itself anew: `attrs` is more attributes, HTML already. */
export const buttonHtml = (text: string, cls = '', attrs = ''): string => `<button type="button" class="${`ui-btn ${cls}`.trim()}"${attrs && ` ${attrs}`}>${esc(text)}</button>`;

type ButtonProps = Partial<Omit<HTMLButtonElement, 'dataset'>> & { dataset?: Record<string, string> };

/**
 * The one entry of a list that is pressed (window.css `ui-entry`): to pick it (`aria-pressed`, or the role `radio` and `aria-checked`),
 * or to open what is under it (`aria-expanded`). It has its list's font, and the list's CSS places its columns. `cls`: `box` for an
 * option that stands by itself, its name in a <b> and what is said of it in spans.
 */
export function entryButton(content: (Node | string)[], onClick: ((e: MouseEvent) => void) | null, cls = '', props: ButtonProps = {}): HTMLButtonElement {
  const b = el('button', { className: `ui-entry ${cls}`.trim(), type: 'button', ...props }, ...content);
  b.onclick = onClick;
  return b;
}

/** The one clock that is pressed to be read another way (window.css `ui-clock`), in the font and color of where it stands. For a time in a text or a table: `timeEl` (time-el.ts). */
export function clockButton(text: string, onClick: ((e: MouseEvent) => void) | null, cls = '', props: ButtonProps = {}): HTMLButtonElement {
  const b = el('button', { className: `ui-clock ${cls}`.trim(), textContent: text, type: 'button', ...props });
  b.onclick = onClick;
  return b;
}

/** The one checkbox (window.css `ui-check`): alone, in a line that does something else when clicked, or in a `checkRow`. */
export function checkbox(props: Partial<Omit<HTMLInputElement, 'dataset'>> = {}): HTMLInputElement {
  return el('input', { type: 'checkbox', className: 'ui-check', ...props });
}

/** A checkbox with what it does beside it: a click on either changes it. */
export function checkRow(box: HTMLInputElement, text: string, title = ''): HTMLLabelElement {
  return el('label', { className: 'ui-check-row', title }, box, el('span', { textContent: text }));
}

/** The one slider (window.css `ui-range`), for how something looks or an amount found by eye; `small`, in `className`: for a title bar. */
export function slider(props: Partial<Omit<HTMLInputElement, 'dataset'>> = {}): HTMLInputElement {
  const { className = '', min, max, step, value, ...rest } = props;
  const s = el('input', { type: 'range', className: `ui-range ${className}`.trim(), ...rest });
  // (In this order: a value is held to the limits and the step there are when it is set.)
  for (const [k, v] of Object.entries({ min, max, step, value })) if (v !== undefined) s[k as 'min'] = v;
  return s;
}

/** A slider with what it stands at beside it, in words. */
export const sliderRow = (s: HTMLInputElement, value: HTMLElement): HTMLElement => {
  value.classList.add('ui-range-value');
  return el('div', { className: 'ui-range-row' }, s, value);
};

export interface ResizeEdge {
  label: string;
  title: string;
  /** As tall as it is now, and what it can be, px. */
  height(): number;
  limits(): readonly [number, number];
  /** Make it this tall; `done`: it is let go, and not still in hand. */
  set(height: number, done: boolean): void;
  /** A drag was given up: as it was before. */
  giveUp(): void;
  /** Double-clicked: back to the usual height. */
  reset(): void;
}
/**
 * The one edge of a docked bar that is dragged to make the bar taller (window.css `ui-edge`): put it in the bar, whose top edge it
 * then is. Escape gives a drag up, and a double click goes back to the usual height. Focused, Arrow Up / Down go by 10 px (Shift: 40),
 * Home and End to the limits. `sync` after the height has changed otherwise. (A window over the map has its own: float-window.ts.)
 */
export function resizeEdge(o: ResizeEdge): { root: HTMLElement; sync(): void } {
  const root = el('div', { className: 'ui-edge', role: 'separator', tabIndex: 0, title: o.title, ariaLabel: o.label, ariaOrientation: 'horizontal' });
  const sync = () => {
    const [least, most] = o.limits();
    Object.assign(root, { ariaValueMin: String(Math.round(least)), ariaValueMax: String(Math.round(most)), ariaValueNow: String(Math.round(o.height())) });
  };
  const to = (h: number, done: boolean) => {
    const [least, most] = o.limits();
    o.set(Math.max(least, Math.min(most, h)), done);
    sync();
  };
  let drag: { id: number; y: number; was: number; moved: boolean } | null = null;
  const end = (keep: boolean) => {
    const d = drag;
    if (!d) return;
    drag = null;
    root.classList.remove('dragging');
    window.removeEventListener('keydown', giveUp, true);
    if (!d.moved) return;
    if (keep) to(o.height(), true);
    else o.giveUp();
    sync();
  };
  const giveUp = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    end(false);
  };
  root.addEventListener('pointerdown', (e) => {
    if (drag || e.button !== 0) return;
    e.preventDefault(); // (selects no text, and leaves the focus where it is)
    try { root.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
    drag = { id: e.pointerId, y: e.clientY, was: o.height(), moved: false };
    root.classList.add('dragging');
    window.addEventListener('keydown', giveUp, true);
  });
  root.addEventListener('pointermove', (e) => {
    if (drag?.id !== e.pointerId || (!drag.moved && e.clientY === drag.y)) return;
    drag.moved = true;
    to(drag.was + drag.y - e.clientY, false);
  });
  root.addEventListener('pointerup', (e) => { if (drag?.id === e.pointerId) end(true); });
  for (const type of ['pointercancel', 'lostpointercapture'] as const) root.addEventListener(type, (e) => { if (drag?.id === e.pointerId) end(false); });
  root.addEventListener('dblclick', () => {
    o.reset();
    sync();
  });
  root.addEventListener('keydown', (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const by = e.shiftKey ? 40 : 10, [least, most] = o.limits();
    const h = ({ ArrowUp: o.height() + by, ArrowDown: o.height() - by, Home: least, End: most } as Record<string, number>)[e.key];
    if (h === undefined) return;
    e.preventDefault();
    e.stopPropagation();
    to(h, true);
  });
  return { root, sync };
}

/** A part folded away behind its title; `foldNote` says in a few words what is in it. */
export function fold(title: string, ...children: HTMLElement[]): HTMLDetailsElement {
  return el('details', { className: 'ui-fold' }, el('summary', {}, title, el('span', { className: 'ui-fold-note' })), ...children);
}

export function foldNote(f: HTMLDetailsElement, text: string): void {
  f.querySelector('.ui-fold-note')!.textContent = text;
}

/** A number that always shows, under a small label (window.css `ui-facts`). */
export function fact(label: string): { root: HTMLElement; set(value: string, title?: string): void } {
  const b = el('b');
  const root = el('div', { className: 'ui-fact' }, el('span', { textContent: label }), b);
  return {
    root,
    set(value, title = value) {
      setText(b, value);
      root.title = title;
    },
  };
}

/** `text` with each number kept on one line with its unit (also in HTML). */
export const unbroken = (text: string): string => text.replace(/(\d) (?=(?:km²\/s²|km\/s|m\/s|kg\/s|km|m|kg|t|kN|AU|s|min|h|d)(?![\w²/]))/g, '$1\u00a0');

export interface ValueRow {
  root: HTMLElement;
  label: HTMLElement;
  value: HTMLElement;
  /** Another value; `title`: said of it in full, where it can be cut off. */
  set(value: string, title?: string): void;
}
/**
 * The one row of a list of names and values (window.css `ui-kv`): the name on the left, the value on the right. `cls`, on
 * the row: `warn`, `bad`, or `na` for a value there is none of. A line never ends between a number and its unit.
 */
export function valueRow(name: string, value: string | (string | Node)[] = '', cls = ''): ValueRow {
  const label = el('span', { textContent: name }), b = el('b', {}, ...(typeof value === 'string' ? [value] : value).map((x) => (typeof x === 'string' ? unbroken(x) : x)));
  return {
    root: el('div', { className: `ui-kv ${cls}`.trim() }, label, b), label, value: b,
    set(v, title = '') {
      setText(b, unbroken(v));
      b.title = title;
    },
  };
}
const titled = (title: string) => (title ? ` title="${esc(title)}"` : '');
/** The same as HTML, for a panel that writes itself anew: `name` and `value` are HTML already. */
export const valueRowHtml = (name: string, value: string, cls = '', title = ''): string =>
  `<div class="${`ui-kv ${cls}`.trim()}"${titled(title)}><span>${name}</span><b>${unbroken(value)}</b></div>`;

/** How much a note matters: `hint` explains, `note` says how something went or stands, `warn` is to be looked at, `error` is wrong or refused. */
export type NoteLevel = 'hint' | 'note' | 'warn' | 'error';
const NOTE: Record<NoteLevel, string> = { hint: 'hint', note: 'ui-note', warn: 'ui-note warn', error: 'ui-note error' };
const noteClass = (level: NoteLevel, cls: string) => `${NOTE[level]} ${cls}`.trim();
/** The one note (window.css `hint`, `ui-note`): a line of gray text for a hint, a box with a bar in its level's color for the others. Empty, a box is not there. */
export function note(level: NoteLevel, text: string | (string | Node)[] = '', cls = '', props: Partial<Omit<HTMLDivElement, 'dataset'>> = {}): HTMLDivElement {
  return el('div', { className: noteClass(level, cls), ...props }, ...(typeof text === 'string' ? [text] : text));
}
/** The same as HTML: `html` is HTML already, `attrs` more attributes. */
export const noteHtml = (level: NoteLevel, html: string, cls = '', attrs = ''): string => `<div class="${noteClass(level, cls)}"${attrs && ` ${attrs}`}>${html}</div>`;
/** Make a note one of another level. */
export function setLevel(e: HTMLElement, level: NoteLevel): void {
  for (const c of ['hint', 'ui-note', 'warn', 'error']) e.classList.toggle(c, NOTE[level].split(' ').includes(c));
}

/** The one tag (window.css `ui-tag`): a few letters that say which or what, never pressed. With a `color` of the flight it is filled with it, without one it is gray. */
export function tag(text: string, color = '', title = ''): HTMLElement {
  const t = el('span', { className: 'ui-tag', textContent: text, title });
  if (color) t.style.setProperty('--tag', color);
  return t;
}

export interface TabStrip<K extends string> {
  /** The tabs alone: put it over the panels, or wherever it fits. */
  root: HTMLElement;
  /** Show this tab's panel and hide the others; with `focus`, go to its tab. */
  show(key: K, focus?: boolean): void;
}
let strips = 0;
/**
 * The one tab strip (window.css `ui-tabs`): a tab for each panel, of which one shows, `first` or the first there is to begin with
 * (`shown` is not told of that one). A click, the arrow keys, Home and End show another. `shown` is told after each change, `show`
 * included; `name` says what the tabs are of; `cls` places the strip. Tabs may share a panel, which `shown` then fills.
 *
 * Two levels: `main` for the tabs of a whole window (words with a line under the one shown), and without it for views inside one
 * of those (the one shown is filled). They differ in looks alone.
 */
export function tabStrip<K extends string>(name: string, tabs: Record<K, { text: string; title?: string; panel: HTMLElement }>, shown: (key: K) => void = () => {}, cls = '', { main = false, first }: { main?: boolean; first?: K } = {}): TabStrip<K> {
  const id = `ui-tabs-${++strips}`;
  const keys = Object.keys(tabs) as K[];
  const buttons = keys.map((key, i) => {
    const { text, title = '', panel } = tabs[key];
    const b = el('button', { type: 'button', id: `${id}-${key}`, role: 'tab', textContent: text, title });
    panel.id ||= `${id}-${key}-panel`;
    panel.role = 'tabpanel';
    b.setAttribute('aria-controls', panel.id);
    b.onclick = () => show(key);
    b.onkeydown = (e) => {
      const to = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: keys.length - 1 }[e.key];
      if (to === undefined || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      e.preventDefault();
      e.stopPropagation();
      show(keys[(to + keys.length) % keys.length], true);
    };
    return b;
  });
  const mark = (key: K) => {
    const { panel } = tabs[key];
    keys.forEach((k, i) => {
      tabs[k].panel.hidden = tabs[k].panel !== panel;
      if (tabs[k].panel !== panel) tabs[k].panel.setAttribute('aria-labelledby', buttons[i].id);
      buttons[i].ariaSelected = String(k === key);
      buttons[i].tabIndex = k === key ? 0 : -1;
    });
    panel.setAttribute('aria-labelledby', buttons[keys.indexOf(key)].id);
  };
  const show = (key: K, focus = false) => {
    mark(key);
    shown(key);
    if (focus) buttons[keys.indexOf(key)].focus();
  };
  mark(first ?? keys[0]);
  return { root: el('div', { className: `ui-tabs${main ? ' main' : ''} ${cls}`.trim(), role: 'tablist', ariaLabel: name }, ...buttons), show };
}
