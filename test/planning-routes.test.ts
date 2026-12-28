import { beforeAll, describe, expect, it } from 'vitest';
import type { ChebyshevEphemeris } from '../src/physics/chebyshev-ephemeris';
import { J2000_BODIES } from '../src/physics/solar-system';
import type { Ephemeris } from '../src/physics/types';
import { findBody, minFlybyAltitude, utcToTdb } from '../src/planning/bodies';
import { evaluateChain, optimizeChain, type LegSpec } from '../src/planning/flyby';
import { keplerPropagate, norm } from '../src/planning/kepler';
import { meet, searchRoutes, type Route, type RoutePlanet } from '../src/planning/routes';
import { realEphemeris } from './helpers/real-world';

const DAY = 86400;
const AU = 1.495978707e11;
const MU = 1.32712440018e20;
/** Mean distance, AU, and eccentricity (published). */
const ORBITS: Record<string, [number, number]> = { mercury: [0.3871, 0.2056], venus: [0.7233, 0.0068], earth: [1, 0.0167], mars: [1.5237, 0.0934], jupiter: [5.2026, 0.0484], saturn: [9.5549, 0.0539] };
const planets: RoutePlanet[] = Object.entries(ORBITS).map(([id, [a, e]]) => {
  const b = J2000_BODIES[findBody(J2000_BODIES, id)];
  return { id, a: a * AU, e, gm: b.gm, minRadius: b.referenceRadius + minFlybyAltitude(b) };
});
const ratios = ['1:1', '2:1', '3:1', '3:2', '4:3', '1:2', '2:3', '3:4'].map((s) => ({ m: Number(s[0]), n: Number(s[2]) }));
const routes = (from: string, to: string, kms: number, maxFlybys: number) => searchRoutes(planets, { from, to, maxVInf: kms * 1e3, maxFlybys, ratios, mu: MU });
const named = (all: Route[], stops: string) => all.find((r) => r.stops.join(' ') === stops);
const GALILEO = 'earth venus earth earth jupiter';
const legsOf = (r: Route): LegSpec[] => r.legs.map((l) => (l.resonance ? { resonance: l.resonance, crank: l.crank } : { revs: l.revs }));

