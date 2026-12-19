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
    // straight across the track, so both the tube and the same-time chords are drawn (and coincide). A narrow cone
    // (opening at 0.1 per unit along the track).
    const narrow = [-1, 1].flatMap((y) => [-1, 1].flatMap((z) => [line(y / 10, z / 10, 20), line(y / 20, z / 20, 20)]));
    const g = coneFillGeometry(narrow, { center: line(0, 0, 20) })!;
    expect(g.perRing).toBe(17);
    expect(g.t.length).toBe(17 * 20);
    expect([...g.t].filter((x) => x === 1).length).toBe(16 * 20);
    expect(g.index.length / 3).toBe(2 * (19 * 8 * 2 + 20 * 12));
    expect(Math.max(...g.index)).toBeLessThan(g.t.length);
    // The fill covers a point between the flights, seen from the side and end-on; not one outside them.
    const w = 20;
    expect(coneFillExcess(g, [10, 0.3, -0.2], [0, 0, 1], w)).toBe(0);
    expect(coneFillExcess(g, [10, 0.3, -0.2], [1, 0, 0], w)).toBe(0);
    expect(coneFillExcess(g, [10, 1.2, 0], [0, 0, 1], w)).toBeGreaterThan(0);
    // A wide cone (45 degrees) fanning out steadily from its burn stays coherent too.
    expect(coneFillGeometry(paths, { center: line(0, 0, 20) })!.coherent).toBe(20);
    const mesh = coneFill(narrow, 1, { center: line(0, 0, 20) });
    expect(mesh.length).toBe(1);
    expect(mesh[0].index.length).toBe(g.index.length);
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
  it('stops the fill where a flyby scatters the samples, with no large triangle', () => {
    // Approach along x, a tight bend (radius 50) at the "periapsis", then away along y. The samples stay within 1 of
    // the centre until the bend; past it each heads off its own way (as onto different orbits after a close flyby).
    const N = 2000, R = 50;
    const at = (i: number): [number, number] => {
      const s = i - 1000; // arc length from the periapsis
      if (s < 0) return [s, 0];
      const a = Math.min(s / R, Math.PI / 2);
      return s <= (R * Math.PI) / 2 ? [R * Math.sin(a), R * (1 - Math.cos(a))] : [R, R + s - (R * Math.PI) / 2];
    };
    const flight = (j: number | null): FramePath => {
      const points = new Float64Array(3 * N), times = new Float64Array(N);
      for (let i = 0; i < N; i++) {
        const [x, y] = at(i);
        let ox = 0, oy = 0, oz = 0;
        if (j !== null) {
          const ang = (j * Math.PI) / 4, after = Math.max(0, i - 1000);
          oz = j % 2 ? 1 : -1;
          ox = Math.cos(ang) * (1 + after * 2); oy = Math.sin(ang) * (1 + after * 2);
        }
        points.set([x + ox, y + oy, oz], 3 * i); times[i] = i;
      }
      return { points, times };
    };
    const g = coneFillGeometry(Array.from({ length: 8 }, (_, j) => flight(j)), { center: flight(null), rings: 300 })!;
    // The fill stops near the periapsis (slice ~150 of 300), not at the end.
    expect(g.coherent).toBeGreaterThan(100);
    expect(g.coherent).toBeLessThan(160);
    expect(g.index.length).toBeGreaterThan(0);
    let longest = 0;
    // Samples fanning apart get no ribbon past the split (at most a quad or so right at it, before they open up).
    expect(g.ribbons).toBeLessThanOrEqual(8);
    for (let f = 0; f < g.index.length; f += 3) {
      const v = [g.index[f], g.index[f + 1], g.index[f + 2]];
      // No triangle past the last sample's stop, and none using a sample's points past its own stop.
      expect(Math.max(...v.map((x) => Math.floor(x / g.perRing)))).toBeLessThanOrEqual(Math.max(...g.diverged) + 6);
      for (const x of v) {
        const sl = Math.floor(x / g.perRing), j = (x % g.perRing) % (g.samples + 1);
        // (A cross-section point may sit a few slices ahead of the sample's own index: as it opens, its match leads.)
        if (x % g.perRing !== g.samples) expect(sl).toBeLessThanOrEqual(g.diverged[j] + 6);
      }
      for (let e = 0; e < 3; e++) {
        const a = v[e], b = v[(e + 1) % 3];
        longest = Math.max(longest, Math.hypot(g.points[3 * a] - g.points[3 * b], g.points[3 * a + 1] - g.points[3 * b + 1], g.points[3 * a + 2] - g.points[3 * b + 2]));
      }
    }
    // Every triangle is local: the samples stay within ~1 of the centre where they are coherent,
    // slices are ~7 apart.
    expect(longest).toBeLessThan(30);
  });
  it('past divergence, shades between neighbours that travel together and not between those that separate', () => {
    // A straight centre; every sample is thrown off halfway, each its own way, except samples 0 and 1 (neighbours,
    // corners differing in one bit), which go off together 0.5 apart.
    const N = 400;
    const dirs = [[0, 1], [0, 1], [1, 0], [-1, 0], [0, -1], [0.7, 0.7], [-0.7, 0.7], [0.7, -0.7]];
    const flight = (j: number | null): FramePath => {
      const points = new Float64Array(3 * N), times = new Float64Array(N);
      for (let i = 0; i < N; i++) {
        let oy = 0, oz = 0;
        if (j !== null) {
          const ang = (j * Math.PI) / 4;
          oy = Math.cos(ang) * 0.5; oz = Math.sin(ang) * 0.5;
          if (i > N / 2) { oy += dirs[j][0] * (i - N / 2) * 20; oz += dirs[j][1] * (i - N / 2) * 20; }
          if (j <= 1 && i > N / 2) { oy = (j - 0.5) * 0.5 + dirs[j][0] * (i - N / 2) * 20; oz = dirs[j][1] * (i - N / 2) * 20; }
        }
        points.set([i, oy, oz], 3 * i); times[i] = i;
      }
      return { points, times };
    };
    const g = coneFillGeometry(Array.from({ length: 8 }, (_, j) => flight(j)), { center: flight(null), rings: 100 })!;
    for (let j = 0; j < 8; j++) expect(g.diverged[j]).toBeLessThan(60);
    expect(g.ribbons).toBeGreaterThan(50);
    // Every ribbon triangle joins samples 0 and 1 only (or the midpoint of their edge, the first), past the divergence.
    const first = g.index.length - 3 * g.ribbons, m = g.samples, K = 2 * m + 1;
    for (let f = first; f < g.index.length; f++) {
      const x = g.index[f], q = (x % g.perRing) - K;
      expect(q === 0 || q === 1 || q === m + 1).toBe(true);
      expect(Math.floor(x / g.perRing)).toBeGreaterThanOrEqual(Math.min(g.diverged[0], g.diverged[1]) - 1);
    }
  });
  it('past divergence, the ribbons are brightest inside the band, never on its outer flights', () => {
    // Samples 0, 1 and 3 go off together in a row (0 and 3 outermost, 1 between; edges 0-1 and 1-3), the rest scatter.
    const N = 400;
    const dirs = [[0, 1], [0, 1], [1, 0], [0, 1], [0, -1], [0.7, 0.7], [-0.7, 0.7], [0.7, -0.7]];
    const across: Record<number, number> = { 0: -0.5, 1: 0, 3: 0.5 };
    const flight = (j: number | null): FramePath => {
      const points = new Float64Array(3 * N), times = new Float64Array(N);
      for (let i = 0; i < N; i++) {
        let oy = 0, oz = 0;
        if (j !== null) {
          const ang = (j * Math.PI) / 4;
          oy = Math.cos(ang) * 0.5; oz = Math.sin(ang) * 0.5;
          if (i > N / 2) {
            if (j in across) { oy = across[j]; oz = (i - N / 2) * 20; }
            else { oy += dirs[j][0] * (i - N / 2) * 20; oz += dirs[j][1] * (i - N / 2) * 20; }
          }
        }
        points.set([i, oy, oz], 3 * i); times[i] = i;
      }
      return { points, times };
    };
    const g = coneFillGeometry(Array.from({ length: 8 }, (_, j) => flight(j)), { center: flight(null), rings: 100 })!;
    expect(g.ribbons).toBeGreaterThan(50);
    const first = g.index.length - 3 * g.ribbons, m = g.samples, K = 2 * m + 1;
    // Per slice, the brightest (least t) ribbon vertex, and the t of the outer flights 0 and 3.
    const best = new Map<number, [number, number]>();
    const outer = new Map<number, number[]>();
    for (let f = first; f < g.index.length; f++) {
      const x = g.index[f], sl = Math.floor(x / g.perRing), q = (x % g.perRing) - K;
      if (!best.has(sl) || g.t[x] < best.get(sl)![0]) best.set(sl, [g.t[x], q]);
      if (q === 0 || q === 3) outer.set(sl, [...(outer.get(sl) ?? []), g.t[x]]);
    }
    expect(best.size).toBeGreaterThan(20);
    for (const [sl, [tb, q]] of best) {
      // The brightest point is inside the band (sample 1 or an edge's midpoint), well brighter than the edges.
      expect(q === 0 || q === 3).toBe(false);
      expect(tb).toBeLessThan(0.6);
      // (Once they are in a row: at the split itself they still sit round the centre.)
      if (sl > Math.max(g.diverged[0], g.diverged[1], g.diverged[3]) + 1) for (const to of outer.get(sl) ?? []) expect(to).toBeCloseTo(1, 1);
    }
  });
  it('cuts only the sample that diverges; the fill between the others goes on', () => {
    // A straight cone of 8 samples within 1 of the centre; sample 0 is thrown sharply away halfway.
    const N = 400;
    const flight = (j: number | null): FramePath => {
      const points = new Float64Array(3 * N), times = new Float64Array(N);
      for (let i = 0; i < N; i++) {
        let oy = 0, oz = 0;
        if (j !== null) { const ang = (j * Math.PI) / 4; oy = Math.cos(ang) * (1 + i / N); oz = Math.sin(ang) * (1 + i / N); }
        if (j === 0 && i > N / 2) oy += (i - N / 2) * 20;
        points.set([i, oy, oz], 3 * i); times[i] = i;
      }
      return { points, times };
    };
    const g = coneFillGeometry(Array.from({ length: 8 }, (_, j) => flight(j)), { center: flight(null), rings: 100 })!;
    expect(g.diverged[0]).toBeGreaterThan(45);
    expect(g.diverged[0]).toBeLessThan(60);
    for (let j = 1; j < 8; j++) expect(g.diverged[j]).toBe(100);
    const last = Math.max(...Array.from(g.index, (x) => Math.floor(x / g.perRing)));
    expect(last).toBe(99);
    for (const x of g.index) if (x % g.perRing === 0) expect(Math.floor(x / g.perRing)).toBeLessThanOrEqual(g.diverged[0] + 2);
  });
  it('is empty with fewer than two usable paths', () => {
    expect(coneFill([line(0, 0, 5)], 1)).toEqual([]);
  });
});
