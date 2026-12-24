/**
 * Cross-engine proof for physics model 5 (issue #243): the burn errors of real engines (src/mission/plan.ts BURN_ERRORS,
 * core/src/mission/dispersion.rs), on the staged flight and seeds of seeded-replay.ts, and with a kick stage that cannot be
 * shut down. An addition: the digests of models 2 to 4 stay as they were recorded.
 *
 * Recorded on V8 (Node) with the Rust core; src/app/core-engine.test.ts checks it there, and check.html
 * (src/check/core-worker.ts, e2e/determinism.e2e.ts) in each browser engine.
 */
import * as SEEDED from './seeded-replay';

export const MODEL = 5;
export const PLAN = SEEDED.PLAN;
/** The probe's engine as a solid: it burns all it has. */
export const SOLID_PLAN = {
  ...PLAN,
  spacecraft: { ...PLAN.spacecraft, engines: [{ thrust: 10000, isp: 320, throttleable: false }] },
  burns: [PLAN.burns[0], { ...PLAN.burns[1], duration: 1020, direction: [1, 0, 0] as [number, number, number] }],
};
/** Replay digest, and the SHA-256 of the whole result, evaluation and samples (canonical.ts). */
export const DIGEST = 'd30f4dffc69784ae';
export const FULL = '48acf5836fd564b2f458eae3b72059de46593f2f971dbd815221925fdfd70884';
export const SOLID_DIGEST = '1586692f9f7c5b54';
export const SOLID_FULL = '28cfa2972834019ba77da8e835fb4e0ddb8e9bee2954a79273cd15cb60c53e4f';
