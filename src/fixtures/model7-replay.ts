/**
 * Cross-engine proof for physics model 7 (issue #420): Mars's moons on their paths, pulling, passed and hit
 * (core/src/small_moons.rs). Two passes, 20 km over Phobos and 10 km over Deimos, each followed by two days around Mars with a burn;
 * a flight that ends on Phobos; and one that never comes near Mars, which flies as model 6 did, step for step.
 * An addition: the digests of models 2 to 6 stay as they were recorded.
 *
 * Recorded on V8 (Node) with the Rust core; src/app/core-engine.test.ts checks it there (scalar and SIMD modules, x86 and
 * Arm), and check.html (src/check/core-worker.ts, e2e/determinism.e2e.ts) in each browser engine.
 */
import type { PlanBurn } from '../mission/plan';

export const MODEL = 7;
const SEED = '0123456789abcdef';
type State = [number, number, number, number, number, number];
/** m and m/s from the center of `center`. */
const flight = (center: string, state: State, duration: number, burns: PlanBurn[]) => ({
  epoch: 852_000_000, duration, rtol: 1e-10, now: duration,
  start: { kind: 'state' as const, center, state },
  spacecraft: { wetMass: 1000, dryMass: 500, engines: [{ thrust: 1000, isp: 300 }] },
  burns,
});
const nudge = (body: string): PlanBurn[] => [{ start: 90_000, duration: 20, engine: 0, direction: [0, 0, 1], frame: { kind: 'orbital', body }, seed: SEED }];
export const PHOBOS_PASS = flight('mars', [8367132, 1725477, -3584587, -29.054, 2560.447, 1281.359], 2 * 86_400, nudge('mars'));
export const DEIMOS_PASS = flight('mars', [21293472, 1626415, -9712612, 189.151, 1495.797, 672.943], 2 * 86_400, nudge('mars'));
export const PHOBOS_IMPACT = flight('mars', [8356446, 1611474, -3669870, -29.054, 2560.447, 1281.359], 2 * 86_400, nudge('mars'));
export const AWAY = flight('earth', [6_678_137, 0, 0, 0, 1200, 9900], 3 * 86_400, nudge('earth'));
/** How it ends, the replay digest, and the SHA-256 of the whole result, evaluation and samples (canonical.ts). */
export const CASES: Record<string, { plan: typeof PHOBOS_PASS; outcome: string; digest: string; full: string }> = {
  'past Phobos': { plan: PHOBOS_PASS, outcome: 'completed', digest: '14a4785913541b1e', full: '5f3c2ca41916b363dd6aa2be133dfdc9faefb4d4a9429d7a4bd62ebe760aa83d' },
  'past Deimos': { plan: DEIMOS_PASS, outcome: 'completed', digest: '4fee97e1c480b1e5', full: '2720b5cfcf8a8af53ec8fa08d038719609464f37b4c46dc57e23961853f7ff8a' },
  'into Phobos': { plan: PHOBOS_IMPACT, outcome: 'impact', digest: '35475c2b6354ab28', full: '6a60d10310a05f8f303b610024cfbb27326407d2f5b8ae1db0429088a91af327' },
  away: { plan: AWAY, outcome: 'completed', digest: '1def2e4db0e57e25', full: '5bd4a4c9fc9ff9b21714805a423bf491e669dfc342f712b3dd01f775ad221e0b' },
};
