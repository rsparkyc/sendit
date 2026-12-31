import { describe, expect, it } from 'vitest';
import { deriveMeta } from './body-meta';
import { bodyGlow, cycleSeconds, GLOW_EDGE, GLOW_HEAD, GLOW_ORBIT, GLOW_PAUSE, GLOW_QUICK, GLOW_REPEAT, GLOW_SPAN, GLOW_TAIL, glowAt, glowParts, glowSpan, glowUniform, keepParts, litSeconds, mayShine, OrbitGlow, orbitSeconds, partsUntil, pathCloses, sweepSeconds, trajectoryGlow, type GlowPart, type LineGlow } from './orbit-glow';
import { anchorSegments, keplerPosition, type FramePath } from './paths';
import { BODIES } from './physics';

const MIN = 60, HOUR = 3600, DAY = 86400;

/** n + 1 points of `at` over [t0, t1]. */
function sample(at: (t: number) => [number, number, number], t0: number, t1: number, n: number): FramePath {
  const points = new Float64Array(3 * (n + 1)), times = new Float64Array(n + 1);
  for (let i = 0; i <= n; i++) {
    times[i] = t0 + ((t1 - t0) * i) / n;
    points.set(at(times[i]), 3 * i);
  }
  return { points, times };
}
/** A circle of period P whose frame turns by `turn` radians per second. */
const circle = (P: number, turn = 0) => (t: number): [number, number, number] => [Math.cos((2 * Math.PI * t) / P - turn * t), Math.sin((2 * Math.PI * t) / P - turn * t), 0];

describe('sweep time', () => {
  it('compresses the orbital period', () => {
    expect(sweepSeconds(90 * MIN)).toBeCloseTo(1.5, 12);
    expect(sweepSeconds(27.32 * DAY)).toBeCloseTo(3.73, 1);
    expect(sweepSeconds(365.25 * DAY)).toBeCloseTo(5.51, 1);
    expect(sweepSeconds(11.86 * 365.25 * DAY)).toBeCloseTo(7.99, 1);
    expect(sweepSeconds(164.8 * 365.25 * DAY)).toBeCloseTo(11.85, 1);
  });

  it('is longer for every longer orbit, and the planets come in order', () => {
    const meta = deriveMeta(BODIES);
    const sweeps = ['mercury', 'venus', 'earth', 'mars', 'jupiter', 'saturn', 'uranus', 'neptune'].map((id) => sweepSeconds(meta[BODIES.findIndex((b) => b.id === id)].period));
    for (let i = 1; i < sweeps.length; i++) expect(sweeps[i]).toBeGreaterThan(sweeps[i - 1]);
  });

  it('is 0.3 s per low orbit for the trajectory, and compressed alike', () => {
    expect(orbitSeconds(90 * MIN)).toBeCloseTo(0.3, 12);
    for (const P of [2 * HOUR, DAY, 27 * DAY]) expect(orbitSeconds(P) / sweepSeconds(P)).toBeCloseTo(0.2, 12);
  });
});

/** Brightness of vertex i, `elapsed` s into a pass that starts at arrival `start`. */
const lit = (g: LineGlow, i: number, elapsed: number, start = 0) => glowAt(g.data[3 * i], g.data[3 * i + 1], g.data[3 * i + 2], { elapsed, start, repeat: g.repeat, wrap: g.wrap });

