/**
 * The one component for a point in time: a span showing the time in the
 * current mode (timefmt), whose tooltip shows the other form (UTC when MET is
 * shown, MET otherwise). Clicking (or Enter/Space) toggles every time on the
 * page between MET and UTC: the mode is shared and persisted with the view
 * settings. A click on a time does not also activate the row it sits in.
 *
 * The times in the Burns window's list have a third form, a countdown (burn-countdown.ts): those are made with `count`.
 *
 * Elements carry their mission time in data-t, so a mode change re-renders
 * them all in place (no per-element listeners to leak).
 */
import { burnCountdown, listTimeTip, nextListTime, onBurnCountdown } from './burn-countdown';
import { dayAndTime, esc, setText } from './dom';
import { fmtTime, nextTimeMode, onTimeMode, setTimeMode, timeMode, timeTip } from './timefmt';

const CLS = 'time-toggle';
let installed = false;

/** How a time in the Burns window's list counts down: its text now (null: it does not, and stays a time), and what to. */
export interface Count { text(): string | null; what: string }
const counts = new WeakMap<Element, Count>();

function next(x: Element): void {
  if (counts.has(x)) nextListTime();
  else setTimeMode(nextTimeMode(timeMode()));
}

function install(): void {
  if (installed || typeof document === 'undefined') return;
  installed = true;
  const hit = (e: Event) => (e.target instanceof Element ? e.target.closest(`.${CLS}`) : null);
  // Capture phase: toggle before (and instead of) the row's own click.
  document.addEventListener('click', (e) => {
    const x = hit(e);
    if (!x) return;
    e.stopPropagation();
    e.preventDefault();
    next(x);
  }, true);
  document.addEventListener('keydown', (e) => {
    const x = e.key === 'Enter' || e.key === ' ' ? hit(e) : null;
    if (!x) return;
    e.stopPropagation();
    e.preventDefault();
    next(x);
  }, true);
  const all = () => {
    for (const x of document.querySelectorAll<HTMLElement>(`.${CLS}`)) refresh(x);
  };
  onTimeMode(all);
  onBurnCountdown(all);
}

function refresh(x: HTMLElement): void {
  const t = Number(x.dataset.t);
  const d = Number(x.dataset.d ?? 0);
  const count = counts.get(x);
  const text = count && burnCountdown() ? count.text() : null;
  const shown = text ?? fmtTime(t, d);
  // (Where one may take two lines, in the narrowest windows, it breaks between its day and its time of day.)
  if (x.textContent !== shown) x.innerHTML = dayAndTime(esc(shown));
  x.classList.toggle('counting', text !== null);
  x.title = !Number.isFinite(t) ? '' : count ? listTimeTip(t, count.what) : timeTip(t);
}

/** The clock has moved: bring the countdowns under root up to date (only what reads differently is touched). */
export function tickCounts(root: ParentNode): void {
  if (!burnCountdown()) return;
  for (const x of root.querySelectorAll<HTMLElement>('.counting')) {
    const text = counts.get(x)?.text();
    if (text) setText(x, text);
  }
}

/** Make (or update) `x` a clickable time at mission time t (s after the plan epoch); with `count`, one that can count down. */
export function setTimeEl<E extends HTMLElement>(x: E, tMission: number, decimals = 0, count?: Count): E {
  install();
  if (count) counts.set(x, count);
  x.classList.add(CLS);
  x.dataset.t = String(tMission);
  x.dataset.d = String(decimals);
  if (x.tabIndex < 0) x.tabIndex = 0;
  x.setAttribute('role', 'button');
  refresh(x);
  return x;
}

/** A new clickable time span. */
export function timeEl(tMission: number, decimals = 0, className = ''): HTMLSpanElement {
  const x = document.createElement('span');
  if (className) x.className = className;
  return setTimeEl(x, tMission, decimals);
}

/** The same, as HTML for innerHTML templates (hydrated by `hydrateTimes`). */
export function timeHtml(tMission: number, decimals = 0): string {
  return `<span class="${CLS}" data-t="${tMission}" data-d="${decimals}"></span>`;
}

/** Fill in every time placeholder under root. */
export function hydrateTimes(root: ParentNode): void {
  for (const x of root.querySelectorAll<HTMLElement>(`.${CLS}`)) setTimeEl(x, Number(x.dataset.t), Number(x.dataset.d ?? 0));
}
