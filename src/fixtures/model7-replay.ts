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
