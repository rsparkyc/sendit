import { describe, expect, it } from 'vitest';
import { collinearX, lagrangePair, lagrangePoints } from './lagrange';

describe('lagrangePair', () => {
  const parents = [-1, 0, 1];
  it('follows the rotating frame, and the focus only when asked', () => {
    expect(lagrangePair('rotating', { kind: 'rotating', center: 1, secondary: 2 }, 0, parents)).toEqual([1, 2]);
    expect(lagrangePair('rotating', { kind: 'inertial', center: 1 }, 2, parents)).toBeNull();
    expect(lagrangePair('focus', { kind: 'inertial', center: 1 }, 2, parents)).toEqual([1, 2]);
    expect(lagrangePair('focus', { kind: 'barycentric' }, 0, parents)).toBeNull();
    expect(lagrangePair('off', { kind: 'rotating', center: 1, secondary: 2 }, 2, parents)).toBeNull();
  });
});

const GM_SUN = 1.32712440041e20;
const GM_EARTH = 3.986004418e14;
const GM_MOON = 4.9028e12;
const AU = 1.495978707e11;

/** Primary at the origin, secondary on a circular orbit of radius d, tilted out of the xy plane. */
function pair(d: number, g1: number, g2: number, tilt = 0.4) {
  const v = Math.sqrt((g1 + g2) / d);
  const pos = [0, 0, 0, d, 0, 0];
  const vel = [0, 0, 0, 0, v * Math.cos(tilt), v * Math.sin(tilt)];
  const out = new Float64Array(15);
  expect(lagrangePoints(0, 1, pos, vel, [g1, g2], out)).toBe(true);
  return { pos, out, vel };
}
const at = (a: ArrayLike<number>, i: number) => [a[3 * i], a[3 * i + 1], a[3 * i + 2]];
const dist = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

describe('Lagrange points', () => {
  it('collinear points satisfy the equilibrium condition', () => {
    for (const mu of [3e-6, 0.01215, 0.1, 0.5]) {
      for (const w of [1, 2, 3] as const) {
        const x = collinearX(mu, w);
        const a = x + mu, b = x - 1 + mu;
        const f = x - ((1 - mu) * a) / Math.abs(a) ** 3 - (mu * b) / Math.abs(b) ** 3;
        expect(Math.abs(f)).toBeLessThan(1e-9);
      }
      expect(collinearX(mu, 1)).toBeGreaterThan(-mu);
      expect(collinearX(mu, 1)).toBeLessThan(1 - mu);
      expect(collinearX(mu, 2)).toBeGreaterThan(1 - mu);
      expect(collinearX(mu, 3)).toBeLessThan(-mu);
    }
  });

  it('Sun–Earth L1 and L2 are about 1.5 million km from Earth', () => {
    const { pos, out } = pair(AU, GM_SUN, GM_EARTH);
    const earth = at(pos, 1);
    expect(dist(at(out, 0), earth) / 1.5e9).toBeCloseTo(1, 1);
    expect(dist(at(out, 1), earth) / 1.5e9).toBeCloseTo(1, 1);
    // L1 sunward of Earth, L2 beyond it, L3 opposite: about 1 AU from the Sun.
    expect(at(out, 0)[0]).toBeLessThan(AU);
    expect(at(out, 1)[0]).toBeGreaterThan(AU);
    expect(at(out, 2)[0] / -AU).toBeCloseTo(1, 4);
  });

  it('Earth–Moon L1 is about 326,000 km from Earth, L2 about 449,000 km', () => {
    const { out } = pair(384_400e3, GM_EARTH, GM_MOON);
    expect(Math.abs(dist(at(out, 0), [0, 0, 0]) - 326_400e3)).toBeLessThan(1_500e3);
    expect(Math.abs(dist(at(out, 1), [0, 0, 0]) - 448_900e3)).toBeLessThan(1_500e3);
  });

  it('L4 and L5 form equilateral triangles with the pair, in the orbit plane, L4 leading', () => {
    const d = 384_400e3;
    const { pos, out, vel } = pair(d, GM_EARTH, GM_MOON);
    const p = at(pos, 0), s = at(pos, 1);
    for (const k of [3, 4]) {
      const l = at(out, k);
      expect(dist(l, p) / d).toBeCloseTo(1, 9);
      expect(dist(l, s) / d).toBeCloseTo(1, 9);
      // In the plane spanned by r and v (normal = (0, -sin, cos) of the tilt).
      expect(Math.abs(l[0] * 0 + l[1] * -Math.sin(0.4) + l[2] * Math.cos(0.4)) / d).toBeLessThan(1e-12);
    }
    const lead = (k: number) => at(out, k)[1] * vel[4] + at(out, k)[2] * vel[5];
    expect(lead(3)).toBeGreaterThan(0);
    expect(lead(4)).toBeLessThan(0);
  });

  it('rejects degenerate geometry', () => {
    const out = new Float64Array(15);
    expect(lagrangePoints(0, 1, [0, 0, 0, 1, 0, 0], [0, 0, 0, 1, 0, 0], [1, 1e-3], out)).toBe(false);
    expect(lagrangePoints(0, 1, [0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 1, 0], [1, 1e-3], out)).toBe(false);
  });
});
