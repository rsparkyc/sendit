import { describe, expect, it } from 'vitest';
import { coneExcess, coneFill, coneRings, CONE_FILL_RINGS, type FramePath } from '../src/app/paths';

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
    // Hull faces: each ring pair's 18 points (8 corners and the centre, twice) give a closed convex hull.
    const mesh = coneFill(paths, 1, { center: line(0, 0, 20) });
    expect(mesh.length).toBe(1);
    expect(mesh[0].index.length % 3).toBe(0);
    // Each hull face and its three side triangles to the mid centre.
    expect(mesh[0].index.length / 3 / 19).toBeGreaterThanOrEqual(4 * 12);
    expect(Math.max(...mesh[0].index)).toBeLessThan(mesh[0].verts.length / 3);
    expect(mesh[0].t.length).toBe(mesh[0].verts.length / 3);
    // t: 1 on the samples, 0 on the centres (every 9th ring vertex) and the 19 mid centres.
    expect([...mesh[0].t].filter((x) => x === 0).length).toBe(20 + 19);
    expect([...mesh[0].t].filter((x) => x === 1).length).toBe(8 * 20);
  });
  it('splits long cones into pieces that share their end ring', () => {
    const mesh = coneFill(corners(300), 1, { rings: 300, ringsPerPiece: 128 });
    expect(mesh.length).toBe(3);
    expect(mesh.reduce((s, m) => s + m.t.length - (m.t.length + 1) / 10 + 1, 0) / 9).toBe(300 + 2);
  });
  it('bounds the fill geometry for a worst-case 4,000-step leg', () => {
    // A twisting leg: the hull of each slice pair is a full 3D solid (the most faces).
    const twist = (a: number, r: number, n: number): FramePath => {
      const points = new Float64Array(3 * n), times = new Float64Array(n);
      for (let i = 0; i < n; i++) { const u = i / 10; points.set([i, r * u * Math.cos(a + i * 0.01), r * u * Math.sin(a + i * 0.01)], 3 * i); times[i] = i; }
      return { points, times };
    };
    const paths = Array.from({ length: 8 }, (_, j) => twist((j * Math.PI) / 4, 1 + (j % 2), 4000));
    const mesh = coneFill(paths, 1, { center: twist(0, 0, 4000), rings: CONE_FILL_RINGS });
    const tris = mesh.reduce((s, m) => s + m.index.length / 3, 0), verts = mesh.reduce((s, m) => s + m.t.length, 0);
    // Per slice pair at most 4 * 200 triangles (hullFaces' cap), 10 vertices per slice plus a mid point.
    expect(tris).toBeGreaterThan(0);
    expect(tris).toBeLessThanOrEqual((CONE_FILL_RINGS - 1) * 4 * 200);
    expect(verts).toBeLessThanOrEqual(CONE_FILL_RINGS * 11);
  });
  it('is empty with fewer than two usable paths', () => {
    expect(coneFill([line(0, 0, 5)], 1)).toEqual([]);
  });
});
