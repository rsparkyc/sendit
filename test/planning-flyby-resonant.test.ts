import { beforeAll, describe, expect, it } from 'vitest';
import type { ChebyshevEphemeris } from '../src/physics/chebyshev-ephemeris';
import { realEphemeris } from './helpers/real-world';
import { J2000_BODIES } from '../src/physics/solar-system';
import { findBody, tdbToIso, utcToTdb } from '../src/planning/bodies';
import { evaluateChain, optimizeChain, type LegSpec } from '../src/planning/flyby';
import { keplerPropagate } from '../src/planning/kepler';

const DAY = 86400;
const DEG = 180 / Math.PI;
let ephem: ChebyshevEphemeris;

// Mariner 10 (as in planning-flyby.test.ts).
const M10 = ['earth', 'venus', 'mercury'];
const M10_TIMES = [utcToTdb(1973, 11, 3 + 17.75 / 24), utcToTdb(1974, 2, 5 + 17 / 24), utcToTdb(1974, 3, 29 + 20.8 / 24)];
// Galileo's VEEGA (NASA NSSDCA 1989-084B): launch 1989-10-18, Venus 1990-02-10,
// Earth 1990-12-08 and again 1992-12-08 after a two-year (2:1 resonant) orbit.
const GALILEO = ['earth', 'venus', 'earth', 'earth'];
const GALILEO_TIMES = [utcToTdb(1989, 10, 18.7), utcToTdb(1990, 2, 10.2), utcToTdb(1990, 12, 8.85), utcToTdb(1992, 12, 8.65)];

const helio = (body: string, t: number): number[] => {
  const s = new Float64Array(6);
  const c = new Float64Array(6);
  ephem.bodyState(findBody(J2000_BODIES, body), t, s);
  ephem.bodyState(findBody(J2000_BODIES, 'sun'), t, c);
  return Array.from(s, (x, k) => x - c[k]);
};
const dist = (a: ArrayLike<number>, b: ArrayLike<number>) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

beforeAll(() => {
  if (!realEphemeris) return;
  ephem = realEphemeris;
  ephem.ensure(utcToTdb(1973, 1, 1), 0);
}, 600000);