describe('brightness', () => {
  const P = 27 * DAY, N = 1000;
  const g = bodyGlow(sample(circle(P), 0, P, N), P)!, s = g.pace;
  const at = (u: number, e: number) => lit(g, Math.round(u * N), e);

  it('is dark everywhere as a sweep begins, as it ends and through the 3 s pause', () => {
    expect(cycleSeconds(g) - litSeconds(g)).toBeCloseTo(GLOW_PAUSE, 12);
    expect(GLOW_PAUSE).toBe(3);
    for (let u = 0; u <= 1; u += 0.01) for (const e of [0, litSeconds(g), litSeconds(g) + 1, cycleSeconds(g)]) expect(at(u, e)).toBeCloseTo(0, 6);
  });

  it('moves forward with a crisp front and a slow fade behind', () => {
    let before = 0;
    for (const h of [0.35, 0.5, 0.8]) {
      const e = (h + GLOW_HEAD) * s;
      let best = 0, where = 0, front = 0, tail = 0;
      for (let i = 0; i <= N; i++) {
        const b = lit(g, i, e);
        if (b > best) { best = b; where = i / N; }
        if (b > 0.1) { if (i / N > h) front++; else tail++; }
      }
      expect(where).toBeCloseTo(h, 2);
      expect(best).toBeGreaterThan(0.98);
      expect(where).toBeGreaterThan(before);
      before = where;
      expect(tail / front, 'much longer behind than ahead').toBeGreaterThan(4);
      expect(at(h - GLOW_TAIL / 2, e)).toBeCloseTo(0.25, 1);
      expect(at(h + 0.05, e)).toBe(0);
      expect(at(h - GLOW_TAIL - 0.01, e)).toBe(0);
    }
  });

  it('never pops: no jump in time at any point of the line', () => {
    for (const u of [0, 0.01, 0.03, 0.5, 0.97, 0.99, 1]) {
      let prev = 0;
      for (let e = 0; e <= cycleSeconds(g); e += 0.002) { const b = at(u, e); expect(Math.abs(b - prev)).toBeLessThan(0.08); prev = b; }
    }
  });
});

describe('body paths', () => {
  const P = 27 * DAY;
  it('tells closed from open by whether the ends meet', () => {
    expect(pathCloses(sample(circle(P), 0, 1.02 * P, 360), P)).toBe(true);
    // Half a turn, and the same orbit seen in a frame that turns once a year.
    expect(pathCloses(sample(circle(P), 0, 0.5 * P, 360), 0.5 * P)).toBe(false);
    expect(pathCloses(sample(circle(P, (2 * Math.PI) / (365 * DAY)), 0, 1.02 * P, 360), P)).toBe(false);
  });

  it('starts a closed orbit at the body and wraps past the window end', () => {
    const g = bodyGlow(sample(circle(P), 100 * P, 101.02 * P, 360), P)!;
    expect(g.wrap).toBe(true);
    expect(g.from).toBe('cursor');
    expect(g.repeat).toBe(sweepSeconds(P));
    expect(g.data[3 * 360] / g.repeat).toBeCloseTo(1.02, 5);
    // The place past the window's end shines as the same one a lap earlier.
    expect(lit(g, 360, 0.3)).toBeCloseTo(glowAt(0.02 * g.pace, g.pace, g.data[2], { elapsed: 0.3, start: 0, repeat: g.repeat, wrap: true }), 3);
    const u = glowUniform();
    const run = new OrbitGlow([u]);
    run.set(0, g);
    run.update(50, 100.51 * P);
    expect(u.value.y / g.repeat).toBeCloseTo(0.51, 9); // the body's own place
    expect(u.value.w).toBe(1);
  });

  it('sweeps an open path once from end to end, never across the gap', () => {
    const g = bodyGlow(sample(circle(P), 0, DAY, 100), P)!;
    expect(g.wrap).toBe(false);
    expect(g.from).toBe('start');
    expect(g.data[0]).toBe(0);
    expect(g.data[300] / g.repeat).toBeCloseTo(1, 6);
    // Dark at both ends, and when the window has moved on nothing comes back at the other one.
    for (let e = 0; e < 5; e += 0.1) { expect(lit(g, 0, e)).toBe(0); expect(lit(g, 100, e)).toBeCloseTo(0, 6); expect(lit(g, 0, e, 0.1)).toBe(0); }
  });

  it('keeps the pace of the true period in every frame', () => {
    for (const turn of [0, 1e-7, 7.292e-5]) expect(bodyGlow(sample(circle(P, turn), 0, DAY, 100), P)!.pace).toBe(sweepSeconds(P));
  });

  it('runs one head along an open path of many loops, not one per loop', () => {
    const loops = (n: number) => bodyGlow(sample((t) => { const c = circle(P)(t); return [c[0], c[1], (n * t) / P]; }, 0, n * P, 1000), P)!;
    const g = loops(5);
    expect(g.wrap).toBe(false);
    expect(g.from).toBe('start');
    expect(g.repeat).toBeCloseTo(5 * sweepSeconds(P), 6);
    const e = 2.5 * g.pace;
    for (const i of [90, 290, 690, 890]) expect(lit(g, i, e)).toBe(0); // the other loops at the same place, and beyond
    expect(lit(g, 490, e)).toBeGreaterThan(0.8);
    // Longer: another head at the distance a pass may last.
    expect(loops(10).wrap).toBe(true);
    expect(loops(10).repeat).toBe(GLOW_REPEAT * GLOW_ORBIT);
  });
});

