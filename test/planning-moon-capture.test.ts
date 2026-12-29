/**
 * Capture at a planet with the help of its moons (planning/moon-*.ts, issue #310), about a made-up star's giant planet with
 * two moons: nothing in it knows a body by name. In conics; the flown side is src/app/moon-job.test.ts.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { KESSA, madeUp, twoBody } from './helpers/made-up-system';
import type { Ephemeris } from '../src/physics/types';
import type { PlanningBody } from '../src/planning/bodies';
import { dot, norm, type Vec3 } from '../src/planning/kepler';
import { searchMoonCapture, type MoonCapture, type MoonCaptureInput } from '../src/planning/moon-capture';
import { passPicture, reachOf, resonanceOf } from '../src/planning/moon-choice';
import { crossed, insertionDv, moonSystem, relativeState, type MoonSystem } from '../src/planning/moon-system';
import { closeLeg, conicOf, hyperbola, passFrame, relative, coast } from '../src/planning/moon-tour';
import { changeDv, planetEnd } from '../src/planning/moon-value';

const DAY = 86400;
let bodies: PlanningBody[];
let eph: Ephemeris;
let s: MoonSystem;
let input: MoonCaptureInput;
let best: MoonCapture;

beforeAll(() => {
  bodies = madeUp(KESSA);
  eph = twoBody(bodies);
  s = moonSystem(eph, bodies, 'brenn', 0);
  input = { body: 'brenn', t: 0, vInf: [1500, 3200, 900], goal: { kind: 'planet', rp: null, ra: 1.6e9 }, longest: 1500 * DAY };
  best = searchMoonCapture(eph, bodies, input).found[0];
});

/** Every pass is one the moon can make, every leg ends at its moon, and what it costs is the sum of its burns. */
function holds(c: MoonCapture, sys: MoonSystem) {
  let at = c.start.at;
  let dv = c.start.dv;
  for (const l of c.tour.legs) {
    const m = sys.moons[l.from];
    expect([l.from, l.t0]).toEqual([at.moon, at.t]);
    const f = passFrame(eph, sys, m, l.t0);
    const [w0, w1] = [relative(at.v, f), relative(l.v0, f)];
    expect(Math.abs(norm(w0) - norm(w1))).toBeLessThan(0.5);
    expect(l.rp).toBeGreaterThanOrEqual(m.rMin * 0.999);
    if (!l.burn) {
      const q = coast(sys, f.r, l.v0, l.t0, l.t1 - l.t0)!;
      const to = sys.moons[l.to];
      expect(norm([0, 1, 2].map((k) => q.r[k] - relativeState(eph, sys.central, to.index, l.t1).r[k]) as Vec3)).toBeLessThan(0.03 * to.soi + 60e3);
    }
    expect(l.orbit.rp).toBeGreaterThanOrEqual(sys.rMin);
    dv += Math.abs(l.burn);
    at = { moon: l.to, t: l.t1, v: l.v1 };
  }
  expect(c.dv).toBeCloseTo(dv + c.tour.goalDv, 3);
  expect(c.time).toBeCloseTo(at.t - c.t, 0);
}