describe.skipIf(!realEphemeris)('flyby chain: multi-revolution and resonant legs', () => {
  it('default leg settings (0 revs, auto) give exactly the old totals', () => {
    const old = evaluateChain(ephem, J2000_BODIES, M10, M10_TIMES);
    const legs: LegSpec[] = [{ type: 'auto', revs: 0, branch: 'best' }, { type: 'auto', revs: 0, branch: 'left' }];
    const now = evaluateChain(ephem, J2000_BODIES, M10, M10_TIMES, { legs });
    expect(now.totalDv).toBe(old.totalDv);
    expect(now.cost).toBe(old.cost);
    expect(now.legs.map((l) => l.v1)).toEqual(old.legs.map((l) => l.v1));
    expect(now.times).toEqual(M10_TIMES);
    for (const l of now.legs) expect([l.revs, l.branch, l.resonant]).toEqual([0, 'zero', null]);
  }, 60000);

  it('one-revolution legs: both branches reach the target after one full turn plus the transfer angle', () => {
    // Earth -> Mars over 3.2 years: room for a 1-rev arc.
    const seq = ['earth', 'mars'];
    const times = [utcToTdb(2026, 1, 1), utcToTdb(2029, 3, 15)];
    const ends = times.map((t, i) => helio(seq[i], t));
    const costs: Record<string, number> = {};
    for (const branch of ['left', 'right'] as const) {
      const r = evaluateChain(ephem, J2000_BODIES, seq, times, { legs: [{ revs: 1, branch }] });
      const l = r.legs[0];
      expect(r.ok).toBe(true);
      expect([l.revs, l.branch]).toEqual([1, branch]);
      // Round trip: propagate the departure state over the flight time and land on Mars.
      const p = keplerPropagate(ends[0].slice(0, 3), l.v1, times[1] - times[0], ephem.gm[findBody(J2000_BODIES, 'sun')]);
      expect(dist(p.r, ends[1])).toBeLessThan(1e3);
      expect(dist(p.v, l.v2)).toBeLessThan(1e-3);
      costs[branch] = r.cost;
    }
    expect(costs.left).not.toBe(costs.right);
    const best = evaluateChain(ephem, J2000_BODIES, seq, times, { legs: [{ revs: 1, branch: 'best' }] });
    expect(best.cost).toBe(Math.min(costs.left, costs.right));
    // Too short for 3 revolutions: the leg fails with a reason.
    const bad = evaluateChain(ephem, J2000_BODIES, seq, times, { legs: [{ revs: 3, branch: 'left' }] });
    expect(bad.ok).toBe(false);
    expect(bad.legs[0].note).toMatch(/too short/);
  }, 60000);

  it('Galileo VEEGA: the 2:1 Earth-Earth return lands two years later where Earth is, at the flown dates', () => {
    let best: ReturnType<typeof evaluateChain> | null = null;
    for (let c = -180; c < 180; c += 5) {
      const r = evaluateChain(ephem, J2000_BODIES, GALILEO, GALILEO_TIMES, { legs: [undefined, undefined, { resonance: { m: 2, n: 1 }, crank: c / DEG }] });
      if (!best || r.flybys[1].periapsisDv + r.flybys[1].turnAngle < best.flybys[1].periapsisDv + best.flybys[1].turnAngle) best = r;
    }
    const r = best!;
    const leg = r.legs[2];
    const res = leg.resonant!;
    const e1 = r.flybys[1];
    
    console.log(`Galileo 2:1: return ${tdbToIso(r.times[3])} (flown 1992-12-08), v∞ ${(res.vInf / 1e3).toFixed(3)} km/s, pump ${(res.pump * DEG).toFixed(2)}°, crank ${(res.crank * DEG).toFixed(0)}°, Earth period ${(res.bodyPeriod / DAY).toFixed(3)} d, sc period ${(res.scPeriod / DAY).toFixed(2)} d, return error ${(res.returnError / 1e3).toFixed(0)} km; E1 turn ${(e1.turnAngle * DEG).toFixed(1)}° alt ${((e1.rpPowered - e1.radius) / 1e3).toFixed(0)} km; E2 v∞ in ${(r.arrivalVInf / 1e3).toFixed(3)}`);
    expect(r.ok).toBe(true);
    // The solved return date is the flown one to within a couple of days.
    expect(Math.abs(r.times[3] - GALILEO_TIMES[3]) / DAY).toBeLessThan(2);
    // About two Earth years; the spacecraft makes one revolution of two years.
    expect(Math.abs(r.times[3] - r.times[2] - 2 * res.bodyPeriod) / DAY).toBeLessThan(2);
    expect(res.scPeriod).toBeCloseTo(r.times[3] - r.times[2], 3);
    // Galileo's Earth-1 v∞ was about 8.9 km/s.
    expect(res.vInf).toBeGreaterThan(8.0e3);
    expect(res.vInf).toBeLessThan(9.8e3);
    // Spacecraft and Earth coincide after the two years (small leftover, about 9,000 km: Earth's real orbit is not a fixed ellipse).
    expect(res.returnError).toBeLessThan(50e6);
    // |v∞| is held: the return comes back at the same speed (within what the leftover allows).
    expect(Math.abs(r.arrivalVInf - res.vInf)).toBeLessThan(0.02 * res.vInf);
    // E1 needs no speed change; a crank exists that keeps the flyby clear of the surface.
    expect(Math.abs(e1.mismatch)).toBeLessThan(1e-6 * res.vInf);
    expect(e1.poweredBelowSurface).toBe(false);
  }, 120000);

  it('2:1 geometry in two-body terms: after two body periods the spacecraft is back at the start', () => {
    for (const crank of [0, 1, -2]) {
      const r = evaluateChain(ephem, J2000_BODIES, GALILEO, GALILEO_TIMES, { legs: [undefined, undefined, { resonance: { m: 2, n: 1 }, crank }] });
      const leg = r.legs[2];
      const res = leg.resonant!;
      const mu = ephem.gm[findBody(J2000_BODIES, 'sun')];
      const s0 = r.states[2];
      const back = keplerPropagate(s0.slice(0, 3), leg.v1, res.scPeriod, mu);
      expect(dist(back.r, s0)).toBeLessThan(1e3);
      // Earth (two-body, osculating) is back there after two of its periods too.
      const earth = keplerPropagate(s0.slice(0, 3), s0.slice(3, 6), 2 * res.bodyPeriod, mu);
      expect(dist(earth.r, s0)).toBeLessThan(1e3);
      expect(Math.abs(res.crank - crank)).toBeLessThan(1e-12);
      // |v∞ out| = |v∞ in| at the start, whatever the crank.
      expect(Math.hypot(leg.v1[0] - s0[3], leg.v1[1] - s0[4], leg.v1[2] - s0[5])).toBeCloseTo(res.vInf, 6);
    }
    // 1:1 at Galileo's v∞ is reachable too (same period, pump about 90 degrees off the velocity).
    const one = evaluateChain(ephem, J2000_BODIES, GALILEO, GALILEO_TIMES, { legs: [undefined, undefined, { resonance: { m: 1, n: 1 }, crank: 0 }] });
    expect(one.ok).toBe(true);
    expect(Math.abs(one.times[3] - one.times[2] - one.legs[2].resonant!.bodyPeriod) / DAY).toBeLessThan(2);
  }, 60000);

  it('half-revolution return lands on the far side half a period later, north or south', () => {
    const zs: number[] = [];
    for (const crank of [1, -1]) {
      const r = evaluateChain(ephem, J2000_BODIES, GALILEO, GALILEO_TIMES, { legs: [undefined, undefined, { resonance: 'half', crank }] });
      const leg = r.legs[2];
      const res = leg.resonant!;
      expect(r.ok).toBe(true);
      const s0 = r.states[2];
      const s1 = r.states[3];
      const tof = r.times[3] - r.times[2];
      expect(Math.abs(tof - res.bodyPeriod / 2) / DAY).toBeLessThan(5);
      const mu = ephem.gm[findBody(J2000_BODIES, 'sun')];
      const p = keplerPropagate(s0.slice(0, 3), leg.v1, tof, mu);
      // Lands opposite the start (through the central body) where Earth is.
      const cos = (p.r[0] * s0[0] + p.r[1] * s0[1] + p.r[2] * s0[2]) / (Math.hypot(p.r[0], p.r[1], p.r[2]) * Math.hypot(s0[0], s0[1], s0[2]));
      expect(cos).toBeLessThan(-1 + 1e-10);
      expect(dist(p.r, s1)).toBeLessThan(res.returnError + 1e3);
      expect(res.returnError).toBeLessThan(0.002 * 1.496e11);
      // |v∞| comes back close to V, not exactly: Earth's speed on the far side differs (eccentric orbit, ~±1.7%).
      expect(Math.abs(r.arrivalVInf - res.vInf)).toBeLessThan(0.05 * res.vInf);
      expect(Math.abs(r.flybys[1].mismatch)).toBeLessThan(1);
      // Out of Earth's orbit plane, on the chosen side at mid-flight.
      const mid = keplerPropagate(s0.slice(0, 3), leg.v1, tof / 2, mu);
      const n = [s0[1] * s0[5] - s0[2] * s0[4], s0[2] * s0[3] - s0[0] * s0[5], s0[0] * s0[4] - s0[1] * s0[3]];
      zs.push(mid.r[0] * n[0] + mid.r[1] * n[1] + mid.r[2] * n[2]);
    }
    expect(zs[0]).toBeGreaterThan(0);
    expect(zs[1]).toBeLessThan(0);
  }, 60000);

  it('resonant legs are refused where they make no sense', () => {
    const r = evaluateChain(ephem, J2000_BODIES, ['earth', 'earth'], [GALILEO_TIMES[2], GALILEO_TIMES[3]], { legs: [{ resonance: { m: 2, n: 1 } }] });
    expect(r.ok).toBe(false);
    expect(r.legs[0].note).toMatch(/incoming leg/);
    const v = evaluateChain(ephem, J2000_BODIES, ['earth', 'venus', 'mars'], [GALILEO_TIMES[0], GALILEO_TIMES[1], GALILEO_TIMES[2]], { legs: [undefined, { resonance: { m: 1, n: 1 } }] });
    expect(v.ok).toBe(false);
    expect(v.legs[1].note).toMatch(/same body|starts from/);
  }, 60000);

  it('date search keeps a resonant return tied to its start date', () => {
    const W = 15 * DAY;
    const opts = { legs: [undefined, undefined, { resonance: { m: 2, n: 1 }, crank: 0 }] };
    const o = optimizeChain(ephem, J2000_BODIES, GALILEO, { windows: GALILEO_TIMES.map((t) => ({ start: t - W, end: t + W })), samples: 300, starts: 2, iterations: 60 }, opts);
    expect(o.result.legs[2].resonant).not.toBeNull();
    expect(o.times).toEqual(o.result.times);
    expect(Math.abs(o.times[3] - o.times[2] - 2 * o.result.legs[2].resonant!.bodyPeriod) / DAY).toBeLessThan(2);
    expect(o.result.cost).toBeLessThanOrEqual(evaluateChain(ephem, J2000_BODIES, GALILEO, GALILEO_TIMES, opts).cost);
  }, 120000);
});
