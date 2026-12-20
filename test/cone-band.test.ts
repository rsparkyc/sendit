import { describe, expect, it } from 'vitest';
import { coneExcess, coneFill, coneFillExcess, coneFillGeometry, coneRings, CONE_FILL_RINGS, type FramePath } from '../src/app/paths';

/** A straight sample flight from (0, y0, z0) along x, with an offset growing as (y, z) per second. */
const line = (y: number, z: number, n: number, t0 = 0): FramePath => {
  const points = new Float64Array(3 * n), times = new Float64Array(n);
  for (let i = 0; i < n; i++) { const t = t0 + i; points.set([t, y * t, z * t], 3 * i); times[i] = t; }
  return { points, times };
};
const corners = (n: number) => [-1, 1].flatMap((y) => [-1, 1].flatMap((z) => [line(y, z, n), line(y * 0.5, z * 0.5, n)]));

describe('cone envelope (issues #174, #179)', () => {
  it('rings sample every flight at matched times, the centre last', () => {
    const r = coneRings([line(1, 0, 5), line(-1, 0, 9, -0.5)], { center: line(0, 0, 5) })!;
    expect(r.perRing).toBe(3);
    expect([...r.times]).toEqual([0, 1, 2, 3, 4]);
    // At t = 4: (4, 4, 0), (4, -4, 0) interpolated, centre (4, 0, 0).
    expect([...r.points.slice(36, 45)].map((x) => Math.round(x * 1e9) / 1e9)).toEqual([4, 4, 0, 4, -4, 0, 4, 0, 0]);
  });
  it('scales the samples toward the centre', () => {
    const r = coneRings([line(1, 0, 3), line(-1, 0, 3)], { center: line(0, 0, 3), scale: 0.5 })!;
    expect(r.points[3 * (3 * 2) + 1]).toBeCloseTo(1, 12);
  });
  it('the fill covers every point between the flights, from any direction', () => {
    const paths = corners(20);
    const r = coneRings(paths, { center: line(0, 0, 20) })!;
    for (const v of [[0, 0, 1], [0, 1, 0], [1, 0, 0], [0.6, 0, 0.8]]) {
      expect(coneExcess(r, 10, [10, 3, -2], v)).toBe(0);
    }
    expect(coneExcess(r, 10, [10, 12, 0], [0, 0, 1])!).toBeCloseTo(2 / 20, 9);
    // Per slice: 8 cross-section points, the centre, the 8 samples at that time. Per slice pair and sample, two
    // strip triangles; per slice, one from the centre to each of the error box's 12 edges. Here the samples lie
    // straight across the track, so both the tube and the same-time chords are drawn (and coincide).
    const g = coneFillGeometry(paths, { center: line(0, 0, 20) })!;
    expect(g.perRing).toBe(17);
    expect(g.t.length).toBe(17 * 20);
    expect([...g.t].filter((x) => x === 1).length).toBe(16 * 20);
    expect(g.index.length / 3).toBe(2 * (19 * 8 * 2 + 20 * 12));
    expect(Math.max(...g.index)).toBeLessThan(g.t.length);
    // The fill covers a point between the flights, seen from the side and end-on; not one outside them.
    const w = 20;
    expect(coneFillExcess(g, [10, 3, -2], [0, 0, 1], w)).toBe(0);
    expect(coneFillExcess(g, [10, 3, -2], [1, 0, 0], w)).toBe(0);
    expect(coneFillExcess(g, [10, 12, 0], [0, 0, 1], w)).toBeGreaterThan(0);
    const mesh = coneFill(paths, 1, { center: line(0, 0, 20) });
    expect(mesh.length).toBe(1);
    expect(mesh[0].index.length).toBe(g.index.length);
  });
  it('joins every pair of flights when the 8 are not the corners of one burn’s error box (#203)', () => {
    const g = coneFillGeometry(corners(20), { center: line(0, 0, 20), box: false })!;
    expect(g.index.length / 3).toBe(2 * (19 * 8 * 2 + 20 * 28));
  });
  it('never bridges across a spiral: every triangle stays beside the centre flight', () => {
    // A centre flight spiralling out, its samples spread far along the track (turns ahead or behind) and a
    // little across it: a fill built from same-time cross-sections would sweep across the spiral's inside.
    const N = 3000;
    const spiral = (lead: number, off: number): FramePath => {
      const points = new Float64Array(3 * N), times = new Float64Array(N);
      for (let i = 0; i < N; i++) { const a = i * 0.01 * (1 + (lead * i) / N), R = 100 + a * 10 + (off * i) / N; points.set([R * Math.cos(a), R * Math.sin(a), 0], 3 * i); times[i] = i; }
      return { points, times };
    };
    const centre = spiral(0, 0);
    const paths = Array.from({ length: 8 }, (_, j) => spiral((j & 1 ? 1 : -1) * 0.3, (j & 2 ? 1 : -1) * 3));
    const g = coneFillGeometry(paths, { center: centre, rings: 600 })!;
    // The loops lie 63 apart; the samples reach 3 across the track.
    const flights = [centre, ...paths];
    const distToFlights = (x: number, y: number) => { let b = Infinity; for (const f of flights) for (let i = 0; i < N; i++) b = Math.min(b, Math.hypot(f.points[3 * i] - x, f.points[3 * i + 1] - y)); return b; };
    for (let f = 0; f < g.index.length; f += 12) {
      // Each triangle's centroid (every 4th) stays within about the samples' cross-track reach of the flights; one
      // bridging the spiral's loops would lie some 30 away from all of them.
      let x = 0, y = 0;
      for (let v = 0; v < 3; v++) { x += g.points[3 * g.index[f + v]] / 3; y += g.points[3 * g.index[f + v] + 1] / 3; }
      expect(distToFlights(x, y)).toBeLessThan(10);
    }
  });
  it('splits long cones into pieces that share their end ring', () => {
    const mesh = coneFill(corners(300), 1, { rings: 300, ringsPerPiece: 128 });
    expect(mesh.length).toBe(3);
    expect(mesh.reduce((s, m) => s + m.t.length, 0) / 17).toBe(300 + 2);
    expect(mesh.reduce((s, m) => s + m.index.length, 0)).toBe(coneFillGeometry(corners(300), { rings: 300 })!.index.length);
  });
  it('bounds the fill geometry for a worst-case 4,000-step leg', () => {
    const twist = (a: number, r: number, n: number): FramePath => {
      const points = new Float64Array(3 * n), times = new Float64Array(n);
      for (let i = 0; i < n; i++) { const u = i / 10; points.set([i, r * u * Math.cos(a + i * 0.01), r * u * Math.sin(a + i * 0.01)], 3 * i); times[i] = i; }
      return { points, times };
    };
    const paths = Array.from({ length: 8 }, (_, j) => twist((j * Math.PI) / 4, 1 + (j % 2), 4000));
    const mesh = coneFill(paths, 1, { center: twist(0, 0, 4000), rings: CONE_FILL_RINGS });
    const tris = mesh.reduce((s, m) => s + m.index.length / 3, 0), verts = mesh.reduce((s, m) => s + m.t.length, 0);
    // 17 vertices per slice (pieces share an end ring); per slice at most 2 * (16 + 12) triangles.
    expect(tris).toBeGreaterThan(0);
    expect(tris).toBeLessThanOrEqual((CONE_FILL_RINGS + 5) * 56);
    expect(verts).toBeLessThanOrEqual((CONE_FILL_RINGS + 5) * 17);
  });
  it('is empty with fewer than two usable paths', () => {
    expect(coneFill([line(0, 0, 5)], 1)).toEqual([]);
  });
});