describe('a capture with moons in a made-up system', () => {
  it('is found, holds together, and takes less than burns alone', () => {
    const r = searchMoonCapture(eph, bodies, input);
    expect(r.found.length).toBeGreaterThan(0);
    holds(r.found[0], s);
    expect(r.found[0].dv).toBeLessThan(0.8 * r.alone!.dv);
    expect(r.found[0].time).toBeLessThanOrEqual(input.longest);
  });

  it('begins higher where the star pulls the next closest approach down', () => {
    // (From this side its tide lowers it, from the lowest safe height into the planet: nothing was found then.)
    expect(best.rp).toBeGreaterThan(1.01 * s.rMin);
    expect(best.start.back.rp).toBeGreaterThanOrEqual(s.rMin);
    const other = searchMoonCapture(eph, bodies, { ...input, vInf: [3000, 1900, 800] });
    expect(other.found.length).toBeGreaterThan(0);
    holds(other.found[0], s);
  });

  it('is the same again, and never worse for a wider search or a known tour', () => {
    const again = searchMoonCapture(eph, bodies, input).found[0];
    expect([again.dv, again.time]).toEqual([best.dv, best.time]);
    expect(searchMoonCapture(eph, bodies, { ...input, effort: 2 }).found[0].f).toBeLessThanOrEqual(best.f);
    expect(searchMoonCapture(eph, bodies, { ...input, longest: 200 * DAY }, null, [best]).found.every((c) => c.time <= 200 * DAY)).toBe(true);
    expect(searchMoonCapture(eph, bodies, { ...input, longest: 2000 * DAY }, null, [best]).found[0].f).toBeLessThanOrEqual(best.f + 1e-9);
  });

  it('ends in orbit about a moon', () => {
    const ulme = s.moons.find((m) => m.id === 'ulme')!;
    const r = searchMoonCapture(eph, bodies, { ...input, goal: { kind: 'moon', moon: 'ulme', rp: ulme.radius + 300e3, ra: ulme.radius + 8e6 } });
    const c = r.found[0];
    holds(c, s);
    expect(s.moons[c.tour.legs.at(-1)?.to ?? c.start.at.moon].id).toBe('ulme');
    expect(c.dv).toBeLessThan(r.alone!.dv);
  });

  it('keeps the passes chosen, and says which wish it could not keep', () => {
    const id = (c: MoonCapture, k: number) => s.moons[k ? c.tour.legs[k - 1].to : c.start.at.moon].id;
    const r = searchMoonCapture(eph, bodies, { ...input, choices: [{ moon: 'ulme' }, { moon: 'tavi' }] });
    expect(r.refused).toEqual([]);
    expect(r.found.length).toBeGreaterThan(0);
    for (const c of r.found) { expect([id(c, 0), id(c, 1), c.fixed]).toEqual(['ulme', 'tavi', 2]); holds(c, s); }
    const t = r.found[0].tour.legs[0].t1;
    const near = searchMoonCapture(eph, bodies, { ...input, choices: [{ moon: 'ulme' }, { moon: 'tavi', t }], only: true });
    expect(near.refused).toEqual([]);
    expect(Math.abs(near.found[0].tour.legs[0].t1 - t)).toBeLessThan(s.moons.find((m) => m.id === 'tavi')!.period / 2);
    expect(near.found[0].tour.legs).toHaveLength(1);
    // Before the ship can be there; higher than any pass that leads on; a moon there is not.
    const early = searchMoonCapture(eph, bodies, { ...input, choices: [{ moon: 'ulme', t: [DAY, 2 * DAY] }], only: true });
    expect(early.refused).toEqual([{ stop: 0, why: 'date', nearest: early.found[0].start.at.t }]);
    const high = searchMoonCapture(eph, bodies, { ...input, choices: [{ moon: 'ulme', low: 1e12 }, { moon: 'tavi' }], only: true });
    expect(high.refused).toMatchObject([{ stop: 0, why: 'altitude' }]);
    expect(high.found.length).toBeGreaterThan(0);
    expect(searchMoonCapture(eph, bodies, { ...input, choices: [{ moon: 'nobody' }], only: true }).refused).toEqual([{ stop: 0, why: 'no-moon' }]);
  });

  it('goes on from a tour as it is', () => {
    const [first] = searchMoonCapture(eph, bodies, { ...input, choices: [{ moon: 'ulme' }, { moon: 'tavi' }], only: true }).found;
    const r = searchMoonCapture(eph, bodies, { ...input, from: first });
    expect(r.found[0].tour.legs[0]).toEqual(first.tour.legs[0]);
    expect(r.found[0].fixed).toBe(2);
    holds(r.found[0], s);
  });
});

