/**
 * The mark in front of a mission objective, the same in the Mission panel and in Results. A green check is only for what has been
 * flown and is known: goal by goal (objective-done.ts), and all of them once the flight is settled (flight.ts verdict()). Until then a goal
 * the plan meets, or the best estimate says is met, is a blue dot in the planned path's blue, so the true flight is never given away early.
 */
import { el } from './dom';
import type { Verdict } from './flight';
import type { Done } from './objective-done';
import type { Line } from './goal-text';
import type { OrbitPart } from './orbit-parts';
import { MAP } from './palette';
import { timeEl } from './time-el';

const PLANNED = `#${MAP.planned.toString(16).padStart(6, '0')}`;

export interface ObjectiveMark {
  /** Class of the row: `ok` met for certain, `ahead` projected to be, `no`, or `pending`. */
  cls: 'ok' | 'ahead' | 'no' | 'pending';
  /** The mark is dimmed: a miss that has not happened yet. */
  dim: boolean;
  text: string;
  title: string;
}

/** `ok`: the evaluation's result for the objective, undefined while it is computed; `done`: it is already done (objective-done.ts). */
export function objectiveMark(ok: boolean | undefined, v: Verdict | null, done = false): ObjectiveMark {
  if (ok === undefined) return { cls: 'pending', dim: false, text: '…', title: 'Computing' };
  const settled = !!v && (v.complete || !v.projected);
  if (ok) return settled || done ? { cls: 'ok', dim: false, text: '✓', title: 'Met' } : { cls: 'ahead', dim: false, text: '●', title: 'Projected to be met' };
  return settled ? { cls: 'no', dim: false, text: '✗', title: 'Not met' } : { cls: 'no', dim: true, text: '✗', title: 'Not met as planned' };
}

/** A line of goal-text.ts: its times as every other time on the page. */
export const lineNodes = (line: Line): (string | HTMLElement)[] => (typeof line === 'string' ? [line] : line.map((x) => (typeof x === 'number' ? timeEl(x) : x)));

/** The requirements of an objective under its heading (orbit-parts.ts), each with a mark of the same rule. */
export function partRows(parts: readonly OrbitPart[], v: Verdict | null, done: Done | undefined): HTMLElement {
  return el('div', { className: 'oparts' }, ...parts.map((p) => {
    const m = objectiveMark(p.ok, v, done?.parts?.[p.name]);
    return el('div', { className: `opart ${m.cls}` }, markElement(m),
      el('span', {}, el('b', { textContent: p.name }), ` ${p.target}`, el('small', { className: p.value === undefined ? 'placeholder' : '' }, ...lineNodes(p.value ?? 'computing…'))));
  }));
}

export function markElement(m: ObjectiveMark): HTMLElement {
  const e = el('span', { className: `mark${m.dim ? ' dim' : ''}`, textContent: m.text, title: m.title });
  e.setAttribute('role', 'img');
  e.setAttribute('aria-label', m.title);
  if (m.cls === 'ahead') e.style.color = PLANNED;
  return e;
}

/** What the marks mean, above the list; null when every one of them is final. */
export function marksNote(v: Verdict | null): HTMLElement | null {
  if (!v || (!v.confirming && !v.projected)) return null;
  const dot = () => {
    const e = el('span', { textContent: '●' });
    e.style.color = PLANNED;
    return e;
  };
  const check = el('span', { className: 'done', textContent: '✓' });
  return v.confirming
    ? el('li', { className: 'obj-projected' }, dot(), ' Met by the best estimate. It counts once tracking has found out how the last burns went, or at the end of the flight: play on.')
    : el('li', { className: 'obj-projected' }, 'Projected: a green check ', check, ' is done. A blue dot ', dot(), ' is a goal the flight will meet if it goes on exactly as planned.');
}
