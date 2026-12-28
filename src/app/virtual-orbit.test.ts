/** The virtual orbit: its motion, what a change leaves alone, what is read back from storage, and how it compares as a target. */
import { describe, expect, it } from 'vitest';
import { keplerPropagate } from '../planning/kepler';
import { stateFromElements } from './nodes';
import { osculating, planeBasis } from './orbit-elements';
import { BODIES, bodyIndex } from './physics';
import { compare, startOffset, type BodyStates } from './target';
import { bodyTarget, virtualTarget } from './target-now';
import { PassFinder, passesJob } from './target-passes';
import { SAMPLE_STRIDE, trajectoryFrom } from './trajectory';
import { AHEAD_DEG, atTime, firstOrbit, motionOf, orbitThrough, parseOrbit, setEnd, tilt, turnNode, turnPeriapsis, type VirtualOrbit } from './virtual-orbit';

const earth = BODIES[bodyIndex('earth')], GM = earth.gm, R = earth.refRadius;
const POLE = planeBasis([0.002, -0.001, 1]).z;
const T0 = 8.5e8;
const base: VirtualOrbit = { body: 'earth', pole: POLE, rp: R + 400e3, ra: R + 20000e3, incDeg: 51.6, raanDeg: 40, argPeDeg: 70, nuDeg: 120, epoch: T0 };
const near = (a: readonly number[], b: readonly number[], tol: number) => a.forEach((x, k) => expect(Math.abs(x - b[k]), `${k}: ${x} against ${b[k]}`).toBeLessThan(tol));

describe('motion', () => {
  it('elements to a state: as a flight that starts in an orbit has it', () => {
    const s = stateFromElements(GM, R, POLE, { periAlt: 400e3, apoAlt: 20000e3, incDeg: 51.6, raanDeg: 40, argPeDeg: 70, trueAnomalyDeg: 120 });
    const m = motionOf(base, GM).at(T0);
    near(m.slice(0, 3), s.slice(0, 3), 1e-2);
    near(m.slice(3), s.slice(3), 1e-6);
  });
  it('over time: two-body motion, also many revolutions on and before the epoch', () => {
    const m = motionOf(base, GM), s = m.at(T0);
    for (const dt of [600, -4000, 3 * 3600, 20 * 86400]) {
      const k = keplerPropagate([s[0], s[1], s[2]], [s[3], s[4], s[5]], dt % m.period, GM);
      near(m.at(T0 + dt).slice(0, 3), k.r, 1);
      near(m.at(T0 + dt).slice(3), k.v, 1e-3);
    }
  });
  it('and back: the same elements, and the point drawn is where the craft is', () => {
    const m = motionOf(base, GM), o = orbitThrough('earth', GM, POLE, m.at(T0 + 5000), T0 + 5000)!;
    for (const k of ['rp', 'ra'] as const) expect(Math.abs(o[k] - base[k])).toBeLessThan(0.1);
    for (const k of ['incDeg', 'raanDeg', 'argPeDeg'] as const) expect(o[k]).toBeCloseTo(base[k], 7);
    near(motionOf(o, GM).at(T0), m.at(T0), 0.5);
    near(m.point(m.nu(T0 + 5000)), m.at(T0 + 5000).slice(0, 3), 1e-2);
  });
  it('a circle in the equator, either way round, and a very long ellipse', () => {
    for (const incDeg of [0, 180]) {
      const m = motionOf({ ...base, rp: 7e6, ra: 7e6, incDeg }, GM), s = m.at(T0 + 1234);
      expect(Math.hypot(s[0], s[1], s[2])).toBeCloseTo(7e6, 2);
      const o = orbitThrough('earth', GM, POLE, s, T0 + 1234)!;
      near(motionOf(o, GM).at(T0 + 9999), m.at(T0 + 9999), 0.5);
    }
    const long = motionOf({ ...base, rp: 6.5e6, ra: 9e8 }, GM);
    for (let k = 0; k < 50; k++) {
      const o = osculating(GM, long.at(T0 + (k * long.period) / 50), planeBasis(POLE));
      expect(o.rp / 6.5e6).toBeCloseTo(1, 6);
    }
  });
});

