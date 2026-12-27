/**
 * Cross-engine proof for physics model 6 (issue #281): the Moon's gravity to degree 50, its degree falling with distance
 * (core/src/fine_field.rs). Nothing else in the fixtures stays near the Moon for long. LOW is a near-polar orbit 100 km up
 * for three days, with a burn half way: the whole field, and the first degrees fading out. ECCENTRIC goes from 80 km to
 * 9000 km and back, through every fade. EUROPA and IO_ESCAPE are for the shapes of Jupiter's large moons
 * (core/src/galilean.rs): three days 100 km over Europa, with a burn, and ten days from low over Io out among the
 * moons, through where their fields fade. An addition: the digests of models 2 to 5 stay as they were recorded.
 *
 * Recorded on V8 (Node) with the Rust core; src/app/core-engine.test.ts checks it there (scalar and SIMD modules, x86 and
 * Arm), and check.html (src/check/core-worker.ts, e2e/determinism.e2e.ts) in each browser engine.
 */
import type { PlanBurn } from '../mission/plan';

export const MODEL = 6;
const SEED = '0123456789abcdef';
const nudge = (body: string): PlanBurn[] => [{ start: 130_000, duration: 20, engine: 0, direction: [0, 0, 1], frame: { kind: 'orbital', body }, seed: SEED }];
/** m from the body's center (the Moon's reference radius is 1738 km), and m/s: circular at 100 km; periapsis at 80 km and apoapsis at 9000 km. */
const orbit = (r: number, v: number, burns: PlanBurn[], duration: number, center = 'moon') => ({
  epoch: 852_000_000, duration, rtol: 1e-10, now: duration,
  start: { kind: 'state' as const, center, state: [r, 0, 0, 0, 0.125 * v, 0.9921567416492215 * v] as [number, number, number, number, number, number] },
  spacecraft: { wetMass: 1000, dryMass: 500, engines: [{ thrust: 1000, isp: 300 }] },
  burns,
});
export const LOW = orbit(1_838_000, 1633, nudge('moon'), 3 * 86_400);
export const ECCENTRIC = orbit(1_818_000, 2150, [], 4 * 86_400);
export const EUROPA = orbit(1_660_800, 1388.7, nudge('europa'), 3 * 86_400, 'europa');
export const IO_ESCAPE = orbit(1_921_490, 2600, [], 10 * 86_400, 'io');
/** Replay digest, and the SHA-256 of the whole result, evaluation and samples (canonical.ts). */
export const LOW_DIGEST = '5f8a4faff8a668d5';
export const LOW_FULL = 'fd9fac5d595c1f3c8f677dd3a65480b6a755cb8f5b0f8ab1b41816034756beda';
export const ECCENTRIC_DIGEST = '928189a9a63b4fb4';
export const ECCENTRIC_FULL = 'e58e8269bb2be3c8c538fb013868b69a820f47e8261a84370fe9ff47f8a2ce1e';
export const EUROPA_DIGEST = '9aba6918d6af6ee8';
export const EUROPA_FULL = 'e68cb760fbbc65b616367e0df644a03efb570f801ba7e24721e73462b93cc23e';
export const IO_ESCAPE_DIGEST = 'fd41a31656b0423c';
export const IO_ESCAPE_FULL = '5fa91038d1743015ab92c88455b341f72cb225830c2783ebb268ac503c1b8d1a';
