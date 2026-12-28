/** Comparing an orbit with the target's: the numbers by hand, and the reason instead of one where there is none. */
import { describe, expect, it } from 'vitest';
import { launchPlane, launchSite, type TrajectoryEvent } from './mission-layer';
import { planeBasis } from './orbit-elements';
import { READOUTS, readout, type ReadoutSource } from './readouts';
import { LOADING, approachesFrom, approachesOf, compare, firstAfter, isNone, none, planesApart, startOffset, type Comparison, type Target, type TargetNow } from './target';
import { bodyTarget, startOrbit } from './target-now';
import type { MissionPlan } from './mission-layer';

const DEG = Math.PI / 180;
const EARTH = { id: 'earth', name: 'Earth' }, SUN = { id: 'sun', name: 'Sun' }, MOON = { id: 'moon', name: 'Moon' };
const MU = bodyTarget('moon')!.center!.gm;
/** A target without mass, as a satellite would be. */
const sat: Target = { id: 'sat', name: 'Sat', gm: 0, center: { ...EARTH, gm: MU } };

/** Circular orbit of radius r, inclined `inc` about x, `u` past the node. */
const circular = (r: number, inc: number, u: number, mu = MU): number[] => {
  const v = Math.sqrt(mu / r), ci = Math.cos(inc * DEG), si = Math.sin(inc * DEG), c = Math.cos(u * DEG), s = Math.sin(u * DEG);
  return [r * c, r * s * ci, r * s * si, -v * s, v * c * ci, v * c * si];
};
const O = [0, 0, 0, 0, 0, 0];
const at = (craft: number[], it: number[], about = EARTH, t = sat) => compare(t, craft, it, O, about);
const num = (v: unknown) => { expect(typeof v).toBe('number'); return v as number; };
const why = (v: unknown) => { expect(isNone(v)).toBe(true); return (v as { none: string }).none; };

describe('compare', () => {
  it('two circular orbits: tilt, period difference and phase by hand', () => {
    // 42,164 km against 21,082 km: periods 2π√(r³/μ), the outer 2√2 times the inner.
    const c = at(circular(42164e3, 0, 0), circular(21082e3, 0, 60));
    const T = 2 * Math.PI * Math.sqrt(42164e3 ** 3 / MU);
    expect(T).toBeCloseTo(86164, -1);
    expect(num(c.periodDiff)).toBeCloseTo(T * (1 - 1 / (2 * Math.SQRT2)), 3);
    expect(num(c.phaseDeg)).toBeCloseTo(60, 9);
    expect(num(c.incDeg)).toBeCloseTo(0, 9);
    // Law of cosines: r√(1 + ¼ − cos 60°) = r√¾.
    expect(c.distance).toBeCloseTo(42164e3 * Math.sqrt(0.75), 0);
    expect(num(at(circular(7e6, 28.5, 10), circular(4e8, 0, 0)).incDeg)).toBeCloseTo(28.5, 9);
  });
  it('coplanar: said to be, whatever the tilt of the plane they share', () => {
    expect(at(circular(7e6, 51.6, 10), circular(7e6, 51.6, 200)).coplanar).toBe(true);
    expect(at(circular(7e6, 51.6, 10), circular(7e6, 51, 200)).coplanar).toBe(false);
  });
  it('retrograde: more than 90°, and ahead is still the way the craft goes', () => {
    const c = at(circular(7e6, 180, 0), circular(7e6, 0, 30));
    expect(num(c.incDeg)).toBeCloseTo(180, 6);
    expect(c.coplanar).toBe(true);
    expect(num(c.phaseDeg)).toBeCloseTo(-30, 6);
    expect(num(at(circular(7e6, 0, 0), circular(7e6, 0, -30)).phaseDeg)).toBeCloseTo(-30, 9);
  });
  it('closing speed is positive while the distance shrinks', () => {
    const v = 100;
    const c = compare(sat, [7e6, 0, 0, 0, 7500, 0], [8e6, 0, 0, -v, 7500, 0], O, EARTH);
    expect(c.closing).toBeCloseTo(v, 9);
    expect(c.speed).toBeCloseTo(v, 9);
    expect(compare(sat, [7e6, 0, 0, 0, 7500, 0], [8e6, 0, 0, v, 7500, 0], O, EARTH).closing).toBeCloseTo(-v, 9);
  });
  it('escaping: no period difference, but a plane and a direction', () => {
    const s = circular(7e6, 20, 0);
    const c = at([s[0], s[1], s[2], 2 * s[3], 2 * s[4], 2 * s[5]], circular(4e8, 0, 90));
    expect(why(c.periodDiff)).toBe('escaping, no period');
    expect(num(c.incDeg)).toBeCloseTo(20, 9);
    expect(num(c.phaseDeg)).toBeCloseTo(90, 6);
  });
  it('around the target, around something else, or a target that orbits nothing: the reason, and still a distance', () => {
    const moon = bodyTarget('moon')!, mars = bodyTarget('mars')!, sun = bodyTarget('sun')!;
    const cases: [Comparison, string][] = [
      [at(circular(2e6, 0, 0), circular(4e8, 0, 0), MOON, moon), 'already at the Moon'],
      [at(circular(7e6, 0, 0), circular(2e11, 0, 0), EARTH, mars), 'around Earth, not the Sun'],
      [at(circular(1e11, 0, 0), circular(4e8, 0, 0), SUN, moon), 'around the Sun, not Earth'],
      [compare(sun, circular(1e11, 0, 0), O, null, SUN), 'the Sun orbits nothing'],
    ];
    for (const [c, text] of cases) {
      for (const v of [c.incDeg, c.periodDiff, c.phaseDeg]) expect(why(v)).toBe(text);
      expect(c.distance).toBeGreaterThan(0);
    }
  });
  it('straight up, or over the pole of the target orbit: no NaN', () => {
    expect(why(at([7e6, 0, 0, 1000, 0, 0], circular(4e8, 0, 0)).incDeg)).toBe('no orbital plane');
    expect(why(at(circular(7e6, 90, 90), circular(4e8, 0, 0)).phaseDeg)).toMatch(/^over the pole/);
  });
  it('the Moon is a target about Earth, Mars about the Sun, Io about Jupiter', () => {
    expect(['moon', 'mars', 'io', 'sun'].map((id) => bodyTarget(id)?.center?.id ?? null)).toEqual(['earth', 'sun', 'jupiter', null]);
    expect(bodyTarget('gone')).toBeNull();
  });
});

