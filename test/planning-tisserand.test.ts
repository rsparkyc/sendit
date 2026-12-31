import { beforeAll, describe, expect, it } from 'vitest';
import type { ChebyshevEphemeris } from '../src/physics/chebyshev-ephemeris';
import { J2000_BODIES } from '../src/physics/solar-system';
import { findBody, utcToTdb } from '../src/planning/bodies';
import { evaluateChain } from '../src/planning/flyby';
import { cross, keplerPropagate, norm, type Vec3 } from '../src/planning/kepler';
import { arrivalLeast, circular, curve, meetingAt, onePass, orbitAt, orbitMeeting, orbitPeriod, orbitThrough, passesNeeded, progradePumps, pumpAt, resonancePumps, vInfAt } from '../src/planning/tisserand';
import { realEphemeris } from './helpers/real-world';

const DAY = 86400;
const DEG = 180 / Math.PI;
const AU = 1.495978707e11;
const MU = 1.32712440018e20;
/** Mean distances from the Sun, AU (published). */
const [MERCURY, VENUS, EARTH] = [0.387098, 0.723332, 1].map((a) => a * AU);
const GM_VENUS = 3.24859e14;

describe('Tisserand graph, against values worked out apart from it', () => {
  it('Hohmann transfers by hand: Venus to Mercury 5.78 and 6.77 km/s, Earth to Venus 2.50 and 2.71', () => {
    // With the Earth's speed of 29.785 km/s, v = 29.785 sqrt(2/r - 1/a), r and a in AU. Venus to Mercury, a = 0.555215:
    // 29.238 at Venus (which does 35.021), 54.642 at Mercury (47.873). Earth to Venus, a = 0.861666: 27.289 and 37.727.
    for (const [from, to, w1, w2] of [[VENUS, MERCURY, 5.779, 6.769], [EARTH, VENUS, 2.495, 2.707]] as const) {
      // Straight against the planet's motion: pump 180 degrees.
      const o = orbitAt(circular(from, MU), w1 * 1e3, Math.PI, 0, MU)!;
      expect(o.ra / from).toBeCloseTo(1, 6);
      expect(o.rp / to).toBeCloseTo(1, 3);
      expect(arrivalLeast({ rp: to, ra: from }, { rp: to, ra: to }, MU)!.least / 1e3).toBeCloseTo(w2, 2);
    }
  });

  it('every orbit of a curve has the same Tisserand parameter, whatever its tilt', () => {
    // T = aP/a + 2 sqrt((a/aP)(1 - e^2)) cos i = 3 - (v∞/vP)^2, which knows nothing of pump and crank.
    const at = circular(VENUS, MU);
    const vP = norm(at.v);
    for (const w of [3e3, 6e3, 11e3]) for (const crank of [0, 1, 2.5, -1.2]) for (const p of curve(at, w, crank, MU)) {
      const a = (p.rp + p.ra) / 2;
      const e = (p.ra - p.rp) / (p.ra + p.rp);
      // The tilt, from the velocity's own angular momentum.
      const [c, s] = [w * Math.cos(p.pump), w * Math.sin(p.pump)];
      const h = cross(at.r, [s * Math.cos(crank), vP + c, s * Math.sin(crank)]);
      const T = VENUS / a + 2 * Math.sqrt((a / VENUS) * (1 - e * e)) * (h[2] / norm(h));
      expect(T).toBeCloseTo(3 - (w / vP) ** 2, 6);
    }
  });

  it('periapsis, apoapsis and period are those of the flown path', () => {
    const r: Vec3 = [VENUS, 0, 0];
    const v: Vec3 = [4e3, 31e3, 2e3];
    const o = orbitThrough(r, v, MU)!;
    const T = orbitPeriod(o, MU);
    let [lo, hi] = [Infinity, 0];
    for (let i = 0; i < 4000; i++) {
      const d = norm(keplerPropagate(r, v, (T * i) / 4000, MU).r);
      [lo, hi] = [Math.min(lo, d), Math.max(hi, d)];
    }
    expect(lo / o.rp).toBeCloseTo(1, 5);
    expect(hi / o.ra).toBeCloseTo(1, 5);
    expect(norm(keplerPropagate(r, v, T, MU).r) / VENUS).toBeCloseTo(1, 6);
    expect(orbitThrough(r, [0, 60e3, 0], MU)).toBeNull();
  });

  it('returns: Mariner 10 flew two Mercury years (175.9 days) an orbit; a Venus 3:4 orbit takes 168.5 days', () => {
    const [m10] = resonancePumps(circular(MERCURY, MU), 10e3, MU, [{ m: 2, n: 1 }]);
    expect(orbitPeriod(orbitAt(circular(MERCURY, MU), 10e3, m10.pump, 0, MU)!, MU) / DAY).toBeCloseTo(2 * 87.969, 0);
    const at = circular(VENUS, MU);
    const [r34] = resonancePumps(at, 6e3, MU, [{ m: 3, n: 4 }]);
    const o = orbitAt(at, 6e3, r34.pump, 0, MU)!;
    expect(orbitPeriod(o, MU) / DAY).toBeCloseTo((3 / 4) * 224.701, 0);
    // The crank does not change the period.
    expect(orbitPeriod(orbitAt(at, 6e3, r34.pump, 2, MU)!, MU)).toBeCloseTo(orbitPeriod(o, MU), 0);
    // Too slow for it: a 3:4 orbit from Venus needs at least 35.02 - 31.13 km/s against it.
    expect(resonancePumps(at, 3.7e3, MU, [{ m: 3, n: 4 }])).toEqual([]);
    expect(resonancePumps(at, 4.1e3, MU, [{ m: 3, n: 4 }])).toHaveLength(1);
  });

  it('one pass of Venus at 5.78 km/s, no lower than 250 km, turns by 74.7 degrees at most', () => {
    // e = 1 + 6301.8 km * 5.78^2 / 324859 = 1.6481; 2 asin(1/e) = 74.7 degrees.
    const rMin = 6301.8e3;
    const [lo, hi] = onePass(5.78e3, 90 / DEG, GM_VENUS, rMin).map((x) => x * DEG);
    expect(hi - 90).toBeCloseTo(74.7, 1);
    expect(90 - lo).toBeCloseTo(74.7, 1);
    expect(onePass(5.78e3, 150 / DEG, GM_VENUS, rMin)[1]).toBe(Math.PI);
    expect([10, 74, 76, 149, 151].map((d) => passesNeeded(5.78e3, 0, d / DEG, GM_VENUS, rMin))).toEqual([1, 1, 2, 2, 3]);
  });

  it('where two planets\' curves cross, the orbit meets both at their v∞', () => {
    // The Hohmann orbit is where they touch; a little faster at both, they cross.
    const { rp, ra } = orbitMeeting(VENUS, 6.5e3, MERCURY, 7.5e3, MU)!;
    // Speeds from energy and angular momentum there, apart from the module.
    const [a, h] = [(rp + ra) / 2, Math.sqrt((2 * MU * rp * ra) / (rp + ra))];
    for (const [d, w] of [[VENUS, 6.5e3], [MERCURY, 7.5e3]]) {
      const across = h / d;
      const along2 = MU * (2 / d - 1 / a) - across * across;
      expect(Math.sqrt(along2 + (across - Math.sqrt(MU / d)) ** 2)).toBeCloseTo(w, 0);
    }
    expect(orbitMeeting(MERCURY, 7.5e3, VENUS, 6.5e3, MU)!.rp / rp).toBeCloseTo(1, 9);
    expect(orbitMeeting(VENUS, 3e3, MERCURY, 7e3, MU)).toBeNull();
  });

  it('v∞ at a planet from the orbit alone is that of the line the orbit is on, and so is its direction', () => {
    for (const w of [3e3, 6e3, 9e3]) for (const o of curve(circular(VENUS, MU), w, 0, MU, 0.2, 3, 7)) {
      expect(vInfAt(o, VENUS, MU)! / w).toBeCloseTo(1, 6);
      expect(pumpAt(o, VENUS, MU)).toBeCloseTo(o.pump, 5);
    }
    expect(vInfAt({ rp: 0.8 * AU, ra: AU }, VENUS, MU)).toBeNull();
  });

  it('pump angles of closed orbits that go around as the planet does: from an escape to a fall into the Sun', () => {
    const at = circular(VENUS, MU), vP = at.v[1];
    const across = (w: number, pump: number) => vP + w * Math.cos(pump);
    for (const k of [0.2, 0.5, 0.9, 1.2, 1.5, 1.72]) {
      const w = k * vP, [lo, hi] = progradePumps(vP, w)!;
      expect(lo).toBeLessThan(hi);
      expect(orbitAt(at, w, lo + 1e-4, 0, MU)).not.toBeNull();
      if (lo > 0) expect(orbitAt(at, w, lo - 1e-4, 0, MU)).toBeNull();
      expect(across(w, hi - 1e-4)).toBeGreaterThan(0);
      if (k > 1) expect(across(w, hi + 1e-4)).toBeLessThan(0);
      else expect(hi).toBe(Math.PI);
    }
    expect(progradePumps(vP, 1.74 * vP)).toBeNull();
  });

  it('an eccentric planet is slowest to meet where it moves most like the spacecraft', () => {
    // Mercury: 0.3075 to 0.4667 AU, 58.98 km/s at perihelion and 38.86 at aphelion. An orbit from there to Venus does
    // 29.785 sqrt(2/0.3075 - 1/0.5154) = 63.61 at perihelion, 4.63 more; one from 0.4667 does 48.05 there, 9.19 more.
    const mercury = { rp: 0.3075 * AU, ra: 0.4667 * AU };
    const a = arrivalLeast({ rp: mercury.rp, ra: VENUS }, mercury, MU)!;
    expect(a.near! / 1e3).toBeCloseTo(4.63, 1);
    expect(a.least).toBeLessThanOrEqual(a.near!);
    const b = arrivalLeast({ rp: mercury.ra, ra: VENUS }, mercury, MU)!;
    expect(b.far! / 1e3).toBeCloseTo(9.19, 1);
    expect(b.near).toBeNull();
    expect(arrivalLeast({ rp: 0.5 * AU, ra: VENUS }, mercury, MU)).toBeNull();
  });
});

