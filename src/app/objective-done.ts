/**
 * Which goals are already done: met by what has happened, as far as the player can know it. Pure. Display only: the mission
 * is complete when flight.ts verdict() says so. `now` decides, never the time cursor, and an error that tracking still has open is
 * never given away: a goal it could change is not done yet.
 *
 *  - A goal met at a moment (flyby, visit, return, reentry, escape, a sequence at its last step): done once that moment is behind now
 *    and the burns before it are known. What is planned after it cannot undo it.
 *  - The delta-v limit: done when no burn is left and every one flown is known. Planning another takes that back.
 *  - An orbit's height and inclination: the same, and every high and low point from the craft's present orbit to the end of the hold (or of
 *    the flight) is within the limits. Its revolutions: the same, once they have been flown. The orbit: once all of its rows are.
 *  - The time limit: when every other goal is done, as only then is the time that counts settled.
 */
import { bestEstimate } from './ahead';
import { burnsDone, flightOver, nowT } from './flight';
import type { ObjectiveResult } from './mission-layer';
import { settledFrom, type OrbitPart } from './orbit-parts';
import { inclinationAt } from './status';
import { KNOWN, allKnown } from './tracking';
import type { AppState, ReplayView } from './store';

export interface Done {
  /** The objective as a whole. */
  all: boolean;
  /** An orbit objective's rows. */
  parts?: Readonly<Record<OrbitPart['name'], boolean>>;
}

type State = Pick<AppState, 'plan' | 'now'>;
type Flight = Pick<ReplayView, 'plan' | 'result' | 'tracking' | 'evaluation'>;

/** When each row of an orbit objective is settled, for a flight with no burn left: once per flight, as it does not depend on now. */
const settled = new WeakMap<ObjectiveResult, ReturnType<typeof settledFrom>>();

/** For each objective of the flight's evaluation, in its order. */
export function doneNow(s: State, flight: Flight | null): Done[] {
  const objs = flight?.evaluation?.objectives ?? [];
  // (A flight not begun has done nothing; one of an earlier plan says nothing of this one.)
  if (!flight || s.now === null || flight.plan !== s.plan) return objs.map(() => ({ all: false }));
  const now = nowT(s) + 1e-3;
  const known = allKnown(flight.tracking);
  const noneLeft = burnsDone(s) === s.plan.burns.length || flightOver(s, flight as ReplayView);
  const final = known && noneLeft;
  /** Every burn flown before `t` is known. */
  const knownAt = (t: number) => known || flight.tracking!.levels.every((l, i) => l === KNOWN || s.plan.epoch + s.plan.burns[i].start >= t);
  const out = objs.map((r): Done => {
    const o = r.objective;
    if (o.kind === 'max-delta-v') return { all: r.ok && final };
    if (o.kind === 'max-time') return { all: false };
    if (o.kind !== 'orbit') return { all: r.ok && r.at !== undefined && r.at <= now && knownAt(r.at) };
    let from = settled.get(r);
    if (!from) {
      const cutoffs = s.plan.burns.map((b) => s.plan.epoch + b.start + b.duration).filter((t) => t <= flight.result.finalT);
      settled.set(r, (from = settledFrom(o, r, flight.result, { inclinationAt, lastCutoff: Math.max(-Infinity, ...cutoffs) })));
    }
    const parts = { Height: final && from.height <= now, Inclination: final && from.inclination <= now, Held: final && r.ok && r.at !== undefined && r.at <= now };
    return { all: parts.Height && parts.Inclination && parts.Held, parts };
  });
  const goals = out.filter((_, i) => objs[i].objective.kind !== 'max-delta-v' && objs[i].objective.kind !== 'max-time');
  return out.map((d, i) => (objs[i].objective.kind === 'max-time' ? { all: objs[i].ok && goals.length > 0 && goals.every((g) => g.all) } : d));
}

/** Changes whenever a mark, or the tense of what is said of a goal, may (not on every tick of the clock). */
export function doneKey(s: AppState): string {
  const r = bestEstimate(s);
  return doneNow(s, r).map((d, i) => `${+d.all}${d.parts ? `:${Object.values(d.parts).map(Number).join('')}` : ''}${+((r!.evaluation!.objectives[i].at ?? Infinity) <= nowT(s))}`).join('/');
}
