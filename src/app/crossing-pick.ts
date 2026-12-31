/**
 * The selected node crossing, while the flight is flown again (an edit, a drag, another reference plane): its list is made anew each
 * time, so a place in it would come to mean another node. Pure.
 */
import { afterEdit, follow, identify, type LockPoint, type Span } from './locks';
import type { PlaneCrossing } from './plane-nodes';

/** The crossings of a flight: `burns` in mission time, `plane` names the plane and the body it is about. */
export interface FlightCrossings {
  list: readonly PlaneCrossing[];
  epoch: number;
  burns: readonly Span[];
  plane: string;
}

/** Within this (s of mission time) it is the same crossing, whatever was edited elsewhere. */
const SAME = 0.5;

/**
 * The one of `now` that `c` of the flight `before` has become: the one at the same time, else the same one of its leg, as a locked
 * label finds it (locks.ts). 'pending': `now` is flown only up to mission time `fresh`, and it may yet come.
 */
export function followCrossing(c: PlaneCrossing, before: FlightCrossings, now: FlightCrossings, fresh = Infinity): PlaneCrossing | 'pending' | 'none' {
  if (before.plane !== now.plane) return 'none';
  const points = (f: FlightCrossings) => f.list.map((x): LockPoint & { c: PlaneCrossing } => ({ kind: x.ascending ? 'asc' : 'desc', body: '', t: x.t - f.epoch, c: x }));
  const old = points(before), all = points(now), t = c.t - before.epoch;
  const still = all.find((p) => p.c.ascending === c.ascending && p.t <= fresh && Math.abs(p.t - t) < SAME);
  if (still) return still.c;
  const id = identify(old, before.burns, { kind: c.ascending ? 'asc' : 'desc', body: '', t });
  const f = follow(afterEdit({ ...id, x: 0, y: 0 }, old, before.burns, now.burns), all, now.burns, fresh);
  return typeof f === 'string' ? f : f.at.c;
}
