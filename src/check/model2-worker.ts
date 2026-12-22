/// <reference lib="webworker" />
/**
 * The model-2 mission replay of src/fixtures/model2-replay.ts, flown in the Rust
 * core as the game flies it (CoreEngine.replay, sandbox options): the core
 * builds the flight's chunks from the checkpoint asset, then replays. No WebGL
 * and none of the app's UI, so it runs in every engine on a headless runner.
 */
import { makePlan, PHYSICS_MODEL, WORLD_FINGERPRINT } from '../app/mission-layer';
import { Ephemeris } from '../app/physics';
import { MODEL, PLAN } from '../fixtures/model2-replay';
import { onCore } from './load-core';

export interface Model2Result {
  /** The plan's physics model (the fixture's: an older one still replays as it flew). */
  model: number;
  /** This build's physics model (scripts/smoke-check.mjs compares it with the commit's). */
  build: number;
  data: string;
  digest: string;
  outcome: string;
  /** Chunks built for the flight span. */
  chunks: number;
  /** Wall time, ms: checkpoint fetch, chunk building, the replay itself, and all of it. */
  fetchMs: number;
  chunkMs: number;
  replayMs: number;
  totalMs: number;
}

onCore((engine, { fetchMs, t0 }): Model2Result => {
  const t1 = performance.now();
  const layout = new Ephemeris();
  const ka = layout.chunkIndex(PLAN.epoch - 3600);
  const kb = layout.chunkIndex(PLAN.epoch + PLAN.duration + 3600);
  for (let k = ka; k <= kb; k++) engine.ensureChunk(k);
  const t2 = performance.now();
  const r = engine.replay({ ...makePlan({ ...PLAN, data: WORLD_FINGERPRINT }), model: MODEL }, 'sandbox', 6);
  const t3 = performance.now();
  return { model: MODEL, build: PHYSICS_MODEL, data: WORLD_FINGERPRINT, digest: r.digest, outcome: r.outcome, chunks: kb - ka + 1, fetchMs, chunkMs: t2 - t1, replayMs: t3 - t2, totalMs: t3 - t0 };
});
