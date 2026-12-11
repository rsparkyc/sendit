import { describe, expect, it } from 'vitest';
import { discCover } from './sun-fx';

describe('discCover', () => {
  it('is 0 when the discs are apart and 1 when the occluder covers the Sun', () => {
    expect(discCover(1, 1, 2.5)).toBe(0);
    expect(discCover(1, 3, 0.5)).toBe(1);
  });
  it('is the area ratio for a small occluder inside the disc', () => {
    expect(discCover(1, 0.5, 0.1)).toBeCloseTo(0.25, 12);
  });
  it('is half for equal discs offset so that half overlaps, by symmetry at d=0 → 1, and grows as they close', () => {
    expect(discCover(1, 1, 0)).toBe(1);
    const a = discCover(1, 1, 1.5), b = discCover(1, 1, 1), c = discCover(1, 1, 0.5);
    expect(a).toBeGreaterThan(0);
    expect(b).toBeGreaterThan(a);
    expect(c).toBeGreaterThan(b);
    expect(c).toBeLessThan(1);
    // Two unit circles at distance 1 overlap by 2π/3 − √3/2.
    expect(b).toBeCloseTo((2 * Math.PI / 3 - Math.sqrt(3) / 2) / Math.PI, 12);
  });
});
