/**
 * The Earth–Moon L1 point at time t, from the real ephemeris: the position the map's Lagrange markers
 * use (src/app/lagrange.ts lagrangePoints, the instantaneous collinear point on the Earth–Moon line),
 * and its velocity by a central difference. Barycentric ICRF, m and m/s. Advisory (tests only).
 */
import { lagrangePoints } from '../../src/app/lagrange';
import { J2000_BODIES } from '../../src/physics/solar-system';
import { realEphemeris } from './real-world';

const E = J2000_BODIES.findIndex((b) => b.id === 'earth');
const M = J2000_BODIES.findIndex((b) => b.id === 'moon');
const GM = [J2000_BODIES[E].gm, J2000_BODIES[M].gm];

function l1Position(t: number): number[] {
  const a = new Float64Array(6), b = new Float64Array(6), out = new Float64Array(15);
  realEphemeris!.bodyState(E, t, a);
  realEphemeris!.bodyState(M, t, b);
  const pos = [a[0], a[1], a[2], b[0], b[1], b[2]];
  const vel = [a[3], a[4], a[5], b[3], b[4], b[5]];
  if (!lagrangePoints(0, 1, pos, vel, GM, out)) throw new Error('l1: degenerate geometry');
  return [out[0], out[1], out[2]];
}

/** [x, y, z, vx, vy, vz] of Earth–Moon L1 at t (TDB s). */
export function l1State(t: number): number[] {
  const p = l1Position(t), a = l1Position(t - 10), b = l1Position(t + 10);
  return [...p, (b[0] - a[0]) / 20, (b[1] - a[1]) / 20, (b[2] - a[2]) / 20];
}

/** Distance (m) and relative speed (m/s) of a state [x, y, z, vx, vy, vz] from L1 at t. */
export function fromL1(t: number, y: ArrayLike<number>): { d: number; v: number } {
  const L = l1State(t);
  return { d: Math.hypot(y[0] - L[0], y[1] - L[1], y[2] - L[2]), v: Math.hypot(y[3] - L[3], y[4] - L[4], y[5] - L[5]) };
}