describe('trajectory parts', () => {
  /** Orbit samples from pieces [duration, period (NaN unbound), body], every `step` s. */
  const orbit = (pieces: [number, number, number][], step: number) => {
    const t: number[] = [], period: number[] = [], body: number[] = [];
    let at = 0;
    for (const [d, p, b] of pieces) { for (let x = 0; x < d; x += step) { t.push(at + x); period.push(p); body.push(b); } at += d; }
    t.push(at); period.push(pieces[pieces.length - 1][1]); body.push(pieces[pieces.length - 1][2]);
    return { t, period, body };
  };
  const LEO = 90 * MIN;
  /** Pace and tail of many low orbits, and of an arc of this duration. */
  const LOW = { pace: orbitSeconds(LEO), tail: GLOW_SPAN * orbitSeconds(LEO) };
  const arc = (d: number) => ({ pace: sweepSeconds(d), tail: GLOW_SPAN * GLOW_ORBIT });

  const flight = (pieces: [number, number, number][], step = MIN) => {
    const s = orbit(pieces, step), parts = glowParts(s, Infinity);
    return { s, parts, g: trajectoryGlow(s.t, parts)! };
  };

  it('runs one head through a stretch of revolutions, its tail over the 10 behind it', () => {
    const { s, parts, g } = flight([[60 * LEO, LEO, 0]]);
    expect(parts).toEqual([{ t0: 0, t1: 60 * LEO, period: LEO, ...LOW }]);
    expect(GLOW_SPAN).toBe(10);
    expect(g.wrap).toBe(false);
    expect(g.repeat).toBeCloseTo(60 * GLOW_ORBIT, 9);
    for (const orbitNow of [14.5, 30.2, 52]) {
      const e = (orbitNow + GLOW_HEAD) * GLOW_ORBIT;
      const b = (rev: number) => lit(g, Math.round(rev * 90), e);
      expect(b(orbitNow + 0.05)).toBe(0);
      expect(b(orbitNow)).toBeGreaterThan(0.95);
      for (let k = 1; k < 10; k++) expect(b(orbitNow - k)).toBeCloseTo((1 - k / 10) ** 2, 1);
      expect(b(orbitNow - 10.1)).toBe(0);
      const revs = new Set(s.t.flatMap((t, i) => (lit(g, i, e) > 0 ? [Math.floor(t / LEO)] : [])));
      expect(revs.size).toBeGreaterThanOrEqual(10);
      expect(revs.size).toBeLessThanOrEqual(11);
    }
    // Then its tail fades, and it is dark for the pause.
    expect(cycleSeconds(g)).toBeCloseTo((60 + GLOW_HEAD + 10) * GLOW_ORBIT + GLOW_PAUSE, 6);
    s.t.forEach((_, i) => expect(lit(g, i, litSeconds(g))).toBeCloseTo(0, 6));
  });

  it('bounds a pass on flights of hundreds and thousands of revolutions: a head every 100, precise to the end', () => {
    for (const n of [250, 6000]) {
      const g = trajectoryGlow(Array.from({ length: 64 * n + 1 }, (_, i) => (i * LEO) / 64), [{ t0: 0, t1: n * LEO, period: LEO, ...LOW }])!;
      expect(g.repeat).toBe(30);
      expect(g.wrap).toBe(true);
      const e = (40.5 + GLOW_HEAD) * GLOW_ORBIT;
      for (let r = 40; r < n; r += 100) {
        expect(lit(g, 64 * r + 32, e)).toBeGreaterThan(0.95);
        expect(lit(g, 64 * (r - 5) + 32, e)).toBeCloseTo(0.25, 1);
        expect(lit(g, 64 * r + 36, e)).toBeLessThan(0.01);
        expect(lit(g, 64 * (r - 12), e)).toBe(0);
      }
    }
  });

  it('knows which pieces of the line can be lit, and that they are few', () => {
    for (const [n, start] of [[60, 0], [250, 0]]) {
      const g = trajectoryGlow(Array.from({ length: 64 * n + 1 }, (_, i) => (i * LEO) / 64), [{ t0: 0, t1: n * LEO, period: LEO, ...LOW }])!;
      for (const e of [0, 0.01, 1.3, 9, 17.99, 18.5, 29.9, 31, 32.9, 34]) {
        let shining = 0;
        for (let i = 0; i + 255 < g.data.length / 3; i += 255) {
          const may = mayShine(glowSpan(g.data.subarray(3 * i, 3 * i + 768)), { x: e, y: start, z: g.repeat, w: g.wrap ? 1 : 0 });
          if (may) shining++;
          else for (let k = i; k <= i + 255; k++) expect(lit(g, k, e, start)).toBe(0);
        }
        expect(shining).toBeLessThanOrEqual(5 * Math.ceil(n / 100));
      }
    }
  });

  it('is not dark for long on a short flight', () => {
    const { g } = flight([[2 * LEO, LEO, 0]]);
    expect(cycleSeconds(g)).toBeLessThan(8);
  });

  it('does not flash by where there are few orbits: they take a sweep together', () => {
    for (const [laps, total] of [[1, 1], [1.6, 1], [4, 1], [5, 1], [10, 2]]) {
      const { g } = flight([[laps * 4 * DAY, 4 * DAY, 0]], HOUR);
      expect(g.repeat / sweepSeconds(4 * DAY)).toBeCloseTo(total, 6);
    }
  });

  it('sweeps an unbound arc once, at the pace of an orbit of its duration', () => {
    const { s, parts, g } = flight([[10 * DAY, NaN, 0]], HOUR);
    expect(parts).toEqual([{ t0: 0, t1: 10 * DAY, period: 10 * DAY, ...arc(10 * DAY) }]);
    expect(g.pace).toBe(sweepSeconds(10 * DAY));
    expect(g.repeat).toBeCloseTo(sweepSeconds(10 * DAY), 9);
    expect(g.data[3 * (s.t.length - 1)]).toBeCloseTo(g.repeat, 5);
  });

  it('crosses from one part into the next with no step in arrival or fade', () => {
    const { s, parts, g } = flight([[30 * LEO, LEO, 0], [3 * DAY, NaN, 0], [30 * 12 * HOUR, 12 * HOUR, 1]]);
    expect(parts.map((p) => p.period)).toEqual([LEO, 3 * DAY, 12 * HOUR]);
    for (let i = 1; i < s.t.length; i++) {
      expect(g.data[3 * i]).toBeGreaterThanOrEqual(g.data[3 * i - 3]);
      expect(Math.abs(g.data[3 * i + 2] - g.data[3 * i - 1])).toBeLessThan(0.02);
    }
    // Just after the head has gone over, both sides of the boundary are alike.
    for (const p of parts.slice(1)) {
      const i = s.t.indexOf(p.t0), e = g.data[3 * i];
      for (const later of [0.3, 1, 2]) expect(Math.abs(lit(g, i - 1, e + later) - lit(g, i + 1, e + later))).toBeLessThan(0.08); // (their fronts differ in length)
    }
    // The tail of the last orbits is 10 of them long.
    expect(g.data[g.data.length - 1]).toBeCloseTo(10 * orbitSeconds(12 * HOUR), 5);
  });

  it('gives a vertex numbers that nothing after it changes, so a drag can keep them', () => {
    const t = Array.from({ length: 4001 }, (_, i) => i * MIN), cut = 20 * LEO;
    const before: GlowPart[] = [{ t0: 0, t1: 40 * LEO, period: LEO, ...LOW }];
    const after: GlowPart[] = [{ ...before[0], t1: cut }, { t0: cut, t1: t[4000], period: 5 * HOUR, pace: 0.7, tail: 4 }];
    const n = t.findIndex((x) => x >= cut);
    const a = trajectoryGlow(t, before)!, fresh = trajectoryGlow(t, after)!;
    const kept = trajectoryGlow(t, after, a.data.subarray(0, 3 * n))!;
    expect(kept.data).toEqual(fresh.data);
    expect(kept.repeat).toBe(fresh.repeat);
    expect(fresh.data.subarray(0, 3 * n)).toEqual(a.data.subarray(0, 3 * n));
  });

  it('keeps the numbers of the vertices past a new stretch too, from one drag line to the next', () => {
    const t = Array.from({ length: 4001 }, (_, i) => i * MIN), end = t[4000];
    let parts: GlowPart[] = [{ t0: 0, t1: 20 * LEO, period: LEO, ...LOW }, { t0: 20 * LEO, t1: end, period: 5 * HOUR, pace: 0.7, tail: 4 }];
    let was = trajectoryGlow(t, parts)!;
    for (const [upTo, period] of [[2500, 7 * HOUR], [2200, 8 * HOUR], [3000, 6 * HOUR], [1950, 9 * HOUR]]) {
      const kept = keepParts(parts, t[upTo]);
      parts = [{ ...parts[0] }, { t0: 20 * LEO, t1: t[upTo], period, pace: 0.6, tail: 5 }, ...kept];
      const fresh = trajectoryGlow(t, parts)!;
      expect(fresh.data.subarray(3 * upTo)).toEqual(was.data.subarray(3 * upTo));
      expect(trajectoryGlow(t, parts, undefined, was.data.subarray(3 * upTo))).toEqual(fresh);
      // Flown on from where the new stretch ends: with no step there, whatever the kept part's numbers are.
      const on = trajectoryGlow(t, [...partsUntil(parts, t[upTo]), { t0: t[upTo], t1: end, period, pace: 0.6, tail: 5 }])!;
      expect(on.data.subarray(0, 3 * upTo)).toEqual(fresh.data.subarray(0, 3 * upTo));
      expect(on.data[3 * upTo] - on.data[3 * upTo - 3]).toBeCloseTo((0.6 * MIN) / period, 5);
      // The pass still takes in the whole line.
      expect(fresh.repeat).toBe(Math.min(GLOW_REPEAT * GLOW_ORBIT, was.repeat));
      was = fresh;
    }
  });

  it('joins a transfer and the flyby or approach after it into one arc between two orbits', () => {
    const s = orbit([[8.5 * LEO, LEO, 0], [3 * DAY, 10 * DAY, 0], [12 * HOUR, NaN, 1], [10 * HOUR, 2 * HOUR, 1]], MIN);
    const parts = glowParts(s, Infinity);
    expect(parts.map((p) => p.period)).toEqual([LEO, 3.5 * DAY, 2 * HOUR]);
    for (let i = 1; i < parts.length; i++) expect(parts[i].t0).toBe(parts[i - 1].t1);
    const g = trajectoryGlow(s.t, parts)!;
    // Each part keeps its own pace, and the head goes through them in order.
    const at = (t: number) => Array.from(g.data.subarray(3 * s.t.indexOf(t), 3 * s.t.indexOf(t) + 2));
    expect(at(0)[1]).toBeCloseTo(0.3, 6);
    expect(at(parts[1].t0)[0]).toBeCloseTo(8.5 * 0.3, 5);
    expect(at(parts[1].t0)[1]).toBeCloseTo(sweepSeconds(3.5 * DAY), 5);
    expect(at(parts[2].t0)[0]).toBeCloseTo(8.5 * 0.3 + sweepSeconds(3.5 * DAY), 5);
    expect(g.pace).toBeCloseTo(0.3, 9);
  });

  it('paces an orbit by its settled period, not by one from inside the burn that raised it', () => {
    const raise = Array.from({ length: 10 }, (_, k): [number, number, number] => [MIN, LEO * (1 + 0.5 * (k + 1)), 0]);
    const parts = glowParts(orbit([[2 * LEO, LEO, 0], ...raise, [20 * LEO, 6 * LEO, 0]], MIN), Infinity);
    expect(parts.map((p) => p.period)).toEqual([LEO, 6 * LEO]);
  });

  it('joins an ascent or a burn to the orbit it leads to, and stops at the drawn end', () => {
    const s = orbit([[10 * MIN, NaN, 0], [20 * LEO, LEO, 0]], MIN);
    expect(glowParts(s, Infinity)).toEqual([{ t0: 0, t1: 10 * MIN + 20 * LEO, period: LEO, ...LOW }]);
    const cut = glowParts(s, 10 * MIN + 3 * LEO);
    expect(cut[cut.length - 1].t1).toBe(10 * MIN + 3 * LEO);
    expect(trajectoryGlow(s.t, cut)!.repeat).toBeCloseTo(sweepSeconds(LEO), 6);
    expect(glowParts({ t: [0], period: [1], body: [0] }, Infinity)).toEqual([]);
  });

  it('spends more of the sweep near apoapsis than near periapsis', () => {
    // Kepler: the semi-major axis is passed at mean anomaly pi/2 - e, 14% into the lap (25% if it moved evenly in angle).
    const mu = 3.986e14, a = 2.4e7, e = 0.7, P = 2 * Math.PI * Math.sqrt(a ** 3 / mu);
    const peri = [a * (1 - e), 0, 0, 0, Math.sqrt((mu / a) * ((1 + e) / (1 - e))), 0];
    const q = [0, 0, 0];
    const path = sample((t) => { keplerPosition(mu, peri, 0, t, q); return [q[0], q[1], q[2]]; }, 0, P, 400);
    const g = trajectoryGlow(path.times, [{ t0: 0, t1: P, period: P, pace: 1.5, tail: 3 }])!;
    const radius = (u: number) => { let i = 0; while (g.data[3 * i] < u * g.repeat) i++; return Math.hypot(path.points[3 * i], path.points[3 * i + 1]); };
    expect(radius(0.5)).toBeCloseTo(a * (1 + e), -4);
    expect(radius((Math.PI / 2 - e) / (2 * Math.PI)) / a).toBeCloseTo(1, 1);
    for (let i = 1; i <= 400; i++) expect((g.data[3 * i] - g.data[3 * i - 3]) / g.repeat).toBeCloseTo(1 / 400, 5);
  });
});

