import { describe, expect, it, vi } from 'vitest';
import type { FrameSpec, Orientation } from './frames';
import { trajectoryPath, type AnchoredSegment, type FrameContext, type FramePath } from './paths';
import { EVEN_TURNS, isEven, LineSegments, sameEnd, sameVertices, sharedSamples, smoothPath, smoothStale, smoothTrajectoryJob, SMOOTH_TURN, type SmoothPath } from './smooth-path';
import { SAMPLE_STRIDE, stateAt, trajectoryFrom, type Trajectory } from './trajectory';

/** A planet going round a far Sun at 30 km/s, and a craft in a low circular orbit about it (LEO's numbers). */
const AU = 1.5e11, YEAR = 3.15e7, W = (2 * Math.PI) / YEAR, R = 6.58e6, RATE = (2 * Math.PI) / 5300, REV = 5300;
const DAY_RATE = 7.29e-5;
const orient: Orientation = (_b, t, out) => {
  const c = Math.cos(DAY_RATE * t), s = Math.sin(DAY_RATE * t);
  out.set([c, -s, 0, s, c, 0, 0, 0, 1]);
  return DAY_RATE;
};
const planet = (t: number): number[] => [AU * Math.cos(W * t), AU * Math.sin(W * t), 0, -AU * W * Math.sin(W * t), AU * W * Math.cos(W * t), 0];
const ctx: FrameContext = {
  count: 2,
  gm: [1.3e20, 4e14],
  orient,
  evaluate(t, pos, vel) {
    const p = planet(t);
    pos.set([0, 0, 0, p[0], p[1], p[2]]);
    vel.set([0, 0, 0, p[3], p[4], p[5]]);
    return true;
  },
};
const orbit = (t: number, phase = 0): number[] => {
  const p = planet(t), a = RATE * t + phase, c = Math.cos(a), s = Math.sin(a), k = Math.SQRT1_2;
  return [t, p[0] + R * c, p[1] + R * s * k, p[2] + R * s * k, p[3] - R * RATE * s, p[4] + R * RATE * c * k, p[5] + R * RATE * c * k];
};
/** `perRev` samples a revolution, as a long flight sends them (30). */
const flight = (revs: number, perRev = 30): Trajectory => trajectoryFrom(Float64Array.from(Array.from({ length: revs * perRev + 1 }, (_, i) => orbit((i * REV) / perRev)).flat()));
const INERTIAL: FrameSpec = { kind: 'inertial', center: 1 };
const FRAMES: FrameSpec[] = [INERTIAL, { kind: 'surface', center: 1 }, { kind: 'rotating', center: 1, secondary: 0 }];

/** The largest turn between chords at the vertices with times in [a, b]. */
function turn(p: FramePath, a = -Infinity, b = Infinity): number {
  let most = 0;
  const q = p.points;
  for (let i = 1; i < p.times.length - 1; i++) {
    if (p.times[i] < a || p.times[i] > b) continue;
    const u = [0, 1, 2].map((k) => q[3 * i + k] - q[3 * i - 3 + k]), v = [0, 1, 2].map((k) => q[3 * i + 3 + k] - q[3 * i + k]);
    most = Math.max(most, Math.acos(Math.min(1, (u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) / (Math.hypot(...u) * Math.hypot(...v)))));
  }
  return most;
}
const all = { seeds: [0], budget: 1e6 };