describe('suggested routes', () => {
  it('an orbit meets another planet where and when the flown path does', () => {
    const a = AU, b = 0.7233 * AU;
    for (const [w, angle] of [[4e3, 2.4], [4e3, -2.4], [6e3, -1.9], [5e3, 3]]) {
      const v = [w * Math.sin(angle), Math.sqrt(MU / a) + w * Math.cos(angle), 0];
      for (const m of meet(a, w, angle, b, MU)!) {
        const s = keplerPropagate([a, 0, 0], v, m.tof, MU);
        expect(norm(s.r) / b).toBeCloseTo(1, 6);
        expect(Math.cos(m.sweep)).toBeCloseTo(s.r[0] / b, 5);
        expect(Math.sin(m.sweep)).toBeCloseTo(s.r[1] / b, 5);
        const vb = Math.sqrt(MU / b);
        expect(m.w).toBeCloseTo(norm([s.v[0] + (vb * s.r[1]) / b, s.v[1] - (vb * s.r[0]) / b, 0]), 1);
        expect(m.tof).toBeLessThan(m.period);
      }
    }
    // An orbit that stays outside Venus's.
    expect(meet(a, 2e3, 0.5, b, MU)).toBeNull();
  });

  it('finds Galileo\'s Earth, Venus, Earth, Earth, Jupiter below 4 km/s, first of all, and no direct flight there', () => {
    const all = routes('earth', 'jupiter', 4, 3);
    const g = named(all, GALILEO)!;
    expect(all[0]).toBe(g);
    // (Galileo left at 3.9 km/s and came back to the Earth after two years.)
    expect(g.vInf[0]).toBeLessThanOrEqual(4e3);
    expect(g.vInf[0]).toBeGreaterThan(2.5e3);
    expect(g.legs[2].resonance).toEqual({ m: 2, n: 1 });
    expect(g.vInf[2]).toBe(g.vInf[3]);
    // (Its two passes of the Earth were at 8.9 km/s.)
    expect(Math.abs(g.vInf[2] / 1e3 - 8.9)).toBeLessThan(1);
    expect(named(all, 'earth jupiter')).toBeUndefined();
    for (const r of all) expect(r.vInf[0]).toBeLessThanOrEqual(4e3);
  });

  it('a direct flight to Jupiter takes 8.8 km/s, the Hohmann transfer\'s', () => {
    expect(named(routes('earth', 'jupiter', 8.7, 0), 'earth jupiter')).toBeUndefined();
    // By hand: 29.785 (sqrt(2 * 5.2026 / 6.2026) - 1) = 8.79 km/s; at Jupiter 13.058 (1 - sqrt(2 / 6.2026)) = 5.64.
    const [direct] = routes('earth', 'jupiter', 9, 0);
    expect(direct.stops).toEqual(['earth', 'jupiter']);
    expect(direct.vInf[0] / 1e3).toBeCloseTo(8.8, 0);
    expect(direct.vInf[1] / 1e3).toBeCloseTo(5.7, 0);
  });

  it('is the same every time, in order, within the limits asked for', () => {
    const all = routes('earth', 'saturn', 4.5, 3);
    expect(routes('earth', 'saturn', 4.5, 3)).toEqual(all);
    expect(all.length).toBeGreaterThan(0);
    expect(all.map((r) => r.cost)).toEqual(all.map((r) => r.cost).sort((a, b) => a - b));
    for (const r of all) {
      expect(r.stops.length).toBeLessThanOrEqual(5);
      expect(r.legs).toHaveLength(r.stops.length - 1);
      expect(r.time).toBeCloseTo(r.legs.reduce((t, l) => t + l.tof, 0), 0);
    }
  });

  it('a route is flown for free, high enough, by the chain\'s own evaluation, with planets on circles', () => {
    const sun = findBody(J2000_BODIES, 'sun');
    let checked = 0;
    for (const r of [...routes('earth', 'jupiter', 4, 3), ...routes('earth', 'mercury', 4, 3)]) {
      // Where each planet has to be: where the route first meets it.
      const place = new Map<number, number>();
      const times = [0];
      let lon = 0;
      r.stops.forEach((id, i) => {
        if (i > 0) {
          times.push(times[i - 1] + r.legs[i - 1].tof);
          lon += r.legs[i - 1].sweep;
        }
        const p = planets.find((q) => q.id === id)!;
        const b = findBody(J2000_BODIES, id);
        if (i > 0 && r.legs[i - 1].resonance) lon = place.get(b)! + Math.sqrt(MU / p.a ** 3) * times[i];
        if (!place.has(b)) place.set(b, lon - Math.sqrt(MU / p.a ** 3) * times[i]);
      });
      const circles = {
        gm: J2000_BODIES.map((b, i) => (i === sun ? MU : b.gm)),
        bodyState(b: number, t: number, out: Float64Array) {
          out.fill(0);
          const p = planets.find((q) => q.id === J2000_BODIES[b].id);
          if (!p) return out;
          const n = Math.sqrt(MU / p.a ** 3);
          const f = place.get(b)! + n * t;
          out.set([p.a * Math.cos(f), p.a * Math.sin(f), 0, -p.a * n * Math.sin(f), p.a * n * Math.cos(f), 0]);
          return out;
        },
      } as unknown as Ephemeris;
      const c = evaluateChain(circles, J2000_BODIES, r.stops, times, { legs: legsOf(r) });
      const what = r.stops.join(' ');
      expect(c.ok, what).toBe(true);
      expect(Math.sqrt(c.c3) - r.vInf[0], what).toBeCloseTo(0, -1);
      expect(c.arrivalVInf - r.vInf[r.vInf.length - 1], what).toBeCloseTo(0, -1);
      for (const f of c.flybys) {
        expect(f.periapsisDv, what).toBeLessThan(10);
        expect(f.rpPowered / f.minRadius, what).toBeGreaterThan(0.99);
      }
      checked++;
    }
    expect(checked).toBeGreaterThan(6);
  });
});

describe.skipIf(!realEphemeris)('suggested routes, on real dates', () => {
  let ephem: ChebyshevEphemeris;
  beforeAll(() => {
    ephem = realEphemeris!;
    ephem.ensure(utcToTdb(2029, 1, 1), utcToTdb(2042, 1, 1));
  }, 600_000);

  it('the first Earth to Jupiter route has dates near its estimate, and costs far less than going there directly', () => {
    const search = (r: Route) => optimizeChain(ephem, J2000_BODIES, r.stops, {
      tof: true, samples: 4000, starts: 8,
      windows: [{ start: utcToTdb(2029, 6, 1), end: utcToTdb(2030, 6, 1) }, ...r.legs.map(({ tof, resonance }) => ({ start: resonance ? tof : Math.max(5 * DAY, tof - 200 * DAY), end: resonance ? tof : tof + 200 * DAY }))],
    }, { legs: legsOf(r) }).result;
    const [first] = routes('earth', 'jupiter', 4, 3);
    const real = search(first);
    expect(real.ok).toBe(true);
    expect(real.flybys.every((f) => !f.poweredBelowMin)).toBe(true);
    expect(real.totalDv).toBeLessThan(4300);
    expect(Math.sqrt(real.c3)).toBeLessThan(first.vInf[0] + 1.3e3);
    const direct = search(routes('earth', 'jupiter', 9, 0)[0]);
    expect(direct.totalDv).toBeGreaterThan(real.totalDv + 1500);
  }, 120_000);
});