describe('the clock', () => {
  const P = 100;
  const lap = sweepSeconds(P);
  const glow = (t0: number): LineGlow => bodyGlow(sample(circle(P), t0, t0 + 1.02 * P, 360), P)!;

  it('runs on wall time: scrubbing and rebuilding do not move a running sweep', () => {
    const u = glowUniform(), run = new OrbitGlow([u]);
    run.set(0, glow(0));
    run.update(10, 51);
    run.update(10.3, 51);
    expect(u.value.x).toBeCloseTo(0.3, 9);
    const place = (u.value.y / lap) * P; // mission time (mod P) of the start point
    run.update(10.3, 70);
    expect((u.value.y / lap) * P).toBe(place);
    run.set(0, glow(20)); // rebuilt around a later time
    run.update(10.3, 70);
    expect(u.value.x).toBeCloseTo(0.3, 9);
    expect((u.value.y / lap) * P + 20).toBeCloseTo(place, 9);
  });

  it('latches the next start point only when the next sweep begins, and reports when anything shows', () => {
    const u = glowUniform(), run = new OrbitGlow([u]), g = glow(0), s = g.pace;
    run.set(0, g);
    expect(run.update(0, 10)).toBe(s);
    expect(run.update(g.repeat + 0.1, 10), 'only a tail left: slow frames do').toBe(GLOW_QUICK);
    expect(run.update(litSeconds(g) + 0.01, 60)).toBe(0);
    expect(u.value.y / lap).toBeCloseTo(0.1, 9);
    expect(run.update(cycleSeconds(g) + 0.01, 60)).toBe(s);
    expect(u.value.x).toBeCloseTo(0.01, 9);
    expect(u.value.y / lap).toBeCloseTo(0.6, 9);
    run.set(0, null);
    expect(run.update(cycleSeconds(g) + 0.02, 60)).toBe(0);
  });
});

it('a split line carries each vertex\'s glow, shared vertices included', () => {
  const p = sample(circle(1), 0, 1, 20);
  const data = Float32Array.from({ length: 63 }, (_, i) => i);
  const segs = anchorSegments(p.points, 1, 8, data);
  expect(segs.length).toBe(3);
  expect(Array.from(segs[1].glow!.subarray(0, 3))).toEqual(Array.from(segs[0].glow!.subarray(21)));
  for (const s of segs) expect(s.glow!.length).toBe(s.verts.length);
  expect(anchorSegments(p.points, 1, 8)[0].glow).toBeUndefined();
  expect(GLOW_EDGE).toBeLessThan(0.5);
});
