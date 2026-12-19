import { describe, expect, it } from 'vitest';
import { deriveMeta } from './body-meta';
import { bodyGlow, cycleSeconds, GLOW_EDGE, GLOW_HEAD, GLOW_PAUSE, glowAt, glowParts, glowUniform, litSeconds, OrbitGlow, pathCloses, sweepSeconds, trajectoryGlow, type LineGlow } from './orbit-glow';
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

  it('pauses for 3 s after the tail has faded, whatever the orbit', () => {
    for (const s of [1.5, 12]) expect(cycleSeconds(s) - litSeconds(s)).toBeCloseTo(GLOW_PAUSE, 12);
    expect(GLOW_PAUSE).toBe(3);
  });
});

describe('brightness', () => {
  const sweep = 1.5;
  it('is dark everywhere as a sweep begins, as it ends and through the pause', () => {
    for (let u = 0; u <= 1; u += 0.01) for (const e of [0, litSeconds(sweep), litSeconds(sweep) + 1, cycleSeconds(sweep)]) expect(glowAt(u, e, sweep)).toBeCloseTo(0, 12);
  });

  it('moves forward with the tail behind the head', () => {
    const at = (h: number) => (h + GLOW_HEAD) * sweep;
    let before = 0;
    for (const h of [0.2, 0.5, 0.8]) {
      let best = 0, where = 0;
      for (let u = 0; u <= 1; u += 0.001) { const g = glowAt(u, at(h), sweep); if (g > best) { best = g; where = u; } }
      expect(where).toBeCloseTo(h, 2);
      expect(best).toBeGreaterThan(0.98);
      expect(where).toBeGreaterThan(before);
      before = where;
      expect(glowAt(h - 0.05, at(h), sweep)).toBeGreaterThan(0.3);
      expect(glowAt(h + 0.05, at(h), sweep)).toBe(0);
    }
  });

  it('never pops: no jump in time at any point of the line', () => {
    for (const u of [0, 0.01, 0.03, 0.5, 0.97, 0.99, 1]) {
      let prev = 0;
      for (let e = 0; e <= cycleSeconds(sweep); e += 0.002) { const g = glowAt(u, e, sweep); expect(Math.abs(g - prev)).toBeLessThan(0.08); prev = g; }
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
    expect(g.sweep).toBe(sweepSeconds(P));
    for (let i = 0; i <= 360; i++) expect(g.data[3 * i + 2]).toBe(1);
    expect(g.data[3 * 360]).toBeCloseTo(1.02, 5);
    const u = glowUniform();
    const run = new OrbitGlow([u]);
    run.set(0, g);
    run.update(50, 100.51 * P);
    expect(u.value.y).toBeCloseTo(0.51, 9); // the body's own phase
    expect(u.value.z).toBe(1);
  });

  it('sweeps an open path once from end to end, never across the gap', () => {
    const g = bodyGlow(sample(circle(P), 0, DAY, 100), P)!;
    expect(g.wrap).toBe(false);
    expect(g.from).toBe('start');
    expect(g.data[0]).toBe(0);
    expect(g.data[300]).toBeCloseTo(1, 6);
    expect(g.data[2]).toBe(0); // dark at both ends
    expect(g.data[302]).toBe(0);
  });

  it('keeps the pace of the true period in every frame', () => {
    for (const turn of [0, 1e-7, 7.292e-5]) expect(bodyGlow(sample(circle(P, turn), 0, DAY, 100), P)!.sweep).toBe(sweepSeconds(P));
  });

  it('pulses once per period on an open path of many loops', () => {
    const g = bodyGlow(sample((t) => { const c = circle(P)(t); return [c[0], c[1], t / P]; }, 0, 5.4 * P, 800), P)!;
    expect(g.wrap).toBe(true);
    expect(g.from).toBe('start');
    expect(g.data[3 * 800]).toBeCloseTo(5.4, 5);
    expect(g.data[3 * 800 + 2]).toBe(0);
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

  it('pulses once per revolution, boundaries in time, all in step', () => {
    const s = orbit([[3.4 * LEO, LEO, 0]], MIN);
    const parts = glowParts(s, Infinity);
    expect(parts).toEqual([{ t0: 0, t1: 3.4 * LEO, period: LEO }]);
    const g = trajectoryGlow(s.t, parts)!;
    const phase = (t: number) => g.data[3 * s.t.indexOf(t)];
    expect(phase(0)).toBe(0);
    // The end of one revolution is the start of the next; equal places in each share a phase modulo one lap.
    expect(phase(LEO)).toBe(1);
    expect(phase(2 * LEO)).toBe(2);
    expect(phase(2 * LEO + 30 * MIN) % 1).toBeCloseTo(phase(30 * MIN), 5);
    for (let i = 1; i < s.t.length; i++) expect(g.data[3 * i]).toBeGreaterThanOrEqual(g.data[3 * i - 3]);
    // The cut last revolution fades out.
    expect(g.data[3 * (s.t.length - 1) + 2]).toBe(0);
    expect(g.data[3 * s.t.indexOf(3 * LEO) + 2]).toBe(1);
    expect(g.sweep).toBeCloseTo(1.5, 12);
  });

  it('sweeps an unbound arc once, with its duration as the period', () => {
    const s = orbit([[10 * DAY, NaN, 0]], HOUR);
    const parts = glowParts(s, Infinity);
    expect(parts).toEqual([{ t0: 0, t1: 10 * DAY, period: 10 * DAY }]);
    const g = trajectoryGlow(s.t, parts)!;
    expect(g.sweep).toBe(sweepSeconds(10 * DAY));
    expect(g.data[3 * (s.t.length - 1)]).toBe(1);
  });

  it('joins a transfer and the flyby or approach after it into one arc between two orbits', () => {
    const s = orbit([[2.5 * LEO, LEO, 0], [3 * DAY, 10 * DAY, 0], [12 * HOUR, NaN, 1], [10 * HOUR, 2 * HOUR, 1]], MIN);
    const parts = glowParts(s, Infinity);
    expect(parts.map((p) => p.period)).toEqual([LEO, 3.5 * DAY, 2 * HOUR]);
    for (let i = 1; i < parts.length; i++) expect(parts[i].t0).toBe(parts[i - 1].t1);
    const g = trajectoryGlow(s.t, parts)!;
    const at = (t: number) => Array.from(g.data.subarray(3 * s.t.indexOf(t), 3 * s.t.indexOf(t) + 3));
    // The transfer starts on a whole lap, and the cut revolution before it is dark at the cut.
    expect(at(parts[1].t0)[0]).toBe(3);
    expect(at(parts[1].t0 - MIN)[2]).toBe(0);
    expect(at(parts[2].t0)[0]).toBe(4);
    // Each part keeps its own pace; the slowest sets the cycle.
    expect(at(0)[1]).toBeCloseTo(1.5, 6);
    expect(g.sweep).toBe(sweepSeconds(3.5 * DAY));
  });

  it('paces an orbit by its settled period, not by one from inside the burn that raised it', () => {
    const raise = Array.from({ length: 10 }, (_, k): [number, number, number] => [MIN, LEO * (1 + 0.5 * (k + 1)), 0]);
    const parts = glowParts(orbit([[2 * LEO, LEO, 0], ...raise, [20 * LEO, 6 * LEO, 0]], MIN), Infinity);
    expect(parts.map((p) => p.period)).toEqual([LEO, 6 * LEO]);
  });

  it('joins an ascent or a burn to the orbit it leads to, and stops at the drawn end', () => {
    const s = orbit([[10 * MIN, NaN, 0], [20 * LEO, LEO, 0]], MIN);
    expect(glowParts(s, Infinity)).toEqual([{ t0: 0, t1: 10 * MIN + 20 * LEO, period: LEO }]);
    const cut = glowParts(s, 10 * MIN + 3 * LEO);
    expect(cut[cut.length - 1].t1).toBe(10 * MIN + 3 * LEO);
    const g = trajectoryGlow(s.t, cut)!;
    expect(g.data[3 * (s.t.length - 1) + 2]).toBe(0);
    expect(glowParts({ t: [0], period: [1], body: [0] }, Infinity)).toEqual([]);
  });

  it('spends more of the sweep near apoapsis than near periapsis', () => {
    // Kepler: the semi-major axis is passed at mean anomaly pi/2 - e, 14% into the lap (25% if it moved evenly in angle).
    const mu = 3.986e14, a = 2.4e7, e = 0.7, P = 2 * Math.PI * Math.sqrt(a ** 3 / mu);
    const peri = [a * (1 - e), 0, 0, 0, Math.sqrt((mu / a) * ((1 + e) / (1 - e))), 0];
    const q = [0, 0, 0];
    const path = sample((t) => { keplerPosition(mu, peri, 0, t, q); return [q[0], q[1], q[2]]; }, 0, P, 400);
    const g = trajectoryGlow(path.times, [{ t0: 0, t1: P, period: P }])!;
    const radius = (u: number) => { let i = 0; while (g.data[3 * i] < u) i++; return Math.hypot(path.points[3 * i], path.points[3 * i + 1]); };
    expect(radius(0.5)).toBeCloseTo(a * (1 + e), -4);
    expect(radius((Math.PI / 2 - e) / (2 * Math.PI)) / a).toBeCloseTo(1, 1);
    for (let i = 1; i <= 400; i++) expect(g.data[3 * i] - g.data[3 * i - 3]).toBeCloseTo(1 / 400, 5);
  });
});

describe('the clock', () => {
  const P = 100;
  const glow = (t0: number): LineGlow => bodyGlow(sample(circle(P), t0, t0 + 1.02 * P, 360), P)!;

  it('runs on wall time: scrubbing and rebuilding do not move a running sweep', () => {
    const u = glowUniform(), run = new OrbitGlow([u]);
    run.set(0, glow(0));
    run.update(10, 51);
    run.update(10.3, 51);
    expect(u.value.x).toBeCloseTo(0.3, 9);
    const place = u.value.y * P; // mission time (mod P) of the start point
    run.update(10.3, 70);
    expect(u.value.y * P).toBe(place);
    run.set(0, glow(20)); // rebuilt around a later time
    run.update(10.3, 70);
    expect(u.value.x).toBeCloseTo(0.3, 9);
    expect(u.value.y * P + 20).toBeCloseTo(place, 9);
  });

  it('latches the next start point only when the next sweep begins, and reports when anything shows', () => {
    const u = glowUniform(), run = new OrbitGlow([u]), g = glow(0), s = g.sweep;
    run.set(0, g);
    expect(run.update(0, 10)).toBe(s);
    expect(run.update(litSeconds(s) + 0.01, 60)).toBe(0);
    expect(u.value.y).toBeCloseTo(0.1, 9);
    expect(run.update(cycleSeconds(s) + 0.01, 60)).toBe(s);
    expect(u.value.x).toBeCloseTo(0.01, 9);
    expect(u.value.y).toBeCloseTo(0.6, 9);
    run.set(0, null);
    expect(run.update(cycleSeconds(s) + 0.02, 60)).toBe(0);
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
