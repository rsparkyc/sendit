/**
 * The planning code's propagator (planning/propagator.ts) flown in the Rust
 * core: one engine_propagate call per propagation, the same bits as
 * physics/spacecraft.ts propagate (core/ts/planner.vec.ts proves it on the
 * planner's own calls). The planner worker installs it in 'on' mode
 * (core-flag.ts).
 *
 * onStep runs after the core has finished, over the step records it
 * returned: t, tPrev and y per accepted step, and for the steps the caller
 * interpolates in (the denseFrom / denseAt hints) the dense-output polynomial,
 * which `interpolate` evaluates here with the operations of
 * physics/dop853.ts interpolate, in the same order. Stopping from onStep
 * (returning false) is not supported (the planning code never does).
 *
 * A propagation error in the core (invalid burn, step underflow, non-finite
 * state) re-runs that call in TypeScript, so the caller sees the TypeScript's
 * own error (or result). A core failure (a trap, a missing dense step) calls
 * onFailure and the TypeScript propagator is used from then on.
 */
import { tsPropagate, type PlanningPropagateOptions, type Propagator } from './planning-layer';
import { STEP_RECORD, type CoreEngine } from './core-engine';

const POWER = 7;

/** Counts for the planner worker's stats. */
export interface CorePropagateStats {
  core: number;
  typescript: number;
  /** Core propagation errors re-run in TypeScript (not failures). */
  reruns: number;
}

export function corePropagator(engine: CoreEngine, stats: CorePropagateStats, onFailure: (message: string) => void): Propagator {
  let broken = false;
  return (ephem, y0, t0, t1, burns, opts: PlanningPropagateOptions) => {
    if (broken) {
      stats.typescript++;
      return tsPropagate(ephem, y0, t0, t1, burns, opts);
    }
    const onStep = opts.onStep;
    let r: ReturnType<CoreEngine['propagate']>;
    try {
      r = engine.propagate(y0, t0, t1, burns, opts.rtol ?? 1e-12, opts.dryMass ?? 0, onStep ? { denseFrom: opts.denseFrom ?? -Infinity, denseAt: opts.denseAt ?? [] } : null);
    } catch (e) {
      broken = true;
      onFailure(`core propagate failed, planning in TypeScript: ${e instanceof Error ? e.message : String(e)}`);
      stats.typescript++;
      return tsPropagate(ephem, y0, t0, t1, burns, opts);
    }
    if (r.error !== null) {
      stats.reruns++;
      return tsPropagate(ephem, y0, t0, t1, burns, opts);
    }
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
        if (s[base + 16] !== 1) {
          broken = true;
          const m = `core propagate: interpolation at t=${t} in a step without dense output (the denseFrom/denseAt hint missed it)`;
          onFailure(m);
          throw new Error(m);
        }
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
