import { describe, expect, it } from 'vitest';
import { deriveMeta } from './body-meta';
import { anchorRuns, anchorSegments, bodyPath, boundOf, frameAt, keplerPosition, longEnough, pathArc, pathArcs, PATH_MAX_TURN, refinePath, trajectoryPath, trajectoryPathJob, type FrameContext, type FramePath } from './paths';
import { toFrame } from './frames';
import { BODIES, Ephemeris } from './physics';
import { stateAt, trajectoryFrom } from './trajectory';

/** Body 0 fixed at a large offset (like the Sun far from a planet), body 1 circling it with period 2*pi. */
const OFFSET = 7.5e12;
const ctx: FrameContext = {
  count: 2,
  gm: [1, 1e-6],
  evaluate(t, pos, vel) {
    if (t < -100 || t > 100) return false;
    pos.set([OFFSET, 0, 0, OFFSET + 1e8 * Math.cos(t), 1e8 * Math.sin(t), 0]);
    vel.set([0, 0, 0, -1e8 * Math.sin(t), 1e8 * Math.cos(t), 0]);
    return true;
  },
};

describe('paths', () => {
  it('body path in a centered inertial frame is a circle; in the rotating frame a point', () => {
    const p = bodyPath(ctx, { kind: 'inertial', center: 0 }, 1, 0, 2 * Math.PI, 64);
    for (let i = 0; i < p.times.length; i++) {
      // Without a display pole the inertial frame keeps ecliptic axes, which tilt the circle; the radius is preserved.
      expect(Math.hypot(p.points[3 * i], p.points[3 * i + 1], p.points[3 * i + 2])).toBeCloseTo(1e8, 1);
    }
    const r = bodyPath(ctx, { kind: 'rotating', center: 0, secondary: 1 }, 1, 0, 2 * Math.PI, 64);
    for (let i = 0; i < r.times.length; i++) {
      expect(r.points[3 * i]).toBeCloseTo(1e8, 1);
      expect(Math.abs(r.points[3 * i + 1])).toBeLessThan(1e-2);
    }
  });

  it('gives the same trajectory path in slices as in one go, bit for bit, gaps included', () => {
    const data: number[] = [];
    for (let i = 0; i <= 3000; i++) {
      const t = 80 + i * 0.01; // past the end of the coverage at t = 100
      const r = 1e8 + 1000 + i;
      data.push(t, OFFSET + r * Math.cos(t), r * Math.sin(t), i, -r * Math.sin(t), r * Math.cos(t), 0);
    }
    const tr = trajectoryFrom(Float64Array.from(data));
    const gappy: FrameContext = { ...ctx, evaluate: (t, pos, vel) => !(t > 85 && t < 86) && ctx.evaluate(t, pos, vel) };
    const spec = { kind: 'rotating', center: 0, secondary: 1 } as const;
    // As it was written before it could be sliced.
    const points: number[] = [], times: number[] = [], q = [0, 0, 0];
    for (let i = 0; i < tr.n; i++) {
      const f = frameAt(gappy, spec, tr.data[7 * i]);
      if (!f) continue;
      toFrame(f, tr.data, 7 * i + 1, q, 0);
      points.push(...q);
      times.push(tr.data[7 * i]);
    }
    const whole = trajectoryPath(gappy, spec, tr);
    expect(whole.times).toEqual(Float64Array.from(times));
    expect(whole.points).toEqual(Float64Array.from(points));
    const job = trajectoryPathJob(gappy, spec, tr);
    let sliced: FramePath | null = null;
    let slices = 1;
    while (!(sliced = job.step(-1))) slices++; // a deadline already past: the least work per step
    expect(slices).toBeGreaterThan(10);
    expect(sliced).toEqual(whole);
  });

  it('drops samples outside ephemeris coverage', () => {
    const p = bodyPath(ctx, { kind: 'barycentric' }, 1, 50, 150, 100);
    expect(p.times.length).toBe(51);
    expect(p.times[p.times.length - 1]).toBe(100);
  });

  it('splits the path at a coverage gap instead of bridging it with a chord', () => {
    const gappy: FrameContext = { ...ctx, evaluate: (t, pos, vel) => !(t > 1 && t < 4) && ctx.evaluate(t, pos, vel) };
    const p = bodyPath(gappy, { kind: 'barycentric' }, 1, 0, 2 * Math.PI, 64);
    expect(p.runs!.length).toBe(2);
    const segs = anchorRuns(p, 1);
    expect(segs.length).toBe(2);
    // No segment step is longer than one sample's arc (2*pi*1e8/64 ~ 1e7 m).
    for (const sg of segs) for (let i = 3; i < sg.verts.length; i += 3) {
      expect(Math.hypot(sg.verts[i] - sg.verts[i - 3], sg.verts[i + 1] - sg.verts[i - 2], sg.verts[i + 2] - sg.verts[i - 1])).toBeLessThan(1.1e7);
    }
  });

  it('fills a partly covered orbit about its parent with the Kepler ellipse: closed and on the circle', () => {
    // mu so that the circle of radius 1e8 at speed 1e8 m/s has period 2*pi: mu = r v^2.
    const c2: FrameContext = { ...ctx, gm: [1e24 - 1e-6, 1e-6], evaluate: (t, pos, vel) => t >= 0 && t <= 1 && ctx.evaluate(t, pos, vel) };
    const p = bodyPath(c2, { kind: 'inertial', center: 0 }, 1, -Math.PI, Math.PI, 72, true);
    expect(p.times.length).toBe(73);
    expect(p.runs!.length).toBe(1);
    expect(p.filled).toBeGreaterThan(50);
    for (let i = 0; i < p.times.length; i++) expect(Math.hypot(p.points[3 * i], p.points[3 * i + 1], p.points[3 * i + 2]) / 1e8).toBeCloseTo(1, 6);
    // Closed: the first and last samples (one period apart) coincide.
    const n = p.times.length - 1;
    for (let k = 0; k < 3; k++) expect(Math.abs(p.points[k] - p.points[3 * n + k])).toBeLessThan(1);
    // Without fill the same window is a partial arc.
    expect(bodyPath(c2, { kind: 'inertial', center: 0 }, 1, -Math.PI, Math.PI, 72).times.length).toBeLessThan(20);
  });

  it('keplerPosition propagates an eccentric orbit and rejects unbound ones', () => {
    const mu = 3.986e14;
    const r = [0, 0, 0];
    // Periapsis 7000 km, e = 0.5: back at periapsis after one period, at apoapsis after half.
    const rp = 7e6, e = 0.5, a = rp / (1 - e);
    const vp = Math.sqrt((mu * (1 + e)) / rp);
    const T = 2 * Math.PI * Math.sqrt((a * a * a) / mu);
    expect(keplerPosition(mu, [rp, 0, 0, 0, vp, 0], 0, T / 2, r)).toBe(true);
    expect(r[0] / (a * (1 + e))).toBeCloseTo(-1, 9);
    expect(keplerPosition(mu, [rp, 0, 0, 0, vp, 0], 0, -3 * T, r)).toBe(true);
    expect(r[0] / rp).toBeCloseTo(1, 9);
    expect(keplerPosition(mu, [rp, 0, 0, 0, 2 * vp, 0], 0, 100, r)).toBe(false);
  });

  it('trajectory samples transform with the frame at their own time', () => {
    // A craft riding 1000 m "above" body 1 radially: in the rotating frame it sits at x = 1e8 + 1000.
    const data: number[] = [];
    for (let i = 0; i <= 20; i++) {
      const t = i * 0.1;
      const r = 1e8 + 1000;
      data.push(t, OFFSET + r * Math.cos(t), r * Math.sin(t), 0, -r * Math.sin(t), r * Math.cos(t), 0);
    }
    const tr = trajectoryFrom(Float64Array.from(data));
    const fp = trajectoryPath(ctx, { kind: 'rotating', center: 0, secondary: 1 }, tr);
    for (let i = 0; i < fp.times.length; i++) {
      expect(fp.points[3 * i]).toBeCloseTo(1e8 + 1000, 1);
      expect(Math.abs(fp.points[3 * i + 1])).toBeLessThan(1e-2);
    }
  });

  it('anchored float32 segments keep meter precision far from the origin', () => {
    // A 300 km path at 50 AU, 1 m spacing.
    const N = 1001;
    const pts = new Float64Array(3 * N);
    for (let i = 0; i < N; i++) pts.set([7.5e12 + i * 300, 1e5, 3], 3 * i);
    const segs = anchorSegments(pts, 1000, 256);
    let v = 0;
    let worst = 0;
    for (let s = 0; s < segs.length; s++) {
      const seg = segs[s];
      const count = seg.verts.length / 3;
      for (let j = s === 0 ? 0 : 1; j < count; j++, v++) {
        const x = seg.anchor[0] + seg.verts[3 * j] * 1000;
        worst = Math.max(worst, Math.abs(x - pts[3 * v]));
      }
    }
    expect(v).toBe(N);
    expect(worst).toBeLessThan(0.01); // vs ~500 km if stored as float32 absolute
    // Consecutive segments share endpoints.
    expect(segs[1].anchor[0]).toBe(pts[3 * 255]);
  });
});

