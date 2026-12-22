/**
 * The purple path while a burn fires (issue #216): where the craft goes if the engine shuts down now. Pure of the DOM; the
 * replay worker flies it in the Rust core, the tests too.
 *
 * It is the coast after the same burn cut short at `now`: at ignition the orbit before the burn, at cutoff what the whole
 * burn makes of it, with no jump at either end. The flight stays the best estimate (tracking.ts): the burn that is firing is
 * flown as commanded, since nothing is known of its error before it ends, and earlier ones as far as tracking has them.
 *
 * Its band is every flight such a shutdown can lead to: the pointing error acts on the delta-v given so far, and the
 * cutoff-timing error is the one this shutdown would have. It grows from (almost) nothing to the whole burn's band. (Earlier
 * burns still being tracked are in it too.)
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

/** Which of the band's flights are its outermost, and railShare: chosen once per run of the replay, so the next cuts fly only those. */
export interface CutRails { from: number; runs: number; pick: number[]; share: number }

/**
 * Fly it, resuming from the engine's latest replayFull of `plan` (with its setTracking `levels`, one per flown burn; none: all
 * known). `until` (absolute s): where the band ends; null: no band. `rails`: kept from an earlier cut of the same burn and levels.
 */
export function flyCut(engine: CoreEngine, plan: MissionPlan, k: number, t: number, levels: readonly number[], until: number | null, rails: { of: CutRails | null } = { of: null }): Cut | null {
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
  const center = cutSamples(x!, at, stop, CUT_RAIL_POINTS, Infinity);
  const known = rails.of?.from === from && rails.of.runs === runs ? rails.of : null;
  const flights: Float64Array[] = [];
  for (const r of known?.pick ?? Array.from({ length: runs }, (_, i) => i)) {
    const f = engine.cone(p, from, r, stop, steps, AHEAD_PER_STEP, runs);
    flights.push(f ? cutSamples(f, at, stop, CUT_RAIL_POINTS, Infinity) : new Float64Array(0));
  }
  const long = (f: Float64Array) => f.length >= 2 * S;
  if (!long(center)) return out;
  let pick = known;
  let drawn = flights;
  if (!known) {
    const all = runs === 8 && flights.every(long);
    const outer = all ? flights.map((_, i) => i) : outerRails(flights, center, BAND_RAILS);
    drawn = outer.map((j) => flights[j]);
    pick = { from, runs, pick: outer, share: all || drawn.length < 2 ? 1 : railShare(flights, drawn, center) };
    // (Just after ignition the errors are too small to choose by.)
    if (cut && t - plan.burns[k].start > 0.02 * plan.burns[k].duration) rails.of = pick;
  }
  drawn = drawn.filter(long);
  if (drawn.length > 1) out.band = { burn: COAST_LEG, t0: at, t1: stop, center, rails: drawn, box: runs === 8 && drawn.length === 8, share: pick!.share };
  return out;
}
