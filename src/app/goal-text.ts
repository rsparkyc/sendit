/**
 * What is said of a goal that takes time or delta-v, by where the flight stands: the future tense while it is ahead, the past only for
 * what has happened. Display only, from the core's own answer (its detail strings are not changed). Pure; the same in the Mission panel
 * and in Results. A number in a line is a mission time (s after the epoch), shown as the player has times shown (time-el.ts).
 */
import { bestEstimate } from './ahead';
import { burnsDone, nowMet, verdict } from './flight';
import type { Evaluation, ObjectiveResult } from './mission-layer';
import { allKnown } from './tracking';
import type { AppState } from './store';

export type Line = string | readonly (string | number)[];

/** Where the flight stands, for the words. */
export interface Stand {
  /** The game clock, mission time. */
  now: number;
  /** All that has been flown is known. */
  known: boolean;
  /** Nothing of the verdict can change any more: complete, or over and known. */
  settled: boolean;
  /** Every burn of the plan has been flown to its end. */
  spent: boolean;
}

export function standOf(s: AppState): Stand {
  const r = bestEstimate(s), v = r && verdict(s, r);
  return { now: s.now === null ? -Infinity : nowMet(s), known: !!r && allKnown(r.tracking), settled: !!v && (v.complete || !v.projected), spent: burnsDone(s) === s.plan.burns.length };
}

const byEstimate = (x: Stand) => (x.known ? '' : ' by the best estimate');

/** A length of time to 0.1, rounded down (room left is never overstated): "23.5 h", "3.2 days", "12 min". */
function span(s: number): string {
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  return s < 2 * 86400 ? `${(Math.floor(s / 360) / 10).toFixed(1)} h` : `${(Math.floor(s / 8640) / 10).toFixed(1)} days`;
}

/** The time limit. `done`: its mark is a check. Null: the core's own text, which is in the past tense. */
export function timeLine(max: number, ok: boolean, ev: Pick<Evaluation, 'missionTime' | 'objectives'>, x: Stand, done: boolean): Line | null {
  if (done || x.settled) return null;
  if (!ev.objectives.every((o) => o.ok || o.objective.kind === 'max-delta-v' || o.objective.kind === 'max-time')) return 'no finish time yet: not every other goal is met as planned';
  const t = ev.missionTime, room = `, ${span(Math.abs(max - t))} ${ok ? 'before' : 'after'} the limit`;
  if (t <= x.now) return ['finished at ', t, `${room}${byEstimate(x)}`];
  return [ok ? 'on track to finish at ' : 'would finish at ', t, room];
}

/** The delta-v limit: the core's text ("used 13,707 of 14,390 m/s (…)"), in the future while burns are ahead. */
export function deltaVText(detail: string, x: Stand): string {
  if (x.settled) return detail;
  return x.spent ? `${detail}${byEstimate(x)}` : detail.replace(/^used /, 'will use ');
}

const ORDINAL = ['', 'the first', 'the second', 'the third', 'the fourth', 'the fifth', 'the sixth'];

/** Revolutions held. `soFar`: flown by now of the stretch that meets it (null: none); `epoch`: the plan's, as `r.at` is absolute. */
export function heldLine(revolutions: number, r: Pick<ObjectiveResult, 'ok' | 'at' | 'detail'>, soFar: number | null, epoch: number, x: Stand): Line {
  if (!r.ok) {
    // (Rounded, a stretch a moment too short would read as enough.)
    const best = Math.min(Number(/at most ([\d.]+) of/.exec(r.detail)?.[1] ?? 0), revolutions - 0.01);
    const n = `${best.toFixed(best > 0 ? 2 : 0)} of ${revolutions}`;
    // The most of the whole flight, not how many there are by now.
    return x.settled ? `${n} at most` : `only ${n} by the end of the flight`;
  }
  const t = r.at === undefined ? NaN : r.at - epoch;
  if (x.settled || !Number.isFinite(t)) return `${revolutions} of ${revolutions}`;
  if (t <= x.now) return [`${revolutions} of ${revolutions}, completed at `, t, byEstimate(x)];
  // It counts at the first high or low point after the last revolution: until then that one is not complete.
  const n = Math.min(soFar ?? 0, revolutions - 0.1);
  return [`${n > 0 ? n.toFixed(1) : 0} of ${revolutions} so far; ${ORDINAL[revolutions] ?? `all ${revolutions}`} ${ORDINAL[revolutions] ? 'completes' : 'complete'} at `, t];
}
