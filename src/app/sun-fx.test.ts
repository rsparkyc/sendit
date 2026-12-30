import { describe, expect, it } from 'vitest';
import { detailAt, discCover, flareAt, prominencesAt } from './sun-fx';
import { layOut } from './sun-prominences';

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

describe('the two looks by the size of the disc', () => {
  it('glare far away, none with the disc resolved; the corona and prominences the other way around', () => {
    for (const px of [0.01, 1, 5]) expect([flareAt(px), detailAt(px), prominencesAt(px)]).toEqual([1, 0, 0]);
    for (const px of [80, 255, 5000]) expect([flareAt(px), detailAt(px), prominencesAt(px)]).toEqual([0, 1, 1]);
    expect(flareAt(35)).toBe(0); // gone well before the disc is large
  });
  it('cross-fades without a jump or a gap', () => {
    for (let px = 4; px < 100; px *= 1.02) {
      for (const f of [flareAt, detailAt, prominencesAt]) expect(Math.abs(f(px * 1.02) - f(px))).toBeLessThan(0.04);
      expect(flareAt(px) + detailAt(px)).toBeGreaterThan(0.75);
    }
  });
});

describe('prominences', () => {
  it('are the same on every load, on the sphere, all around it, and mostly low', () => {
    const a = layOut();
    expect(layOut()).toEqual(a);
    for (const p of a) {
      expect(Math.hypot(...p.at)).toBeCloseTo(1, 12);
      expect(p.height).toBeGreaterThan(0.02);
      expect(p.height).toBeLessThanOrEqual(0.3);
    }
    expect(a.filter((p) => p.height < 0.1).length).toBeGreaterThan(a.length / 2);
    for (const k of [0, 1, 2]) for (const s of [-1, 1]) expect(a.filter((p) => s * p.at[k] > 0.3).length).toBeGreaterThan(5);
  });
});
