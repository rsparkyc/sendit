/**
 * Lagrange points L1–L5 of a primary–secondary pair, for display only. Pure; no DOM, no three.js,
 * and nothing here feeds the propagation or the replay.
 *
 * The points are those of the circular restricted three-body problem (CR3BP), placed in the pair's
 * instantaneous geometry: with mass ratio μ = GM2 / (GM1 + GM2), separation d and the synodic axes
 * (x̂ from the primary toward the secondary, ẑ along the secondary's orbital angular momentum about
 * the primary, ŷ = ẑ × x̂), a point at normalized synodic coordinates (x, y) sits at
 *
 *     barycenter + d (x x̂ + y ŷ),     barycenter = primary + μ d x̂.
 *
 * In those coordinates the primary is at x = −μ and the secondary at x = 1 − μ. L4 and L5 are the
 * equilateral points (½ − μ, ±√3/2), L4 leading the secondary. L1 (between the bodies), L2 (beyond the
 * secondary) and L3 (beyond the primary) are the roots of the collinear equilibrium condition
 *
 *     f(x) = x − (1 − μ)(x + μ)/|x + μ|³ − μ(x − 1 + μ)/|x − 1 + μ|³ = 0,
 *
 * found by bisection: f is strictly increasing on each of the three intervals the bodies split the
 * x axis into, and goes from −∞ to +∞ across each, so each holds exactly one root.
 *
 * The synodic axes are those of the rotating frame (frames.ts) for the same pair, so in that frame the
 * points hold still. A barycentric synodic frame (issue #88) differs only by its origin.
 */

/** Normalized synodic x of a collinear point (1, 2 or 3) for mass ratio mu in (0, 0.5]. */
export function collinearX(mu: number, which: 1 | 2 | 3): number {
  const f = (x: number) => {
    const a = x + mu;
    const b = x - 1 + mu;
    return x - ((1 - mu) * a) / Math.abs(a * a * a) - (mu * b) / Math.abs(b * b * b);
  };
  let lo: number, hi: number;
  if (which === 1) {
    lo = -mu;
    hi = 1 - mu;
  } else if (which === 2) {
    lo = 1 - mu;
    hi = 2;
  } else {
    lo = -2;
    hi = -mu;
  }
  // Open interval: the end points are singular (the bodies) or far outside every root.
  for (let i = 0; i < 200; i++) {
    const mid = 0.5 * (lo + hi);
    if (mid <= lo || mid >= hi) break;
    const v = f(mid);
    if (v === 0) return mid;
    if (v < 0) lo = mid;
    else hi = mid;
  }
  return 0.5 * (lo + hi);
}

/** Normalized synodic (x, y) of L1..L5 for mass ratio mu: [x1, y1, …, x5, y5]. */
export function synodicPoints(mu: number): number[] {
  const h = Math.sqrt(3) / 2;
  return [collinearX(mu, 1), 0, collinearX(mu, 2), 0, collinearX(mu, 3), 0, 0.5 - mu, h, 0.5 - mu, -h];
}

export const LAGRANGE_NAMES = ['L1', 'L2', 'L3', 'L4', 'L5'] as const;

/** One-line description of each point, for titles and tap popovers. */
export function lagrangeDescription(k: number, primary: string, secondary: string): string {
  switch (k) {
    case 0: return `L1 of ${primary}–${secondary}: between the two, where their pulls and the orbital motion balance.`;
    case 1: return `L2 of ${primary}–${secondary}: beyond ${secondary}, on the far side from ${primary}.`;
    case 2: return `L3 of ${primary}–${secondary}: on the far side of ${primary}, opposite ${secondary}.`;
    case 3: return `L4 of ${primary}–${secondary}: 60° ahead of ${secondary} in its orbit.`;
    default: return `L5 of ${primary}–${secondary}: 60° behind ${secondary} in its orbit.`;
  }
}

/**
 * ICRF positions of L1..L5 (15 numbers, L1 first) of the pair (primary, secondary) from their
 * positions and velocities (3*count arrays) and GMs. False if the geometry is degenerate (coincident
 * bodies, purely radial motion, no mass).
 */
export function lagrangePoints(
  primary: number,
  secondary: number,
  pos: ArrayLike<number>,
  vel: ArrayLike<number>,
  gm: ArrayLike<number>,
  out: Float64Array,
): boolean {
  const g1 = gm[primary], g2 = gm[secondary];
  if (!(g1 > 0) || !(g2 >= 0)) return false;
  const mu = Math.min(g1, g2) / (g1 + g2);
  const swap = g2 > g1; // keep μ ≤ ½: the formulas take the heavier body as the primary
  const p = 3 * (swap ? secondary : primary), s = 3 * (swap ? primary : secondary);
  const rx = pos[s] - pos[p], ry = pos[s + 1] - pos[p + 1], rz = pos[s + 2] - pos[p + 2];
  const vx = vel[s] - vel[p], vy = vel[s + 1] - vel[p + 1], vz = vel[s + 2] - vel[p + 2];
  const d = Math.hypot(rx, ry, rz);
  const hx = ry * vz - rz * vy, hy = rz * vx - rx * vz, hz = rx * vy - ry * vx;
  const h = Math.hypot(hx, hy, hz);
  if (!(d > 0) || !(h > 0)) return false;
  const xx = rx / d, xy = ry / d, xz = rz / d;
  const zx = hx / h, zy = hy / h, zz = hz / h;
  const yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx;
  const bx = pos[p] + mu * rx, by = pos[p + 1] + mu * ry, bz = pos[p + 2] + mu * rz;
  const q = synodicPoints(mu);
  for (let k = 0; k < 5; k++) {
    const a = d * q[2 * k], b = d * q[2 * k + 1];
    out[3 * k] = bx + a * xx + b * yx;
    out[3 * k + 1] = by + a * xy + b * yy;
    out[3 * k + 2] = bz + a * xz + b * yz;
  }
  return true;
}

/** Which pair's points are drawn: the rotating frame's pair only, also the focused body with its parent, or none. */
export type LagrangeMode = 'rotating' | 'focus' | 'off';

/**
 * The (primary, secondary) pair whose points are drawn, or null. A rotating frame shows its own
 * pair (where the points hold still); with mode 'focus', other frames show the focused body and the
 * body it orbits. `frame` is a FrameSpec (structurally, so a future barycentric pair frame can join).
 */
export function lagrangePair(
  mode: LagrangeMode,
  frame: { kind: string; center?: number; secondary?: number },
  focus: number | null,
  parents: readonly number[],
): [number, number] | null {
  if (mode === 'off') return null;
  if (frame.kind === 'rotating' && frame.center !== undefined && frame.secondary !== undefined) return [frame.center, frame.secondary];
  if (mode === 'focus' && focus !== null && focus >= 0 && parents[focus] >= 0) return [parents[focus], focus];
  return null;
}
