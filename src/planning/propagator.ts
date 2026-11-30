/**
 * The propagator the planning code flies with. The physics runs only in the
 * Rust core, so a host installs it: the planner worker installs the core's
 * (src/app/core-propagate.ts, one engine_propagate call per propagation).
 * Module-level, so it applies to the realm (worker) that sets it. Propagating
 * before one is installed throws.
 *
 * The extra options are hints for a batch propagator that cannot call back
 * into JavaScript inside a step: `onStep`'s `interpolate` is only used for
 * steps with t >= denseFrom or containing a time in denseAt (tPrev < q <= t).
 * Omitted: every step.
 */
import type { Burn, Ephemeris, PropagateOptions, PropagateResult } from '../physics/types';

export interface PlanningPropagateOptions extends PropagateOptions {
  denseFrom?: number;
  denseAt?: readonly number[];
}

export type Propagator = (ephem: Ephemeris, y0: ArrayLike<number>, t0: number, t1: number, burns: readonly Burn[], opts: PlanningPropagateOptions) => PropagateResult;

let current: Propagator | null = null;

/** Install the propagator (null: none). */
export function setPropagator(p: Propagator | null): void {
  current = p;
}

export function propagate(ephem: Ephemeris, y0: ArrayLike<number>, t0: number, t1: number, burns: readonly Burn[] = [], opts: PlanningPropagateOptions = {}): PropagateResult {
  if (!current) throw new Error('planning: no propagator installed (the Rust core is not loaded)');
  return current(ephem, y0, t0, t1, burns, opts);
}