describe('the drawn line between samples', () => {
  it('turns by no more than SMOOTH_TURN a chord, and lies on the orbit, in every kind of frame', () => {
    const tr = flight(4);
    for (const spec of FRAMES) {
      expect(turn(trajectoryPath(ctx, spec, tr))).toBeGreaterThan(0.18); // the samples alone: 12 degrees
      const p = smoothPath(ctx, spec, tr, all);
      expect(turn(p), spec.kind).toBeLessThan(1.2 * SMOOTH_TURN);
      for (let i = 0; i < p.times.length; i++) {
        expect(Math.abs(Math.hypot(p.points[3 * i], p.points[3 * i + 1], p.points[3 * i + 2]) - R)).toBeLessThan(60);
        if (i) expect(p.times[i]).toBeGreaterThan(p.times[i - 1]);
      }
      expect(p.near).toEqual([[-Infinity, Infinity]]);
    }
  });

  it('keeps every sample where it was, with the blocks at every 255th', () => {
    const tr = flight(20), p = smoothPath(ctx, INERTIAL, tr, { seeds: [3 * REV], budget: 900 });
    const at = new Map([...p.times].map((t, i) => [t, i]));
    for (let i = 0; i < p.base.times.length; i++) {
      const j = at.get(p.base.times[i])!;
      expect([...p.points.subarray(3 * j, 3 * j + 3)]).toEqual([...p.base.points.subarray(3 * i, 3 * i + 3)]);
      if (i % 255 === 0) expect(p.blocks[i / 255]).toBe(j);
    }
    expect(p.blocks.length).toBe(3);
  });

  it('adds no more points than allowed, around the cursor and now, however long the flight', () => {
    const tr = flight(2000), now = 300 * REV, cursor = 1500 * REV;
    const p = smoothPath(ctx, INERTIAL, tr, { seeds: [cursor, now], budget: 12_000 });
    expect(p.added).toBeLessThanOrEqual(12_000);
    expect(p.added).toBeGreaterThan(11_900);
    expect(p.times.length).toBe(tr.n + p.added);
    for (const t of [now, cursor]) {
      const [a, b] = p.near.find((x) => x[0] <= t && x[1] >= t)!;
      expect(b - a).toBeGreaterThan(6 * REV);
      expect(turn(p, a, b)).toBeLessThan(1.2 * SMOOTH_TURN);
      // The cursor may go some way before the line is made again.
      expect(smoothStale(p, [t + 3 * REV, t - 3 * REV], 12_000)).toBe(false);
      expect(smoothStale(p, [t + 100 * REV], 12_000)).toBe(true);
    }
    expect(turn(p, 900 * REV, 910 * REV)).toBeGreaterThan(0.18);
    // More are allowed (a drag is over): made again, unless all of the flight is smooth.
    expect(smoothStale(p, [now], 30_000)).toBe(true);
    expect(smoothStale(smoothPath(ctx, INERTIAL, flight(3), { seeds: [0], budget: 3000 }), [1e9], 30_000)).toBe(false);
  });

  it('has no corners far from the cursor either, when the points for all of it are allowed', () => {
    // 150 revolutions of 30 samples, of which the points around the cursor cover some 20: the coast past the next burn, of 9 days in a low orbit.
    const tr = flight(150);
    for (const spec of FRAMES) {
      const opts = { seeds: [0], budget: 8000 }, bare = smoothPath(ctx, spec, tr, opts), p = smoothPath(ctx, spec, tr, { ...opts, even: 30_000 });
      expect(turn(bare, 100 * REV, 110 * REV), spec.kind).toBeGreaterThan(0.18);
      expect(isEven(bare, 30_000)).toBe(false);
      expect(isEven(p, 30_000)).toBe(true);
      expect(turn(p), spec.kind).toBeLessThan(1.2 * EVEN_TURNS[0]);
      // As smooth around the cursor as ever.
      expect(p.added).toBe(bare.added);
      expect(p.near).toEqual(bare.near);
      expect(turn(p, 0, 10 * REV)).toBeLessThan(1.2 * SMOOTH_TURN);
      expect(p.times.length).toBeLessThanOrEqual(tr.n + p.added + 30_000);
      expect(p.times.every((t, i) => !i || t > p.times[i - 1])).toBe(true);
    }
    // Fewer: larger corners, the same everywhere. Not enough for the coarsest: none.
    const some = smoothPath(ctx, INERTIAL, tr, { seeds: [], budget: 0, even: 10_000 });
    expect(some.even!.turn).toBeGreaterThan(EVEN_TURNS[0]);
    expect(some.times.length).toBeLessThanOrEqual(tr.n + 10_000);
    expect(turn(some)).toBeLessThan(1.2 * some.even!.turn);
    const none = smoothPath(ctx, INERTIAL, tr, { seeds: [], budget: 0, even: 1000 });
    expect([none.times.length, isEven(none, 1000)]).toEqual([tr.n, true]);
  });

  it('works out the points for all of it once, and sends only what the cursor changes', () => {
    const tr = flight(150), opts = { budget: 3000, even: 30_000 };
    let evaluated = 0;
    const counted: FrameContext = { ...ctx, evaluate: (t, p, v) => { evaluated++; return ctx.evaluate(t, p, v); } };
    const a = smoothPath(ctx, INERTIAL, tr, { ...opts, seeds: [20 * REV] }), next = { ...opts, seeds: [60 * REV], before: a };
    const b = smoothTrajectoryJob(counted, INERTIAL, tr, next, a.base).step(Infinity)!;
    expect(evaluated).toBeLessThanOrEqual(3000);
    const anew = smoothPath(ctx, INERTIAL, tr, { ...opts, seeds: [60 * REV] });
    expect([b.points, b.times, b.blocks]).toEqual([anew.points, anew.times, anew.blocks]);
    const segs = new LineSegments();
    segs.begin(false);
    segs.of(a, 0, a.times.length - 1, 1000);
    const sent = segs.sent;
    segs.begin(true);
    const line = segs.of(b, 0, b.times.length - 1, 1000);
    expect(segs.sent - sent).toBeLessThan(0.4 * sent);
    // What is drawn is the line, whichever segments are the old ones.
    let i = 0;
    for (const x of line) for (let k = x === line[0] ? 0 : 3; k < x.verts.length; k += 3) {
      const at = x === line[0] ? k / 3 : ++i;
      if (x === line[0]) i = at;
      expect(Math.hypot(...[0, 1, 2].map((c) => x.anchor[c] + 1000 * x.verts[k + c] - b.points[3 * i + c]))).toBeLessThan(1);
    }
    expect(i).toBe(b.times.length - 1);
    // Another flight after the 100th revolution, in a drag: what is the same keeps its points, and nothing is worked out for them.
    const data = tr.data.slice();
    for (let j = 3000; j < tr.n; j++) data.set(orbit(tr.data[7 * j], 0.001 * (j - 3000)), 7 * j);
    const other = trajectoryFrom(data);
    evaluated = 0;
    const drag = smoothPath(counted, INERTIAL, other, { seeds: [60 * REV], budget: 3000, work: 1000, before: b });
    expect(evaluated).toBeLessThanOrEqual(1501 + 600);
    expect(turn(drag, 0, 99 * REV)).toBeLessThan(1.2 * EVEN_TURNS[0]);
    expect(turn(drag, 110 * REV)).toBeGreaterThan(0.18);
    // Once it is over the rest gets them too, as from nothing.
    const after = { seeds: [60 * REV], budget: 3000, even: 30_000 };
    expect(smoothTrajectoryJob(ctx, INERTIAL, other, { ...after, before: drag }, drag.base).step(Infinity)!.points).toEqual(smoothPath(ctx, INERTIAL, other, after).points);
  });

  it('does not curve across a gap in the ephemeris or the join of two flights', () => {
    const tr = flight(3);
    const gappy: FrameContext = { ...ctx, evaluate: (t, p, v) => !(t > REV && t < 1.5 * REV) && ctx.evaluate(t, p, v) };
    const inside = (p: FramePath, a: number, b: number) => [...p.times].filter((t) => t > a + 1 && t < b - 1).length;
    const p = smoothPath(gappy, INERTIAL, tr, all);
    expect(p.added).toBeGreaterThan(300);
    expect(inside(p, REV, 1.5 * REV)).toBe(0);
    // Another flight from sample 45 on, half a revolution ahead.
    const other = tr.data.slice();
    for (let i = 45; i < tr.n; i++) other.set(orbit(tr.data[7 * i], Math.PI), 7 * i);
    const [a, b] = [tr.data[7 * 44], tr.data[7 * 45]];
    expect(inside(smoothPath(ctx, INERTIAL, trajectoryFrom(other), all), a, b)).toBe(0);
    // One that is told of, however near the two are.
    expect(inside(smoothPath(ctx, INERTIAL, tr, all), a, b)).toBeGreaterThan(5);
    const told = smoothPath(ctx, INERTIAL, trajectoryFrom(tr.data, undefined, [a]), all);
    expect(inside(told, a, b)).toBe(0);
    expect(inside(told, b, tr.data[7 * 46])).toBeGreaterThan(5);
  });

  it('is not drawn between two flights, however many it is put together from, and bends nowhere on their account (#394)', () => {
    // Three flights: the second a third of a revolution ahead, the third two.
    const x = flight(12).data.slice(), n = x.length / 7;
    for (let i = 100; i < n; i++) x.set(orbit(x[7 * i], ((i < 200 ? 1 : 2) * 2 * Math.PI) / 3), 7 * i);
    const seams = [x[7 * 99], x[7 * 200] - 1], tr = trajectoryFrom(x, undefined, seams);
    for (const budget of [0, 1e6]) {
      const p = smoothPath(ctx, INERTIAL, tr, { ...all, budget }), z = p.times.length - 1;
      expect(p.gaps!.map((g) => [p.times[g], p.times[g + 1]])).toEqual([[x[7 * 99], x[7 * 100]], [x[7 * 199], x[7 * 200]]]);
      const segs = new LineSegments();
      segs.begin(false);
      const line = segs.of(p, 0, z, 1000), breaks = line.filter((s) => s.apart).length;
      const long = Math.max(...line.flatMap((s) => Array.from({ length: s.verts.length / 3 - 1 }, (_, i) => Math.hypot(...[0, 1, 2].map((k) => s.verts[3 * i + 3 + k] - s.verts[3 * i + k])))));
      expect(breaks).toBe(2);
      // A 30th of a revolution is 1400 km; from one flight to another it is ten times that.
      expect(long).toBeLessThan(1500);
      // Every vertex is there, counted as the scene does.
      expect(line.reduce((c, s) => c + s.verts.length / 3 - (s.apart ? 0 : 1), 1)).toBe(z + 1);
      // A second time each segment is the same object, the ones past a gap too.
      segs.begin(true);
      if (!budget) expect(segs.of(p, 0, z, 1000).every((s, i) => s === line[i])).toBe(true);
      // One end of the line drawn in a gap: nothing of it.
      expect(segs.of(p, p.gaps![0], p.gaps![0] + 1, 1000)).toEqual([]);
    }
    // No place is read between two flights, and each is read as it is up to its own last sample.
    const out = new Float64Array(6);
    expect(stateAt(tr, (x[7 * 99] + x[7 * 100]) / 2, out)).toBe(false);
    expect(stateAt(tr, x[7 * 99], out) && out[0]).toBe(x[7 * 99 + 1]);
    expect(stateAt(tr, x[7 * 100], out) && out[0]).toBe(x[7 * 100 + 1]);
    expect(stateAt(tr, (x[7 * 98] + x[7 * 99]) / 2, out)).toBe(true);
  });

  it('takes short flights and straight ones', () => {
    const none = smoothPath(ctx, INERTIAL, trajectoryFrom(new Float64Array(0)), all);
    expect([none.times.length, none.added]).toEqual([0, 0]);
    expect(smoothPath(ctx, INERTIAL, trajectoryFrom(Float64Array.from(orbit(0))), all).times.length).toBe(1);
    const two = smoothPath(ctx, INERTIAL, trajectoryFrom(Float64Array.from([...orbit(0), ...orbit(REV / 30)])), all);
    expect(two.added).toBeGreaterThan(5);
    expect(turn(two)).toBeLessThan(1.2 * SMOOTH_TURN);
    const straight = Array.from({ length: 50 }, (_, i) => [i * 100, i * 1e5, 0, 0, 1e3, 0, 0]).flat();
    expect(smoothPath(ctx, { kind: 'barycentric' }, trajectoryFrom(Float64Array.from(straight)), all).added).toBe(0);
  });

  it('winds with the ground between samples far apart', () => {
    // Days between samples, far out: straight lines between them would cut through the daily circles.
    const far = Array.from({ length: 6 }, (_, i) => { const t = i * 3 * 86400, p = planet(t); return [t, p[0] + 1e9 + 100 * t, p[1], p[2], p[3] + 100, p[4], p[5]]; }).flat();
    const p = smoothPath(ctx, { kind: 'surface', center: 1 }, trajectoryFrom(Float64Array.from(far)), all);
    expect(turn(p)).toBeLessThan(1.5 * SMOOTH_TURN);
    expect(p.times.length).toBeGreaterThan(4000);
  });

  it('is the same in slices as in one go, and made from the line that is there', () => {
    const tr = flight(100), opts = { seeds: [40 * REV], budget: 5000 };
    const whole = smoothPath(ctx, INERTIAL, tr, opts);
    const job = smoothTrajectoryJob(ctx, INERTIAL, tr, opts);
    let p: SmoothPath | null = null, slices = 1;
    while (!(p = job.step(-1))) slices++;
    expect(slices).toBeGreaterThan(10);
    expect(p).toEqual(whole);
    expect(smoothTrajectoryJob(ctx, INERTIAL, tr, opts, whole.base).step(Infinity)).toEqual(whole);
  });

  it('while a burn is dragged, works out only what comes after it', () => {
    // 400 revolutions, then 10 after a burn that turns the orbit further in each flight.
    const same = flight(400).data, n = same.length / 7;
    const after = (k: number) => trajectoryFrom(Float64Array.from([...same, ...Array.from({ length: 300 }, (_, i) => orbit(400 * REV + ((i + 1) * REV) / 30, 0.001 * k)).flat()]));
    let evaluated = 0;
    const counted: FrameContext = { ...ctx, evaluate: (t, p, v) => { evaluated++; return ctx.evaluate(t, p, v); } };
    const opts = { seeds: [0, 400 * REV], budget: 10_000 };
    const run = (k: number, before: SmoothPath | null, work?: number) => {
      evaluated = 0;
      const p = smoothPath(counted, INERTIAL, after(k), { ...opts, before, work });
      return { p, evaluated };
    };
    const whole = run(0, null);
    expect(whole.evaluated).toBeGreaterThan(n + 9000);
    // The same line as made from nothing, from the 300 new samples and the points around them.
    const next = run(1, whole.p);
    const anew = run(1, null).p;
    expect(next.p.points).toEqual(anew.points);
    expect(next.p.times).toEqual(anew.times);
    expect(next.p.near).toEqual(anew.near);
    expect(next.evaluated).toBeLessThan(0.4 * n);
    // Limited, as in a drag: smooth all the same before the burn and right after it; the rest once the limit is gone.
    let p = whole.p;
    for (let k = 1; k <= 5; k++) {
      const x = run(k, p, 1000);
      p = x.p;
      expect(x.evaluated).toBeLessThanOrEqual(1000);
      expect(turn(p, 398 * REV, 400.9 * REV)).toBeLessThan(1.2 * SMOOTH_TURN);
      expect(p.short).toBe(true);
      expect(smoothStale(p, opts.seeds, 10_000, true)).toBe(false);
      expect(smoothStale(p, opts.seeds, 10_000)).toBe(true);
      expect(p.near.some(([, b]) => b >= 409 * REV)).toBe(false);
    }
    // Once no more may be worked out, the stretches it won't add to are not looked at either (their chords are measured to tell).
    const measured = vi.spyOn(Math, 'hypot');
    run(6, p, 1000);
    const chords = measured.mock.calls.length;
    measured.mockRestore();
    expect(chords).toBeLessThan(0.7 * n);
    // (Nothing is kept across a gap in the ephemeris.)
    const gappy: FrameContext = { ...ctx, evaluate: (t, q, v) => !(t > REV && t < 2 * REV) && ctx.evaluate(t, q, v) };
    expect(smoothPath(gappy, INERTIAL, after(1), { ...opts, before: smoothPath(gappy, INERTIAL, after(0), opts) })).toEqual(smoothPath(gappy, INERTIAL, after(1), opts));
  });

  it('gives the stretches that did not change as the same segments again', () => {
    const tr = flight(400), budget = 3000, segs = new LineSegments();
    const a = smoothPath(ctx, INERTIAL, tr, { seeds: [0], budget }), b = smoothPath(ctx, INERTIAL, tr, { seeds: [20 * REV], budget });
    segs.begin(false);
    const one = segs.of(a, 0, a.times.length - 1, 1000);
    segs.begin(true);
    const two = segs.of(b, 0, b.times.length - 1, 1000);
    const had = new Set(one), fresh = two.filter((x) => !had.has(x));
    expect(two.length).toBeGreaterThan(45);
    expect(fresh.length).toBeLessThan(25);
    // The whole line, unbroken: each segment starts at the vertex the one before it ends at.
    for (const x of [one, two]) {
      const n = x === one ? a.times.length : b.times.length;
      expect(x.reduce((c, y) => c + y.verts.length / 3 - 1, 1)).toBe(n);
      for (let i = 1; i < x.length; i++) for (let k = 0; k < 3; k++) expect(Math.abs(x[i - 1].anchor[k] + 1000 * x[i - 1].verts[x[i - 1].verts.length - 3 + k] - x[i].anchor[k])).toBeLessThan(1);
    }
    segs.begin(false);
    expect(segs.of(b, 0, b.times.length - 1, 1000).some((x) => had.has(x))).toBe(false);
  });
});