describe('changes', () => {
  const m = motionOf(base, GM), t = T0 + 4000, o = atTime(m, t), at = (x: VirtualOrbit) => motionOf(x, GM);
  const dir = (s: number[]) => s.slice(0, 3).map((x) => x / Math.hypot(s[0], s[1], s[2]));
  it('giving the craft at another time changes nothing', () => {
    near(at(o).at(T0 + 77777), m.at(T0 + 77777), 0.1);
  });
  it('an end moves by itself, and past the other becomes the other; the craft keeps its direction', () => {
    const up = setEnd(o, 1, R + 5000e3);
    expect(up.flipped).toBe(false);
    expect([up.orbit.rp, up.orbit.ra]).toEqual([R + 5000e3, o.ra]);
    near(dir(at(up.orbit).at(t)), dir(m.at(t)), 1e-9);
    const past = setEnd(o, 1, R + 30000e3);
    expect(past.flipped).toBe(true);
    expect([past.orbit.rp, past.orbit.ra]).toEqual([o.ra, R + 30000e3]);
    near(dir(at(past.orbit).at(t)), dir(m.at(t)), 1e-9);
    // The end that is held is where it is pulled to, on its own side.
    near(at(past.orbit).point(Math.PI), at(o).peri.map((x) => x * (R + 30000e3)), 1e-1);
    const down = setEnd(o, -1, R + 100e3);
    expect([down.flipped, down.orbit.rp, down.orbit.ra]).toEqual([true, R + 100e3, o.rp]);
    expect(setEnd(o, 1, o.ra)).toMatchObject({ flipped: false, orbit: { rp: o.ra, ra: o.ra } });
  });
  it('turning the periapsis or the plane leaves the rest', () => {
    const turned = at(turnPeriapsis(o, 33));
    near(turned.normal, m.normal, 1e-12);
    near(dir(turned.at(t)), dir(m.at(t)), 1e-9);
    const swung = turnNode(o, -50);
    expect(swung.raanDeg).toBeCloseTo(350, 9);
    expect(at(swung).normal[2]).toBeCloseTo(m.normal[2], 3); // (the pole is nearly z)
    expect(tilt(o, 200).incDeg).toBe(180);
    expect(tilt(o, -3).incDeg).toBe(0);
    near(at(tilt(o, 10)).node, m.node, 1e-12);
  });
  it('in the equator there is no node: moving it leaves the orbit where it is, and the craft on it', () => {
    for (const incDeg of [0, 180]) {
      const q = { ...o, incDeg };
      near(at(turnNode(q, 71)).at(t), at(q).at(t), 1e-2);
      expect(turnNode(q, 71).raanDeg).toBeCloseTo(111, 9);
    }
  });
});

describe('the first orbit', () => {
  const place = { body: 'earth', gm: GM, radius: R, reach: 9e8, pole: POLE, t: T0, normal: null };
  const craft = motionOf(base, GM).at(T0);
  it("the craft's own, a little ahead of it", () => {
    const o = firstOrbit({ ...place, craft });
    expect(o.rp).toBeCloseTo(base.rp, 0);
    expect(o.incDeg).toBeCloseTo(51.6, 7);
    expect(o.nuDeg).toBeCloseTo(base.nuDeg + AHEAD_DEG, 6);
  });
  it('escaping, or on the way down: a circle through the craft in its plane', () => {
    const fast = craft.map((x, k) => (k < 3 ? x : 3 * x)), slow = craft.map((x, k) => (k < 3 ? x : 0.1 * x));
    for (const s of [fast, slow]) {
      const o = firstOrbit({ ...place, craft: s });
      expect(o.rp).toBe(o.ra);
      expect(o.rp).toBeCloseTo(Math.hypot(s[0], s[1], s[2]), 0);
      near(motionOf(o, GM).normal, motionOf(base, GM).normal, 1e-9);
    }
  });
  it('no flight there: low, in the plane of the launch or the equator', () => {
    const n = motionOf(base, GM).normal;
    const o = firstOrbit({ ...place, craft: null, normal: n });
    expect(o.rp).toBeCloseTo(1.1 * R, 3);
    near(motionOf(o, GM).normal, n, 1e-9);
    expect(firstOrbit({ ...place, craft: null }).incDeg).toBeCloseTo(0, 5);
  });
});

