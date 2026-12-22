/// <reference lib="webworker" />
/**
 * The staged replay of src/fixtures/staged-replay.ts (a format-2 plan with a
 * vehicle ascent, a separation and burns by two stages), flown in the Rust core
 * as the game flies it (CoreEngine.replayFull, sandbox options). Besides the
 * digest it returns the ascent's results as IEEE-754 hex, so a mismatch says
 * whether the ascent (its deterministic exp/log) or the flight differs.
 */
import { makePlan, PHYSICS_MODEL, WORLD_FINGERPRINT } from '../app/mission-layer';
import { Ephemeris } from '../app/physics';
import { f64Hex } from '../app/staged-replay-hex';
import { MODEL, PLAN } from '../fixtures/staged-replay';
import { onCore } from './load-core';

export interface StagedResult {
  /** The plan's physics model (the fixture's: an older one still replays as it flew). */
  model: number;
  /** This build's physics model (scripts/smoke-check.mjs compares it with the commit's). */
  build: number;
  data: string;
  digest: string;
  outcome: string;
  ascent: { upperPropellant: string; deltaV: string; totalDeltaV: string };
  /** Wall time, ms: checkpoint fetch, chunk building, the replay (ascent included), and all of it. */
  fetchMs: number;
  chunkMs: number;
  replayMs: number;
  totalMs: number;
}

onCore((engine, { fetchMs, t0 }): StagedResult => {
  const t1 = performance.now();
  const layout = new Ephemeris();
  for (let k = layout.chunkIndex(PLAN.epoch - 3600); k <= layout.chunkIndex(PLAN.epoch + PLAN.duration + 3600); k++) engine.ensureChunk(k);
  const t2 = performance.now();
  const r = engine.replayFull({ ...makePlan({ ...PLAN, data: WORLD_FINGERPRINT }), model: MODEL }, 'sandbox', null, 6).result;
  const t3 = performance.now();
  if (!r.ascent) throw new Error(`no ascent: ${r.outcome} ${r.reason}`);
  return {
    model: MODEL,
    build: PHYSICS_MODEL,
    data: WORLD_FINGERPRINT,
    digest: r.digest,
    outcome: r.outcome,
    ascent: { upperPropellant: f64Hex(r.ascent.upperPropellant), deltaV: f64Hex(r.ascent.deltaV), totalDeltaV: f64Hex(r.totalDeltaV) },
    fetchMs,
    chunkMs: t2 - t1,
    replayMs: t3 - t2,
    totalMs: t3 - t0,
  };
});
