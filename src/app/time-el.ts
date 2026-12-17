/**
 * The one component for a point in time: a span showing the time in the
 * current mode (timefmt), whose tooltip shows the other form (UTC when MET is
 * shown, MET otherwise). Clicking (or Enter/Space) toggles every time on the
 * page between MET and UTC: the mode is shared and persisted with the view
 * settings. A click on a time does not also activate the row it sits in.
 *
 * Elements carry their mission time in data-t, so a mode change re-renders
 * them all in place (no per-element listeners to leak).
 */
import { fmtTime, nextTimeMode, onTimeMode, setTimeMode, timeMode, timeTip } from './timefmt';

const CLS = 'time-toggle';
let installed = false;

function install(): void {
  if (installed || typeof document === 'undefined') return;
  installed = true;
  const hit = (e: Event) => (e.target instanceof Element ? e.target.closest(`.${CLS}`) : null);
  // Capture phase: toggle before (and instead of) the row's own click.
  document.addEventListener('click', (e) => {
    if (!hit(e)) return;
    e.stopPropagation();
    e.preventDefault();
    setTimeMode(nextTimeMode(timeMode()));
  }, true);
  document.addEventListener('keydown', (e) => {
    if ((e.key !== 'Enter' && e.key !== ' ') || !hit(e)) return;
    e.stopPropagation();
    e.preventDefault();
    setTimeMode(nextTimeMode(timeMode()));
  }, true);
  onTimeMode(() => {
    for (const x of document.querySelectorAll<HTMLElement>(`.${CLS}`)) refresh(x);
  });
}

function refresh(x: HTMLElement): void {
  const t = Number(x.dataset.t);
  const d = Number(x.dataset.d ?? 0);
  x.textContent = fmtTime(t, d);
  x.title = Number.isFinite(t) ? timeTip(t) : '';
}

/** Make (or update) `x` a clickable time at mission time t (s after the plan epoch). */
export function setTimeEl<E extends HTMLElement>(x: E, tMission: number, decimals = 0): E {
  install();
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