describe('the start', () => {
  const moon = bodyTarget('moon')!;
  const plan = (time: number, az: number) => ({ epoch: time, start: { kind: 'launch', site: 'cape-canaveral', params: [time, az, 185e3, 540, 13.5, 0] } }) as unknown as MissionPlan;
  it('a launch: the Launch window\'s plane, at orbit insertion', () => {
    const o = startOrbit(plan(8.5e8, 90));
    expect(o.t).toBe(8.5e8 + 540);
    const pl = launchPlane(launchSite('cape-canaveral'), 8.5e8, 90);
    // A target in the launch's own plane, then one on the equator: the inclination.
    const b = planeBasis(pl.normal);
    expect(num(startOffset(moon, o, [...b.x, ...b.y], O))).toBeCloseTo(0, 6);
    const q = planeBasis(pl.pole);
    expect(num(startOffset(moon, o, [...q.x, ...q.y], O))).toBeCloseTo(planesApart(pl.normal, pl.pole), 9);
    expect(planesApart(pl.normal, pl.pole)).toBeCloseTo(28.3, 0);
  });
  it('no ephemeris yet, an unknown site, another center: the reason', () => {
    expect(startOffset(moon, startOrbit(plan(8.5e8, 90)), null, null)).toBe(LOADING);
    expect(why(startOffset(moon, startOrbit({ ...plan(0, 90), start: { kind: 'launch', site: 'x', params: [0, 90, 185e3] } } as unknown as MissionPlan), O, O))).toBe('no orbital plane');
    expect(why(startOffset(bodyTarget('mars')!, startOrbit(plan(8.5e8, 90)), O, O))).toBe('around Earth, not the Sun');
    expect(why(startOffset(bodyTarget('sun')!, startOrbit(plan(8.5e8, 90)), O, null))).toBe('the Sun orbits nothing');
  });
  it('a free orbit: the plane of its state', () => {
    const o = startOrbit({ epoch: 5, start: { kind: 'state', center: 'earth', state: circular(7e6, 40, 25) } } as unknown as MissionPlan);
    expect(o.t).toBe(5);
    expect(num(startOffset(sat, o, circular(4e8, 0, 0), O))).toBeCloseTo(40, 9);
  });
});

describe('passes', () => {
  const ev = (t: number, kind: string, body: string, distance: number) => ({ t, kind, body, distance }) as TrajectoryEvent;
  const xs = approachesOf([ev(1, 'periapsis', 'moon', 90), ev(2, 'periapsis', 'earth', 1), ev(3, 'apoapsis', 'moon', 99), ev(4, 'periapsis', 'moon', 10), ev(6, 'periapsis', 'moon', 50)], 'moon');
  it('the next one, and the closest of those left', () => {
    expect(xs.map((x) => x.t)).toEqual([1, 4, 6]);
    expect(approachesFrom(xs, 0)).toEqual({ next: { t: 1, distance: 90 }, closest: { t: 4, distance: 10 } });
    expect(approachesFrom(xs, 4)!.closest.t).toBe(6);
    expect(approachesFrom(xs, 6)).toBeNull();
    expect([0, 1, 5, 9].map((t) => firstAfter(xs, t))).toEqual([0, 1, 2, 3]);
  });
});

describe('the readouts', () => {
  const now = (patch: Partial<TargetNow> = {}): ReadoutSource => ({
    target: { target: sat, now: at(circular(7e6, 0, 0), circular(7.001e6, 0, -40)), start: { kind: 'launch', offset: 5.128, apart: false }, toAN: 60, toDN: none('same plane'), next: none('none before the flight ends'), closest: { in: 3600, distance: 1e6 }, ...patch },
  }) as unknown as ReadoutSource;
  const of = (id: string, x = now()) => readout(id).value(x);
  it('say it in words, and why where there is no number', () => {
    expect(of('tstart')).toBe('5.13°');
    expect(of('tphase')).toBe('40.0° behind you');
    expect(of('tperiod')).toBe('1.2 s shorter');
    expect(of('tan')).toBe('in 00:01:00');
    expect(of('tdn')).toBe('— (same plane)');
    expect(of('tnext')).toBe('— (none before the flight ends)');
    expect(of('tdist', now({ now: LOADING }))).toBe('— (loading)');
  });
  it('without a target there is none of them', () => {
    for (const r of READOUTS.filter((q) => q.group === 'Target')) expect(r.value({ ...now(), target: null })).toBeNull();
  });
});