describe('the last orbit', () => {
  it('keeps clear of the moons, unless both its ends are asked for', () => {
    const [low] = s.bands;
    const a = { rp: 1.2 * s.rMin, ra: 1.05 * low.hi };
    expect(crossed(s, a.rp, a.ra)).toContain(low.id);
    const e = planetEnd(s, a, { rp: null, ra: 2 * low.hi })!;
    expect(crossed(s, e.rp, e.ra)).toEqual([]);
    expect(e.dv).toBeCloseTo(changeDv(s.mu, a, e), 6);
    expect(planetEnd(s, a, { rp: a.rp, ra: a.ra })).toEqual({ dv: 0, ...a });
    // No room between the planet and a height below its lowest safe orbit.
    expect(planetEnd(s, a, { rp: null, ra: 0.5 * s.rMin })).toBeNull();
  });
});

describe('passes and legs', () => {
  it('a leg closes on the moon it is for, and a return to the same moon is told by its periods', () => {
    const back = [...best.tour.legs, ...searchMoonCapture(eph, bodies, { ...input, effort: 2 }).found.flatMap((c) => c.tour.legs)].filter((l) => l.from === l.to && !l.burn);
    const known = back.map((l) => ({ l, z: resonanceOf(s, eph, l) })).filter((q) => q.z);
    for (const { l, z } of known) expect((l.t1 - l.t0) / s.moons[l.from].period).toBeCloseTo(z!.m, 0);
    const l = best.tour.legs.find((q) => !q.burn)!;
    const m = s.moons[l.from];
    const f = passFrame(eph, s, m, l.t0);
    const u = relative(l.v0, f);
    const guess = { pump: Math.acos(dot(u, f.X) / norm(u)), crank: Math.atan2(dot(u, f.N), dot(u, f.Y)) + 1e-3, dt: l.t1 - l.t0 + 300 };
    const q = closeLeg(eph, s, f, norm(u), l.t0, s.moons[l.to], guess, 0, (r, v, t, dt) => { const g = coast(s, r, v, t, dt); return g && { ...g, tBurn: NaN }; }, 1e4)!;
    expect(q.miss).toBeLessThanOrEqual(1e4);
    expect(Math.abs(q.dt - (l.t1 - l.t0))).toBeLessThan(3600);
  });

  it('what a pass can reach contains what the search does with it', () => {
    const [l] = best.tour.legs;
    const r = reachOf(eph, s, best.start.at, 1e12)!;
    const c = conicOf(s, passFrame(eph, s, s.moons[l.from], l.t0).r, l.v0)!;
    expect(c.ra).toBeGreaterThan(0.97 * r.smallest.ra);
    expect(c.ra).toBeLessThan(1.03 * r.largest.ra);
  });

  it('passing behind a moon adds speed, ahead of it takes some off', () => {
    const moon = { r: [1e9, 0, 0] as Vec3, v: [0, 8000, 0] as Vec3 };
    const fast = passPicture([3000, 0, 0], [2900, 768, 0], moon);
    expect(fast.side).toBe('behind');
    expect(fast.lowest[1]).toBeLessThan(0);
    expect(passPicture([3000, 0, 0], [2900, -768, 0], moon).side).toBe('ahead');
    expect(fast.turn).toBeCloseTo(Math.atan2(768, 2900), 6);
  });

  it('a hyperbola read before and after its lowest point is the same', () => {
    const mu = 9e12;
    const a = hyperbola([-3e7, 6e6, 0], [2500, 0, 0], mu)!;
    expect(a.dt).toBeGreaterThan(0);
    const b = hyperbola([-3e7, 6e6, 0], [-2500, 0, 0], mu)!;
    expect(b.dt).toBeCloseTo(-a.dt, 3);
    expect(b.rp).toBeCloseTo(a.rp, 3);
    expect(norm(a.before)).toBeCloseTo(a.w, 6);
  });

  it('a burn into orbit about a moon is the difference of speeds at the lowest point', () => {
    const [mu, r, ra] = [9e12, 3e6, 1.2e7];
    expect(insertionDv(2000, mu, r, ra)).toBeCloseTo(Math.sqrt(4e6 + (2 * mu) / r) - Math.sqrt(mu * (2 / r - 2 / (r + ra))), 6);
  });
});
