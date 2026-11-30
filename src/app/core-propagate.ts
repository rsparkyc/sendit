/**
 * The planning code's propagator (planning/propagator.ts), flown in the Rust
 * core: one engine_propagate call per propagation (the physics of
 * core/src/spacecraft.rs; core/ts/planner.vec.ts pins the planner's results).
 * The planner worker installs it (planner-core.ts).
 *
 * onStep runs after the core has finished, over the step records it
 * returned: t, tPrev and y per accepted step, and for the steps the caller
 * interpolates in (the denseFrom / denseAt hints) the dense-output polynomial,
 * which `interpolate` evaluates here with the core's dense-output operations
 * (core/src/dop853.rs dense), in the same order. Stopping from onStep
 * (returning false) is not supported (the planning code never does).
 *
 * A propagation error in the core (invalid burn, step underflow, non-finite
 * state) throws an Error with the core's message, as the planning code expects.
 */
import { STEP_RECORD, type CoreEngine } from './core-engine';
import type { PlanningPropagateOptions, Propagator } from './planning-layer';

const POWER = 7;

/** Counts for the planner worker's stats. */
export interface CorePropagateStats {
  core: number;
}

export function corePropagator(engine: CoreEngine, stats: CorePropagateStats): Propagator {
  return (_ephem, y0, t0, t1, burns, opts: PlanningPropagateOptions) => {
    const r = engine.propagate(y0, t0, t1, burns, opts.rtol ?? 1e-12, opts.dryMass ?? 0, opts.onStep ? { denseFrom: opts.denseFrom ?? -Infinity, denseAt: opts.denseAt ?? [] } : null);
    if (r.error !== null) throw new Error(r.error);
    const onStep = opts.onStep;
    if (onStep) {
      const s = r.steps;
      let base = 0;
      let live = false;
      const interpolate = (t: number, out: Float64Array): void => {
        if (!live) throw new Error('interpolate is only valid during onStep');
        const tEnd = s[base];
        const tPrev = s[base + 1];
        if (!(t >= tPrev && t <= tEnd)) throw new Error(`interpolate: t=${t} outside last step [${tPrev}, ${tEnd}]`);
        if (t === tEnd) {
          for (let j = 0; j < 7; j++) out[j] = s[base + 2 + j];
          return;
        }
        if (t === tPrev) {
          for (let j = 0; j < 7; j++) out[j] = s[base + 9 + j];
          return;
        }
        if (s[base + 16] !== 1) throw new Error(`core propagate: interpolation at t=${t} in a step without dense output (the denseFrom/denseAt hint missed it)`);
        const x = (t - tPrev) / s[base + 17];
        const x1 = 1 - x;
        const f = base + 18;
        for (let j = 0; j < 7; j++) {
          let v = 0;
          for (let i = POWER - 1; i >= 0; i--) {
            v += s[f + i * 7 + j];
            v *= (POWER - 1 - i) % 2 === 0 ? x : x1;
          }
          out[j] = v + s[base + 9 + j];
        }
      };
      for (base = 0; base < s.length; base += STEP_RECORD) {
        live = true;
        let ret: unknown;
        try {
          ret = onStep(s[base], s.slice(base + 2, base + 9), interpolate, s[base + 1]);
        } finally {
          live = false;
        }
        if (ret === false) throw new Error('core propagate: stopping from onStep is not supported');
      }
    }
    stats.core++;
    return { t: r.t, y: r.y, accepted: r.accepted, rejected: r.rejected };
  };
}
