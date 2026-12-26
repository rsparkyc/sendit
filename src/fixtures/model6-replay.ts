/**
 * Cross-engine proof for physics model 6 (issue #281): the Moon's gravity to degree 50, its degree falling with distance
 * (core/src/fine_field.rs). Nothing else in the fixtures stays near the Moon for long. LOW is a near-polar orbit 100 km up
 * for three days, with a burn half way: the whole field, and the first degrees fading out. ECCENTRIC goes from 80 km to
 * 9000 km and back, through every fade. An addition: the digests of models 2 to 5 stay as they were recorded.
 *
 * Recorded on V8 (Node) with the Rust core; src/app/core-engine.test.ts checks it there (scalar and SIMD modules, x86 and
 * Arm), and check.html (src/check/core-worker.ts, e2e/determinism.e2e.ts) in each browser engine.
 */
import type { PlanBurn } from '../mission/plan';

export const MODEL = 6;
const SEED = '0123456789abcdef';
/** m from the Moon's center (its reference radius is 1738 km), and m/s: circular at 100 km; periapsis at 80 km and apoapsis at 9000 km. */
const orbit = (r: number, v: number, burns: PlanBurn[], duration: number) => ({
  epoch: 852_000_000, duration, rtol: 1e-10, now: duration,
  start: { kind: 'state' as const, center: 'moon', state: [r, 0, 0, 0, 0.125 * v, 0.9921567416492215 * v] as [number, number, number, number, number, number] },
  spacecraft: { wetMass: 1000, dryMass: 500, engines: [{ thrust: 1000, isp: 300 }] },
  burns,
});
export const LOW = orbit(1_838_000, 1633, [{ start: 130_000, duration: 20, engine: 0, direction: [0, 0, 1], frame: { kind: 'orbital', body: 'moon' }, seed: SEED }], 3 * 86_400);
export const ECCENTRIC = orbit(1_818_000, 2150, [], 4 * 86_400);
/** Replay digest, and the SHA-256 of the whole result, evaluation and samples (canonical.ts). */
export const LOW_DIGEST = '958d41a51c2ba3e6';
export const LOW_FULL = 'ca8fc4ec4659f5bd5072392e7230a9fb3616af14f86a988685fb07c0867ef65e';
export const ECCENTRIC_DIGEST = '9eec3f59e851a228';
export const ECCENTRIC_FULL = '385d628a69bb31af80b96edd6de877462930434eac4095a4fec6dcb23c4ccb01';