describe('trajectory interpolation', () => {
  it('cubic Hermite is exact for cubics and gives the derivative', () => {
    const f = (t: number) => 2 * t * t * t - t * t + 3 * t + 1;
    const df = (t: number) => 6 * t * t - 2 * t + 3;
    const data: number[] = [];
    for (const t of [0, 0.7, 2, 3.1]) data.push(t, f(t), 0, 0, df(t), 0, 0);
    const tr = trajectoryFrom(Float64Array.from(data));
    const out = new Float64Array(6);
    for (const t of [0, 0.3, 1.4, 2.9, 3.1]) {
      expect(stateAt(tr, t, out)).toBe(true);
      expect(out[0]).toBeCloseTo(f(t), 10);
      expect(out[3]).toBeCloseTo(df(t), 10);
    }
    expect(stateAt(tr, 3.2, out)).toBe(false);
  });
});

describe('body metadata from the real data', () => {
  it('derives parents and periods without assuming body order', () => {
    const meta = deriveMeta(BODIES);
    const id = (i: number) => (i < 0 ? null : BODIES[i].id);
    const by = (bid: string) => meta[BODIES.findIndex((b) => b.id === bid)];
    expect(id(by('sun').parent)).toBeNull();
    expect(id(by('moon').parent)).toBe('earth');
    expect(id(by('earth').parent)).toBe('sun');
    expect(id(by('jupiter').parent)).toBe('sun');
    // Moons of other planets, when present in the data, must belong to their planet, not to a sibling.
    const planetOf: Record<string, string> = { io: 'jupiter', europa: 'jupiter', ganymede: 'jupiter', callisto: 'jupiter', titan: 'saturn', rhea: 'saturn', triton: 'neptune', charon: 'pluto', ariel: 'uranus', oberon: 'uranus' };
    for (const [m, p] of Object.entries(planetOf)) if (BODIES.some((b) => b.id === m)) expect(id(by(m).parent)).toBe(p);
    expect(by('earth').period / 86400).toBeGreaterThan(360);
    expect(by('earth').period / 86400).toBeLessThan(370);
    expect(by('moon').period / 86400).toBeGreaterThan(26);
    expect(by('moon').period / 86400).toBeLessThan(29);
  });
});