describe('a preview that has flown a part of a long way', () => {
  // The flight before, and the same with `n` samples from the 200th on flown anew, in place of 100: the rest is still of the one before.
  const was = flight(30), S = SAMPLE_STRIDE;
  const partly = (n: number): Trajectory => trajectoryFrom(Float64Array.from([
    ...was.data.subarray(0, 200 * S), ...Array.from({ length: n }, (_, i) => orbit(was.data[200 * S] + (i * 100 * REV) / (30 * n), 0.01)).flat(), ...was.data.subarray(300 * S)]));

  it('has the samples at both ends in common with the one before', () => {
    expect(sharedSamples(was, partly(100))).toEqual({ head: 200, tail: was.n - 300 });
    expect(sharedSamples(was, partly(40))).toEqual({ head: 200, tail: was.n - 300 });
    expect(sharedSamples(was, trajectoryFrom(was.data.slice()))).toEqual({ head: was.n, tail: 0 });
    // Never the same sample twice.
    const twice = trajectoryFrom(Float64Array.from([...was.data.subarray(0, 300 * S), ...was.data.subarray(200 * S)])), is = sharedSamples(was, twice);
    expect(is.head + is.tail).toBeLessThanOrEqual(was.n);
  });

  it('is the line worked out whole, for the price of what is new', () => {
    for (const spec of FRAMES) for (const n of [100, 40, 130]) {
      const tr = partly(n), opts = { seeds: [was.data[200 * S]], budget: 0 };
      let asked = 0;
      const count = (c: FrameContext): FrameContext => ({ ...c, evaluate: (...a) => { asked++; return c.evaluate(...a); } });
      const old = smoothPath(ctx, spec, was, opts);
      const got = smoothPath(count(ctx), spec, tr, { ...opts, before: old }), cost = asked, whole = smoothPath(ctx, spec, tr, opts);
      expect(got.times).toEqual(whole.times);
      expect(got.points).toEqual(whole.points);
      expect(cost, `${spec.kind} ${n}`).toBeLessThanOrEqual(n + 10);
      // The vertices said to be the same are.
      const same = sameVertices(old, got, 200);
      expect(same).toBeGreaterThan(190);
      expect(got.points.subarray(0, 3 * same)).toEqual(old.points.subarray(0, 3 * same));
    }
  });

  /** The line as the segments have it: vertex by vertex, each of them once, and where it is not drawn. */
  const drawnBy = (line: readonly AnchoredSegment[]) => {
    const at: number[][] = [], breaks: number[] = [];
    for (const x of line) {
      if (x.apart) breaks.push(at.length - 1);
      for (let k = at.length && !x.apart ? 3 : 0; k < x.verts.length; k += 3) at.push([0, 1, 2].map((c) => x.anchor[c] + 1000 * x.verts[k + c]));
    }
    return { at, breaks };
  };
  const shows = (line: readonly AnchoredSegment[], p: SmoothPath) => {
    const { at, breaks } = drawnBy(line);
    expect(at.length).toBe(p.times.length);
    expect(breaks).toEqual(p.gaps);
    let off = 0;
    at.forEach((x, i) => { off = Math.max(off, Math.hypot(...x.map((v, k) => v - p.points[3 * i + k]))); });
    expect(off).toBeLessThan(1);
  };

  it('sends only what is new, be it more or fewer samples than there were, however many edits the line is of', () => {
    const long = flight(400), N = long.n, FROM = 1000;
    // `n` samples from the burn on, flown anew up to sample `to` of the flight at `was`; the seams as main.ts has them.
    const edit = (was: Trajectory, n: number, to: number, phase: number): Trajectory => {
      const d = was.data, a = d[FROM * S], z = d[(to - 1) * S];
      const fresh = Array.from({ length: n }, (_, i) => orbit(a + ((i + 0.5) * (z - a)) / n, phase)).flat();
      return trajectoryFrom(Float64Array.from([...d.subarray(0, FROM * S), ...fresh, ...d.subarray(to * S)]), undefined, [z, ...(was.seams ?? []).filter((t) => t > z)]);
    };
    for (const spec of FRAMES) {
      const segs = new LineSegments(), opts = { seeds: [long.data[FROM * S]], budget: 3000 };
      let tr = long, p = smoothPath(ctx, spec, tr, { ...opts, even: 30_000 });
      const draw = (q: SmoothPath, same: number, end: number) => {
        const sent = segs.sent;
        segs.begin(false, same - 1, end);
        const line = segs.of(q, 0, q.times.length - 1, 1000);
        return { line, sent: segs.sent - sent };
      };
      let had = draw(p, 0, 0).line;
      shows(had, p);
      const pieces = had.length;
      // Flown further, less far, further again than ever; with more and with fewer samples than there were.
      [[700, 1700], [900, 1500], [300, 1500], [1600, 4000], [500, 1500], [1000, 2000]].forEach(([n, to], k) => {
        const next = edit(tr, n, to, 0.01 * (k + 1)), q = smoothPath(ctx, spec, next, { ...opts, work: 1000, before: p });
        const same = sameVertices(p, q, sharedSamples(tr, next).head), end = sameEnd(p, q, same);
        expect(q.points.subarray(3 * (q.times.length - end))).toEqual(p.points.subarray(3 * (p.times.length - end)));
        // (The first line of a drag has none of the points that all of the line before had: it is sent whole from the burn on.)
        if (k) expect(end).toBeGreaterThanOrEqual(next.n - FROM - n);
        const { line, sent } = draw(q, same, end), old = new Set(had);
        shows(line, q);
        // (The ends of the new stretch are within a block, and the one with the burn has the points added around it.)
        expect(sent, `${spec.kind} ${k}`).toBeLessThan(q.times.length - same - end + 3 * 256 + opts.budget);
        expect(line.filter((x) => old.has(x)).length).toBeGreaterThan(k ? 20 : 3);
        [tr, p, had] = [next, q, line];
      });
      // The pieces don't get shorter and shorter.
      expect(had.length).toBeLessThan(pieces + 20);
      // The whole flight in the end: no seam, and nothing left of the edits.
      const done = flight(400).data.slice();
      for (let i = FROM; i < N; i++) done.set(orbit(done[i * S], 0.5), i * S);
      const last = trajectoryFrom(done), q = smoothPath(ctx, spec, last, { ...opts, even: 30_000, before: p });
      const same = sameVertices(p, q, sharedSamples(tr, last).head), end = sameEnd(p, q, same);
      expect(end).toBe(0);
      shows(draw(q, same, end).line, q);
    }
  });

  it('has no vertex in common twice, nor any past one that differs', () => {
    const line = (...x: number[]): FramePath => ({ times: Float64Array.from(x.map((_, i) => i)), points: Float64Array.from(x.flatMap((v) => [v, 0, 0])) });
    const from = (p: FramePath, by: number): FramePath => ({ ...p, times: p.times.map((t) => t + by) });
    expect(sameEnd(line(1, 2, 3, 4), line(1, 2, 3, 4), 4)).toBe(0);
    expect(sameEnd(line(1, 2, 3, 4), line(1, 2, 3, 4), 1)).toBe(3);
    expect(sameEnd(line(1, 2, 3, 4), line(1, 9, 3, 4), 1)).toBe(2);
    expect(sameEnd(line(1, 2, 3, 4), line(1, 2, 3, 5), 1)).toBe(0);
    // More or fewer before it.
    expect(sameEnd(line(1, 2, 3, 4), from(line(3, 4), 2), 0)).toBe(2);
    expect(sameEnd(from(line(3, 4), 2), line(1, 2, 3, 4), 1)).toBe(1);
    // The same places at other times.
    expect(sameEnd(line(1, 2, 3, 4), from(line(1, 2, 3, 4), 1), 0)).toBe(0);
  });
});