describe('storage', () => {
  const known = (id: string) => id === 'earth';
  const back = (patch: object = {}) => parseOrbit(JSON.parse(JSON.stringify({ ...base, ...patch })), known);
  it('comes back as it was', () => {
    const o = back()!;
    near([o.rp, o.ra, o.incDeg, o.raanDeg, o.argPeDeg, o.nuDeg, o.epoch, ...o.pole], [base.rp, base.ra, base.incDeg, base.raanDeg, base.argPeDeg, base.nuDeg, base.epoch, ...POLE], 1e-9);
    expect(back({ raanDeg: -30 })!.raanDeg).toBe(330);
  });
  it('anything else is no orbit', () => {
    for (const bad of [{ body: 'gone' }, { body: 3 }, { rp: 0 }, { rp: -1 }, { rp: 9e9 }, { ra: null }, { ra: 1e30 }, { incDeg: 181 }, { incDeg: -1 }, { nuDeg: 'x' }, { epoch: 1e300 }, { pole: [0, 0] }, { pole: [0, 0, 0] }, { pole: [0, 0, '1'] }, { raanDeg: undefined }]) expect(back(bad), JSON.stringify(bad)).toBeNull();
    for (const bad of [null, 3, 'x', [], {}]) expect(parseOrbit(bad, known)).toBeNull();
  });
});