describe('physics adapter', () => {
  it('never builds on evaluate, installs transferred chunks in any order, and evicts', () => {
    const main = new Ephemeris();
    const pos = new Float64Array(3 * main.count);
    expect(main.evaluate(1e6, pos, null)).toBe(false);
    // Any coefficients of the right length: only coverage is tested here (test/ephemeris-golden.test.ts checks values).
    main.install(0, new Float64Array(main.chunkLength));
    expect(main.evaluate(1e6, pos, null)).toBe(true);
    expect(main.evaluate(main.chunkSpan + 1, pos, null)).toBe(false);
    expect(main.coversRange(0, 10)).toBe(true);
    expect(main.evict([0])).toBe(1);
    expect(main.covers(1e6)).toBe(false);
  });

  it('refines an outer body seen from an inner one (Uranus from Earth) until every corner is under the limit', () => {
    // Sun fixed; "Earth" (1 AU, 1 yr) and "Uranus" (19 AU, 84 yr); periods in years as time units.
    const AU = 1.496e11;
    const outer: FrameContext = {
      count: 3,
      gm: [1, 1e-6, 1e-5],
      evaluate(t, pos, vel) {
        const e = 2 * Math.PI * t, u = (2 * Math.PI * t) / 84;
        pos.set([0, 0, 0, AU * Math.cos(e), AU * Math.sin(e), 0, 19 * AU * Math.cos(u), 19 * AU * Math.sin(u), 0]);
        vel.fill(0);
        return true;
      },
    };
    const frame = { kind: 'inertial', center: 1 } as const;
    const maxTurn = (pts: Float64Array) => {
      let worst = 0;
      for (let i = 1; i < pts.length / 3 - 1; i++) {
        const a = [0, 1, 2].map((k) => pts[3 * i + k] - pts[3 * i - 3 + k]);
        const b = [0, 1, 2].map((k) => pts[3 * i + 3 + k] - pts[3 * i + k]);
        const c = (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / (Math.hypot(...a) * Math.hypot(...b));
        worst = Math.max(worst, Math.acos(Math.min(1, Math.max(-1, c))));
      }
      return worst;
    };
    const even = bodyPath(outer, frame, 2, -42, 42, 360);
    // Even sampling: about 4 samples per yearly loop, corners of tens of degrees.
    expect(maxTurn(even.points)).toBeGreaterThan(0.5);
    const fine = refinePath(outer, frame, 2, even, 8000);
    expect(fine.times.length).toBeLessThanOrEqual(8000);
    expect(maxTurn(fine.points)).toBeLessThanOrEqual(PATH_MAX_TURN);
    // Times stay ordered and the original samples are kept.
    for (let i = 1; i < fine.times.length; i++) expect(fine.times[i]).toBeGreaterThan(fine.times[i - 1]);
    expect(fine.times[0]).toBe(-42);
    expect(fine.times[fine.times.length - 1]).toBe(42);
    console.log(`refined ${even.times.length} -> ${fine.times.length} samples, max turn ${maxTurn(even.points).toFixed(2)} -> ${maxTurn(fine.points).toFixed(3)} rad`);
  });

  it('leaves an already smooth path alone', () => {
    const p = bodyPath(ctx, { kind: 'inertial', center: 0 }, 1, 0, 2 * Math.PI, 360);
    expect(refinePath(ctx, { kind: 'inertial', center: 0 }, 1, p, 8000).times.length).toBe(361);
  });
});

describe('burn arcs (issue #198)', () => {
  const DAY = 86400;
  const T0 = 9.46e8; // absolute times: ~30 years past J2000
  /** A path along x at 30 km/s, bent by a y that grows with the sample index. */
  const path = (ts: number[]): FramePath => ({ times: Float64Array.from(ts), points: Float64Array.from(ts.flatMap((t, i) => [3e4 * (t - T0), 1e6 * i, 0])) });
  const xs = (p: Float64Array) => Array.from(p).filter((_, i) => i % 3 === 0).map((x) => x / 3e4);

  it('a sub-second burn between samples days apart covers only the burn', () => {
    const p = path([T0, T0 + 5 * DAY, T0 + 10 * DAY]);
    const arc = pathArc(p, T0 + 7 * DAY, T0 + 7 * DAY + 0.5)!;
    expect(arc.length).toBe(6);
    expect(Math.hypot(arc[3] - arc[0], arc[4] - arc[1])).toBeCloseTo(15e3, -1);
    expect(arc[0] / 3e4).toBeCloseTo(7 * DAY, 5);
    expect(arc[1]).toBeCloseTo(1e6 * 1.4, 3); // on the drawn line
  });

  it('a burn whose ends are samples leaves out the coast samples beside them', () => {
    const t = T0 + 5 * DAY;
    const p = path([T0, t, t + 0.25, t + 0.5, T0 + 10 * DAY]);
    expect(Array.from(pathArc(p, t, t + 0.5)!)).toEqual(Array.from(p.points.subarray(3, 12)));
    // A time a rounding away from the sample is that sample, not a second point on it.
    expect(pathArc(p, t - 2e-7, t + 0.5 + 2e-7)!.length).toBe(9);
  });

  it('a long burn keeps every sample inside it, with its ends between samples', () => {
    const p = path(Array.from({ length: 101 }, (_, i) => T0 + 10 * i));
    const arc = pathArc(p, T0 + 205, T0 + 795)!;
    const x = xs(arc);
    expect(x.length).toBe(61); // samples 210..790 and the two ends
    expect(x[0]).toBeCloseTo(205, 5);
    expect(x[60]).toBeCloseTo(795, 5);
    expect(Array.from(arc.subarray(3, 180))).toEqual(Array.from(p.points.subarray(3 * 21, 3 * 80)));
  });

  it('a burn at the start or the end of the path is clipped to it; one off it has no arc', () => {
    const p = path([T0, T0 + 10, T0 + 20, T0 + 30]);
    expect(xs(pathArc(p, T0, T0 + 12)!).map((v) => +v.toFixed(5))).toEqual([0, 10, 12]);
    expect(xs(pathArc(p, T0 - 5, T0 + 5)!).map((v) => +v.toFixed(5))).toEqual([0, 5]);
    expect(xs(pathArc(p, T0 + 18, T0 + 30)!).map((v) => +v.toFixed(5))).toEqual([18, 20, 30]);
    expect(xs(pathArc(p, T0 + 25, T0 + 99)!).map((v) => +v.toFixed(5))).toEqual([25, 30]);
    expect(pathArc(p, T0 + 30, T0 + 40)).toBeNull();
    expect(pathArc(p, T0 - 9, T0 - 1)).toBeNull();
    expect(pathArc(p, T0 + 5, T0 + 5)).toBeNull();
    expect(pathArc({ times: new Float64Array(0), points: new Float64Array(0) }, T0, T0 + 1)).toBeNull();
    // Nothing between two flights (here from 10 to 20 s).
    const two = (a: number, b: number) => pathArcs({ ...p, gaps: [1] }, T0 + a, T0 + b).map((x) => xs(x).map((v) => +v.toFixed(5)));
    expect(two(5, 25)).toEqual([[5, 10], [20, 25]]);
    expect(two(12, 18)).toEqual([]);
    expect(two(2, 14)).toEqual([[2, 10]]);
    expect(two(20, 25)).toEqual([[20, 25]]);
  });

  it('is long enough to draw by its length on screen', () => {
    const b = boundOf(Float64Array.from([0, 0, 0, 3e5, 4e5, 0])); // 500 km
    expect(Array.from(b.center)).toEqual([1.5e5, 2e5, 0]);
    expect(b.radius).toBeCloseTo(2.5e5, 6);
    expect(longEnough(b, [0, 0, 1e7], 1000, 4.5)).toBe(true); // about 50 px
    expect(longEnough(b, [0, 0, 1e11], 1000, 4.5)).toBe(false);
    expect(longEnough(b, [1.5e5, 2e5, 1e3], 1000, 4.5)).toBe(true); // inside it
  });
});
