/**
 * The purple path while a burn fires (issue #216): where the craft goes if the engine shuts down now. Pure of the DOM; the
 * replay worker flies it in the Rust core, the tests too.
 *
 * It is the coast after the same burn cut short at `now`: at ignition the orbit before the burn, at cutoff what the whole
 * burn makes of it, with no jump at either end. The flight stays the best estimate (tracking.ts): the burn that is firing is
 * flown as commanded, since nothing is known of its error before it ends, and earlier ones as far as tracking has them.
 *
 * Its band is every flight such a shutdown can lead to: the pointing error acts on the delta-v given so far, and the
 * cutoff-timing error is the one this shutdown would have. It grows from (almost) nothing to the whole burn's band.
 */
import { AHEAD_MAX_SKIP, AHEAD_PER_STEP, BAND_RAILS, COAST_LEG, bandRuns, cutSamples, outerRails, railShare, type BandLeg } from './ahead';
import type { CoreEngine } from './core-engine';
import { REPLAY_SAMPLE_STRIDE as S, type MissionPlan } from './mission-layer';
import { KNOWN } from './tracking';

/** Points of the line, at most, and of each of its band's sample flights: it is drawn anew many times a second. */
const CUT_POINTS = 2200;
const CUT_RAIL_POINTS = 400;
/** A burn that has fired for less than this (s) has done nothing yet: the coast without it. */
const CUT_MIN = 1e-3;

/** `plan` with burn `k` shut down at mission time `t`, and nothing after it; null when it has not fired yet. */
export function shutDown(plan: MissionPlan, k: number, t: number): MissionPlan | null {
  const b = plan.burns[k];
  const d = Math.min(t - b.start, b.duration);
  if (!(d > CUT_MIN)) return null;
  const { separations, ...rest } = plan;
  // (A separation while it fires is not possible; the ones after belong to the plan it no longer follows.)
  const before = separations?.filter((x) => x.time < b.start);
  return { ...rest, burns: [...plan.burns.slice(0, k), { ...b, duration: d }], ...(before ? { separations: before } : {}) };
}

/** The coast if burn `k` shuts down at `t` (mission time), and its band (null: not asked for, or no error is open). */
export interface Cut {
  k: number;
  t: number;
  coast: Float64Array;
  band: BandLeg | null;
}

/**
 * Fly it, resuming from the engine's latest replayFull of `plan` (with its setTracking `levels`, one per flown burn; none: all
 * known). `until` (absolute s): where the band ends; null: no band.
 */
export function flyCut(engine: CoreEngine, plan: MissionPlan, k: number, t: number, levels: readonly number[], until: number | null): Cut | null {
  const cut = shutDown(plan, k, t);
  const at = plan.epoch + Math.max(plan.burns[k].start, Math.min(t, plan.burns[k].start + plan.burns[k].duration));
  const end = plan.epoch + plan.duration;
  const steps = Math.ceil((CUT_POINTS * AHEAD_MAX_SKIP) / AHEAD_PER_STEP);
  const opened = (cut ? levels : levels.slice(0, k)).filter((l) => l !== KNOWN).length;
  const first = levels.findIndex((l) => l !== KNOWN);
  const from = opened ? first : k;
  const runs = bandRuns(opened);
  // Run `runs` of the band has none of its errors: the estimate itself.
  const x = cut ? engine.cone(cut, from, runs, end, steps, AHEAD_PER_STEP, runs) : engine.coast(plan, k, end, steps, AHEAD_PER_STEP);
  const coast = x && cutSamples(x, at, Infinity, CUT_POINTS, AHEAD_MAX_SKIP);
  if (!coast?.length) return null;
  const out: Cut = { k, t: at - plan.epoch, coast, band: null };
  if (until === null || !opened) return out;
  const p = cut ?? { ...plan, burns: plan.burns.slice(0, k) };
  const stop = Math.min(until, end);
  const flights: Float64Array[] = [];
  for (let r = 0; r < runs; r++) {
    const f = engine.cone(p, from, r, stop, steps, AHEAD_PER_STEP, runs);
    if (f) flights.push(cutSamples(f, at, stop, CUT_RAIL_POINTS, Infinity));
  }
  const center = cutSamples(x!, at, stop, CUT_RAIL_POINTS, Infinity);
  const box = runs === 8 && flights.length === 8 && flights.every((f) => f.length >= 2 * S);
  const rails = box ? flights : outerRails(flights, center, BAND_RAILS).map((j) => flights[j]);
  if (rails.length > 1 && center.length >= 2 * S) out.band = { burn: COAST_LEG, t0: at, t1: stop, center, rails, box, share: box ? 1 : railShare(flights, rails, center) };
  return out;
}