describe('as a target', () => {
  // Earth moving steadily, so that "about its body" is put to the test.
  const V = 3e4;
  const bodies: BodyStates = (t, which, pos, vel) => {
    which.forEach((i, j) => { if (i !== bodyIndex('earth')) throw new Error('only its body is asked for'); pos.set([1.5e11 + V * (t - T0), 0, 0], 3 * j); vel.set([V, 0, 0], 3 * j); });
    return t < T0 + 1e7;
  };
  const about = { id: 'earth', name: 'Earth' };
  const flying = { ...base, rp: 7e6, ra: 7e6 };
  const craftAt = (o: VirtualOrbit, t: number) => { const e = virtualTarget(motionOf(o, GM)).states(t, bodies)!; return e.it; };
  it('the same orbit 40° ahead: no tilt, no period difference, 40°, and the chord between', () => {
    const x = virtualTarget(motionOf({ ...flying, nuDeg: flying.nuDeg + 40 }, GM));
    for (const t of [T0, T0 + 5e4]) {
      const s = x.states(t, bodies)!, c = compare(x, craftAt(flying, t), s.it, s.center, about);
      expect(c.incDeg as number).toBeLessThan(1e-6);
      expect(c.coplanar).toBe(true);
      expect(Math.abs(c.periodDiff as number)).toBeLessThan(0.01);
      expect(c.phaseDeg as number).toBeCloseTo(40, 5);
      expect(c.distance).toBeCloseTo(2 * 7e6 * Math.sin((20 * Math.PI) / 180), -1);
      expect(Math.abs(c.closing)).toBeLessThan(0.01);
    }
  });
  it('tilted by 5°: 5° at launch as well, and its key is another', () => {
    const a = virtualTarget(motionOf(flying, GM)), b = virtualTarget(motionOf(tilt(flying, 56.6), GM)), s = b.states(T0, bodies)!;
    expect(startOffset(b, { kind: 'launch', about, normal: motionOf(flying, GM).normal }, s.it, s.center) as number).toBeCloseTo(5, 6);
    expect(a.key).not.toBe(b.key);
    expect(b.states(T0 + 2e7, bodies)).toBeNull();
    expect(bodyTarget('moon')!.key).toBe('moon');
  });

  it('passes: the crossing of two circles at an angle, found between samples, in slices or at once', () => {
    // Same circle, planes 60° apart, both at the common node at T0: they meet there and half a revolution on.
    const it2 = virtualTarget(motionOf({ ...tilt(flying, 111.6), nuDeg: 290, argPeDeg: 70 }, GM)), P = it2.period;
    const mine = { ...flying, nuDeg: 290 };
    const n = 60, data = new Float64Array(n * SAMPLE_STRIDE), dt = (2.25 * P) / (n - 1);
    for (let i = 0; i < n; i++) data.set([T0 + i * dt, ...craftAt(mine, T0 + i * dt)], i * SAMPLE_STRIDE);
    const between = (t: number, out: Float64Array) => { const s = it2.states(t, bodies)!.it, c = craftAt(mine, t); for (let k = 0; k < 6; k++) out[k] = s[k] - c[k]; return 'ok' as const; };
    const whole = passesJob(n, (i) => data[i * SAMPLE_STRIDE], between, P / 24).step(Infinity)!;
    expect(whole.list.map((x) => Math.round(((x.t - T0) / P) * 1000) / 1000)).toEqual([0.5, 1, 1.5, 2]);
    for (const x of whole.list) expect(x.distance).toBeLessThan(50);
    const job = passesJob(n, (i) => data[i * SAMPLE_STRIDE], between, P / 2000);
    let steps = 1, got = job.step(-Infinity);
    while (!got) { got = job.step(-Infinity); steps++; }
    expect(steps).toBeGreaterThan(10);
    expect(got.list).toHaveLength(4);
  });
  it('passes: ends still closing in, out of reach, and without ephemeris', () => {
    const line = (d: (t: number) => number, how: 'ok' | 'far' | 'gap' = 'ok') => passesJob(11, (i) => i, (t, out) => { out.set([d(t), 0, 0, (d(t + 1e-6) - d(t - 1e-6)) / 2e-6, 0, 0]); return t > 5 && t < 6 ? how : 'ok'; }, 0.5).step(Infinity)!;
    expect(line((t) => 20 - t).list).toEqual([{ t: 10, distance: 10 }]);
    expect(line((t) => 20 + t).list).toEqual([]);
    expect(line((t) => 20 - t, 'gap').gaps).toBe(true);
    expect(line((t) => 20 - t, 'far').gaps).toBe(false);
  });
  it('the finder works once per flight and orbit, and again when ephemeris it lacked has come', () => {
    const data = new Float64Array(40 * SAMPLE_STRIDE);
    for (let i = 0; i < 40; i++) data.set([T0 + 100 * i, ...craftAt(flying, T0 + 100 * i)], i * SAMPLE_STRIDE);
    const flight = trajectoryFrom(data);
    let coverage = 0, covered = false;
    const f = new PassFinder({ flight: () => flight, craft: (t, out) => { out.set(craftAt(flying, t)); return true; }, bodies: (t, w, p, v) => covered && bodies(t, w, p, v), reach: () => 1e9, coverage: () => coverage, found: () => {} });
    const x = virtualTarget(motionOf({ ...base, incDeg: 10 }, GM));
    expect(f.read(x)).toEqual({ list: [], gaps: true });
    covered = true;
    expect(f.read(x)!.gaps).toBe(true);
    expect(f.stats.slices).toBe(1);
    coverage = 1;
    const got = f.read(x)!;
    expect(got.gaps).toBe(false);
    expect(f.read(x)).toBe(got);
    expect(f.stats.slices).toBe(2);
    f.read(virtualTarget(motionOf({ ...base, incDeg: 11 }, GM)));
    expect(f.stats.slices).toBe(3);
  });
});
