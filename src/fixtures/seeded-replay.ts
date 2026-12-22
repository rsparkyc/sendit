/**
 * Cross-engine proof for physics model 4 (issue #205): burn errors drawn from the
 * seeds stored in the plan (core/src/mission/dispersion.rs scheme 2), here the
 * staged flight of staged-replay.ts with a seed for each of its two burns,
 * flown to its end. Everything else is as in that fixture, whose model-3
 * digest stays as it was recorded: this is an addition for model 4, not a
 * replacement.
 *
 * Recorded on V8 (Node) with the Rust core; src/app/core-engine.test.ts checks it
 * there, and check.html (src/check/core-worker.ts, e2e/determinism.e2e.ts) in
 * each browser engine. HALF is the same flight stopped at its second burn,
 * which has not fired: it flies exactly as commanded.
 */
import * as STAGED from './staged-replay';

export const MODEL = 4;
export const SEEDS = ['0123456789abcdef', 'fedcba9876543210'] as const;
export const PLAN = { ...STAGED.PLAN, now: STAGED.PLAN.duration, burns: STAGED.PLAN.burns.map((b, i) => ({ ...b, seed: SEEDS[i] })) };
export const HALF_PLAN = { ...STAGED.PLAN, now: 50_000, burns: [{ ...STAGED.PLAN.burns[0], seed: SEEDS[0] }, STAGED.PLAN.burns[1]] };
/** Replay digest, and the SHA-256 of the whole result, evaluation and samples (canonical.ts). */
export const DIGEST = '7f38ae37644b20e4';
export const FULL = '80b5227442a7a80aee6406a29a449197e3bfdf2c602db5519db331bbf086e0b8';
export const HALF_DIGEST = '5887af90fb3b6ac0';
export const HALF_FULL = '7f2f42ae4417f563119f6ee62ff24f57cb51f5cb90ce2d1b5f2fb4abad6161f9';
