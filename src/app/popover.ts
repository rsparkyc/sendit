/**
 * A small box a button opens beside it (the calendar, the end of the flight): one at a time, in the page's top layer, so
 * no window clips it. It stands under its anchor, or over it where there is more room, and always on the screen. The
 * button again, Escape and a press anywhere else close it; what was being typed in it counts.
 */
const GAP = 4;

export interface PopoverOptions {
  root: HTMLElement;
  /** What it stands next to, and the button that opened it (which gets the focus back). */
  anchor: HTMLElement;
  opener: HTMLElement;
}

let close: ((refocus: boolean) => void) | null = null;
let openedBy: HTMLElement | null = null;

/** Close whichever is open. Returns whether it was this button's. */
export function closePopover(opener: HTMLElement, refocus = true): boolean {
  const own = openedBy === opener;
  close?.(refocus);
  return own;
}

/** Show it. Returns what closes it. */
export function showPopover({ root, anchor, opener }: PopoverOptions): (refocus: boolean) => void {
  close?.(false);
  root.setAttribute('popover', 'manual');
  const place = () => {
    const a = anchor.getBoundingClientRect();
    const { offsetWidth: w, offsetHeight: h } = root;
    const below = a.bottom + GAP + h <= window.innerHeight - GAP;
    const top = below ? a.bottom + GAP : a.top - GAP - h;
    root.style.top = `${Math.max(GAP, Math.min(window.innerHeight - h - GAP, top))}px`;
    root.style.left = `${Math.max(GAP, Math.min(window.innerWidth - w - GAP, a.right - w))}px`;
  };
  const inside = (n: EventTarget | null) => n instanceof Node && (root.contains(n) || opener.contains(n));
  const elsewhere = (e: Event) => { if (!inside(e.target)) shut(false); };
  const left = (e: FocusEvent) => { if (e.relatedTarget && !inside(e.relatedTarget)) shut(false); };
  // (Also when nothing in it has the focus: Enter in a field gives it up.)
  const escape = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || (e.currentTarget === document && root.contains(e.target as Node))) return;
    e.preventDefault();
    e.stopPropagation();
    shut(true);
  };
  // What it stands by was scrolled, or the page has another size: it goes along. (Bringing the button into view to press
  // it is a scroll that is told of only after the press.)
  const follow = (e: Event) => {
    if (e.target instanceof Node && root.contains(e.target)) return;
    if (anchor.checkVisibility()) place();
    else shut(false);
  };
  const shut = (refocus: boolean) => {
    if (close !== shut) return;
    close = openedBy = null;
    document.removeEventListener('pointerdown', elsewhere, true);
    document.removeEventListener('scroll', follow, true);
    document.removeEventListener('keydown', escape, true);
    window.removeEventListener('resize', follow);
    root.removeEventListener('focusout', left);
    root.removeEventListener('keydown', escape);
    opener.setAttribute('aria-expanded', 'false');
    // (A text being typed is taken as it is on leaving any field; one that is taken away tells nobody.)
    if (document.activeElement instanceof HTMLElement && root.contains(document.activeElement)) document.activeElement.blur();
    root.remove();
    if (refocus && opener.isConnected) opener.focus({ preventScroll: true });
  };
  close = shut;
  openedBy = opener;
  opener.setAttribute('aria-expanded', 'true');
  // (In a full-screen part of the page only what is in it shows.)
  (document.fullscreenElement ?? document.body).append(root);
  root.showPopover?.();
  place();
  document.addEventListener('pointerdown', elsewhere, true);
  document.addEventListener('scroll', follow, true);
  document.addEventListener('keydown', escape, true);
  window.addEventListener('resize', follow);
  root.addEventListener('focusout', left);
  root.addEventListener('keydown', escape);
  return shut;
}
