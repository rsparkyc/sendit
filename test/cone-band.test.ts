import { describe, expect, it } from 'vitest';
import { coneBand, type FramePath } from '../src/app/paths';

const line = (y: number, n: number, t0 = 0): FramePath => {
  const points = new Float64Array(3 * n), times = new Float64Array(n);
  for (let i = 0; i < n; i++) { points.set([i, y * i, 0], 3 * i); times[i] = t0 + i; }
  return { points, times };
};

describe('coneBand (issue #174)', () => {
  it('spans the two samples whose ends lie farthest apart, interpolating the second at the first one\'s times', () => {
    const band = coneBand([line(0.1, 5), line(-1, 9, -0.5), line(2, 5)], 1);
    expect(band).toHaveLength(1);
    const v = band[0].verts;
    // Rails: the y = -x sample (t -0.5..7.5) and y = 2x (t 0..4) at the first one's times inside 0..4; last t = 3.5.
    expect(v.length / 6).toBeGreaterThanOrEqual(4);
    const last = v.length - 6;
    const ys = [v[last + 1] + band[0].anchor[1], v[last + 4] + band[0].anchor[1]].sort((a, b) => a - b);
    expect(ys[0]).toBeCloseTo(-4, 5);
    expect(ys[1]).toBeCloseTo(7, 5);
  });
  it('splits long bands into pieces that share their end pair', () => {
    const band = coneBand([line(0, 600), line(1, 600)], 1, 256);
    expect(band.length).toBe(3);
    expect(band.reduce((s, b) => s + b.verts.length / 6, 0)).toBe(600 + 2);
  });
  it('is empty with fewer than two usable paths', () => {
    expect(coneBand([line(0, 5)], 1)).toEqual([]);
  });
});