describe.skipIf(!realEphemeris)('Tisserand graph, against real transfers', () => {
  let ephem: ChebyshevEphemeris;
  const T0 = utcToTdb(2026, 1, 1);
  beforeAll(() => {
    ephem = realEphemeris!;
    ephem.ensure(T0, T0 + 3500 * DAY);
  }, 600_000);
  const at = (s: readonly number[]) => ({ r: s.slice(0, 3), v: s.slice(3, 6) });

  it('no Lambert leg between real planets arrives slower than its orbit is said to allow', () => {
    const mu = ephem.gm[findBody(J2000_BODIES, 'sun')];
    for (const [a, b] of [['venus', 'mercury'], ['earth', 'venus'], ['venus', 'earth'], ['earth', 'mars']]) {
      let n = 0;
      let close = 0;
      for (let d = 0; d < 2400; d += 37) for (let f = 40; f < 330; f += 17) {
        const r = evaluateChain(ephem, J2000_BODIES, [a, b], [T0 + d * DAY, T0 + (d + f) * DAY]);
        const o = r.ok && r.c3 < 81e6 ? orbitThrough(r.states[0].slice(0, 3), r.legs[0].v1, mu) : null;
        if (!o) continue;
        const p = at(r.states[1]);
        const least = arrivalLeast(o, orbitThrough(p.r, p.v, mu)!, mu);
        // (To rounding, and the planet's pull by the others.)
        expect(least, `${a} ${b} ${d} ${f}`).not.toBeNull();
        expect(r.arrivalVInf).toBeGreaterThan(0.999 * least!.least);
        n++;
        if (r.arrivalVInf < least!.least + 1e3) close++;
      }
      expect(n).toBeGreaterThan(20);
      // And it is no empty promise: some come within 1 km/s.
      expect(close, `${a} ${b}`).toBeGreaterThan(2);
    }
  });

  it('a return on the map is the leg the chain flies there, with the turn and altitude the map gives', () => {
    const mu = ephem.gm[findBody(J2000_BODIES, 'sun')];
    const times = [utcToTdb(2026, 10, 1), utcToTdb(2027, 3, 22), utcToTdb(2027, 6, 20)];
    const one = evaluateChain(ephem, J2000_BODIES, ['earth', 'venus', 'mercury'], times);
    const f = one.flybys[0];
    const venus = at(one.states[1]);
    const muV = ephem.gm[findBody(J2000_BODIES, 'venus')];
    const { w, pump, crank } = meetingAt(venus, f.vInfIn);
    // The leg flown in is on the curve, at the pump angle it arrives with.
    const [inbound, there] = [orbitThrough(one.states[0].slice(0, 3), one.legs[0].v1, mu)!, orbitAt(venus, w, pump, crank, mu)!];
    expect(there.rp / inbound.rp).toBeCloseTo(1, 6);
    expect(there.ra / inbound.ra).toBeCloseTo(1, 6);
    const marks = resonancePumps(venus, w, mu, [{ m: 1, n: 1 }, { m: 2, n: 3 }, { m: 3, n: 4 }, { m: 3, n: 1 }]);
    expect(marks).toHaveLength(4);
    const passes = marks.map((q) => {
      const r = evaluateChain(ephem, J2000_BODIES, ['earth', 'venus', 'venus'], [times[0], times[1], times[1] + 225 * q.m * DAY], { legs: [{}, { resonance: { m: q.m, n: q.n }, crank }] });
      const [flown, mark] = [orbitThrough(r.states[1].slice(0, 3), r.legs[1].v1, mu)!, orbitAt(venus, w, q.pump, crank, mu)!];
      // (The return is solved for the real date, some hours from whole periods.)
      expect(flown.rp / mark.rp).toBeCloseTo(1, 2);
      expect(flown.ra / mark.ra).toBeCloseTo(1, 2);
      expect(Math.abs(r.flybys[0].turnAngle - Math.abs(q.pump - pump)) * DEG).toBeLessThan(0.5);
      const n = passesNeeded(w, pump, q.pump, muV, f.minRadius);
      expect(r.flybys[0].ballisticBelowMin).toBe(n > 1);
      return n;
    });
    // One of each kind at least.
    expect(Math.min(...passes)).toBe(1);
    expect(Math.max(...passes)).toBeGreaterThan(1);
  });
});
