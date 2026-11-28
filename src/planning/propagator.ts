/**
 * The propagator the planning code flies with: physics/spacecraft.ts
 * `propagate` unless a host installs another with the same results (the
 * planner worker installs the Rust core's, src/app/core-propagate.ts, when
 * the core flag is on). Module-level, so it applies to the realm (worker)
 * that sets it.
 *
 * The extra options are hints for a batch propagator that cannot call back
 * into JavaScript inside a step: `onStep`'s `interpolate` is only used for
 * steps with t >= denseFrom or containing a time in denseAt (tPrev < q <= t).
 * The TypeScript propagator ignores them. Omitted: every step.
 */
import { propagate as tsPropagate, type Burn, type Ephemeris, type PropagateOptions, type PropagateResult } from '../physics/spacecraft';

export interface PlanningPropagateOptions extends PropagateOptions {
  denseFrom?: number;
  denseAt?: readonly number[];
}

export type Propagator = (ephem: Ephemeris, y0: ArrayLike<number>, t0: number, t1: number, burns: readonly Burn[], opts: PlanningPropagateOptions) => PropagateResult;

export { tsPropagate };

let current: Propagator = tsPropagate;

/** Install a propagator (null: the TypeScript one). */
export function setPropagator(p: Propagator | null): void {
  current = p ?? tsPropagate;
}

export function propagate(ephem: Ephemeris, y0: ArrayLike<number>, t0: number, t1: number, burns: readonly Burn[] = [], opts: PlanningPropagateOptions = {}): PropagateResult {
  return current(ephem, y0, t0, t1, burns, opts);
}
