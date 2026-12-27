/**
 * Cross-engine proof for physics model 6 (issue #281): the Moon's gravity to degree 50, its degree falling with distance
 * (core/src/fine_field.rs). Nothing else in the fixtures stays near the Moon for long. LOW is a near-polar orbit 100 km up
 * for three days, with a burn half way: the whole field, and the first degrees fading out. ECCENTRIC goes from 80 km to
 * 9000 km and back, through every fade. EUROPA and IO_ESCAPE are for the shapes of Jupiter's large moons
 * (core/src/galilean.rs): three days 100 km over Europa, with a burn, and ten days from low over Io out among the
 * moons, through where their fields fade. PLANETS are low orbits of the planets with finer gravity (docs/planet-gravity.md),
 * three days each, with a burn. An addition: the digests of models 2 to 5 stay as they were recorded.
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
export const LOW_DIGEST = 'd7967e6118501a04';
export const LOW_FULL = '757e9ef0fa7f9d8f6b6f3656ae6a8f4b7143c959894acd3a7d46af756e31d259';
export const ECCENTRIC_DIGEST = '0dc0acdfac7ce6e0';
export const ECCENTRIC_FULL = 'ad8e7eda92a447ba9c27071ca2f7d0bb80551af569a420cf99e5edb997073012';
export const EUROPA_DIGEST = 'bbcb1ac8bf5f6ffc';
export const EUROPA_FULL = 'b7ad54473a3fc2f0875e411ec33173d237f5a45eb283afdea32593153ab23330';
export const IO_ESCAPE_DIGEST = '2660d4d75354260c';
export const IO_ESCAPE_FULL = '21153e14d9b6066d876fb32be365477e326d2d242548f2d29e547ebc557e8896';
/** Circular, 300 km over the Earth and Venus, 200 km over Mars and Mercury. */
const PLANET = {
  earth: orbit(6_678_137, 7726, nudge('earth'), 3 * 86_400, 'earth'),
  venus: orbit(6_351_800, 7151.5, nudge('venus'), 3 * 86_400, 'venus'),
  mars: orbit(3_596_000, 3451.1, nudge('mars'), 3 * 86_400, 'mars'),
  mercury: orbit(2_640_000, 2888.8, nudge('mercury'), 3 * 86_400, 'mercury'),
};
export const PLANETS: Record<keyof typeof PLANET, { plan: typeof LOW; digest: string; full: string }> = {
  earth: { plan: PLANET.earth, digest: '3bf227d2a4a13c36', full: '1857aa674b07a6621d9ada84b7d98a0801d1d9ecad75e5e5a4118e9a75b3ded2' },
  venus: { plan: PLANET.venus, digest: 'd7d1ff1f29bc343d', full: 'd231ae14a35f56e0c82a3225b1548ac72d13402a103c58787f6410aa9db3aee1' },
  mars: { plan: PLANET.mars, digest: 'c6d268b8c572a712', full: '82e57a47ee992a1ae22d8a072a2d15e8951f77c83e343b2c8f7c543ad7cd4ae5' },
  mercury: { plan: PLANET.mercury, digest: 'e4abe0226cd44f2b', full: 'cb90ed1429b7aa99c74649f68a2916d135b1010165a4ed63b0dadeea13421f81' },
};
