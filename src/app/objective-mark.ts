/**
 * The mark in front of a mission objective, the same in the Mission panel and in Results. What it may claim comes from
 * flight.ts verdict(): a green check is only for what has been flown and is known. Until then a goal the plan meets, or
 * the best estimate says is met, is a blue dot in the planned path's blue, so the true flight is never given away early.
 */
import { el } from './dom';
import type { Verdict } from './flight';
import { MAP } from './palette';

export interface ObjectiveMark {
  /** Class of the row: `ok` met for certain, `ahead` projected to be, `no`, or `pending`. */
  cls: 'ok' | 'ahead' | 'no' | 'pending';
  /** The mark is dimmed: a miss that has not happened yet. */
  dim: boolean;
  text: string;
  title: string;
}

/** `ok`: the evaluation's result for the objective, undefined while it is computed. */
export function objectiveMark(ok: boolean | undefined, v: Verdict | null): ObjectiveMark {
  if (ok === undefined) return { cls: 'pending', dim: false, text: '…', title: 'Computing' };
  const settled = !!v && (v.complete || !v.projected);
  if (ok) return settled ? { cls: 'ok', dim: false, text: '✓', title: 'Met' } : { cls: 'ahead', dim: false, text: '●', title: 'Projected to be met' };
  return settled ? { cls: 'no', dim: false, text: '✗', title: 'Not met' } : { cls: 'no', dim: true, text: '✗', title: 'Not met as planned' };
}

export function markElement(m: ObjectiveMark): HTMLElement {
  const e = el('span', { className: `mark${m.dim ? ' dim' : ''}`, textContent: m.text, title: m.title });
  e.setAttribute('role', 'img');
  e.setAttribute('aria-label', m.title);
  if (m.cls === 'ahead') e.style.color = `#${MAP.planned.toString(16).padStart(6, '0')}`;
  return e;
}
