/** A tour made up step by step on the Tisserand graph (planning/explore.ts), about the Sun and in a made-up system. */
import { describe, expect, it } from 'vitest';
import { KESSA, madeUp, twoBody } from './helpers/made-up-system';
import { J2000_BODIES } from '../src/physics/solar-system';
import { flightTimes, searchChainDates } from '../src/planning/chain-search';
import { dropBadResonances } from '../src/planning/chain-grid';
import { comeBack, flightOf, goals, goOn, hereOf, leaveOn, lineOf, reachOfPass, routeOf, slowest, THERE, type Place, type Step, type Tour } from '../src/planning/explore';
import type { LegSpec } from '../src/planning/flyby';
import { maxTurn } from '../src/planning/flyby';
import { meet } from '../src/planning/routes';
import { memberOf, systemOf, type System } from '../src/planning/system';
import { circular, curve, orbitAt, orbitMeeting, orbitPeriod, pumpAt, vInfAt, type Ratio } from '../src/planning/tisserand';

const DAY = 86400;
const placesOf = (s: System): Place[] => s.members.filter((m) => m.flat && m.useful).map(({ id, orbit, gm, minRadius }) => ({ id, a: (orbit.rp + orbit.ra) / 2, gm, minRadius }));
const RATIOS: Ratio[] = [[1, 1], [2, 1], [3, 1], [3, 2], [4, 3], [1, 2], [2, 3], [3, 4], [4, 5]].map(([m, n]) => ({ m, n }));
const taken = (s: Step | { why: string }): Step => {
  if ('why' in s) throw new Error(`refused: ${JSON.stringify(s)}`);
  return s;
};
const grow = (t: Tour, s: Step): Tour => ({ ...t, steps: [...t.steps, s] });

const kessa = madeUp(KESSA);
const systems: [string, System][] = [['the Sun', systemOf(J2000_BODIES)], ['Jupiter', systemOf(J2000_BODIES, 'jupiter')], ['a made-up star', systemOf(kessa)], ['a made-up giant', systemOf(kessa, 'brenn')]];

describe.each(systems)('exploring about %s', (_, sys) => {
  const mu = sys.center.gm;
  const all = placesOf(sys);
  const place = (id: string) => all.find((p) => p.id === id)!;
  const speed = (p: Place) => Math.sqrt(mu / p.a);

  it('begins with a body alone: the slowest ways are Hohmann’s, and any orbit that meets it can be left on', () => {
    for (const from of all) {
      const here = hereOf({ start: from.id, steps: [] }, all, mu);
      expect(here).toMatchObject({ place: from, w: null });
      const ways = slowest(from, all, mu);
      expect(ways.map((x) => x.id)).toEqual(all.filter((p) => p !== from).map((p) => p.id));
      for (const { id, orbit, w } of ways) {
        const s = taken(goOn(here, orbit, place(id), mu));
        const sum = from.a + place(id).a;
        expect(w).toBeCloseTo(Math.abs(Math.sqrt(mu * (2 / from.a - 2 / sum)) - speed(from)), 3);
        expect(s.out).toBe(w);
        expect(flightOf(here, s, all, mu).tof / (Math.PI * Math.sqrt((sum / 2) ** 3 / mu))).toBeCloseTo(1, 6);
      }
      // An orbit that does not come to it, and its own.
      expect(leaveOn(here, { rp: from.a * 1.1, ra: from.a * 2 }, mu)).toEqual({ why: 'misses' });
      expect(leaveOn(here, { rp: from.a, ra: from.a }, mu)).toEqual({ why: 'misses' });
      expect(comeBack(here, { m: 1, n: 1 }, mu)).toEqual({ why: 'misses' });
    }
  });

  it('goes on without an end, each step from the v∞ and direction the last one ended with, no pass over its limit', () => {
    // Many tours by a fixed rule: each time another of what can be had, returns included.
    let steps = 0;
    let returns = 0;
    for (const start of all) for (let k = 0; k < 6; k++) {
      let tour: Tour = { start: start.id, steps: [] };
      const others = all.filter((p) => p !== start);
      const first = others[k % others.length];
      const orbit = orbitMeeting(start.a, speed(start) * (0.12 + 0.05 * k), first.a, speed(first) * 0.2, mu) ?? slowest(start, all, mu).find((x) => x.id === first.id)!.orbit;
      tour = grow(tour, taken(goOn(hereOf(tour, all, mu), orbit, first, mu)));
      for (let i = 0; i < 12; i++) {
        const here = hereOf(tour, all, mu);
        const last = tour.steps[tour.steps.length - 1];
        expect([here.place.id, here.w, here.pump]).toEqual([last.to, last.into, last.pump]);
        const options = [
          ...goals(here, all, mu).filter((g) => g.passes === 1).map((g) => goOn(here, g.orbit, place(g.id), mu)),
          ...RATIOS.map((r) => comeBack(here, r, mu)).filter((s) => !('why' in s)),
        ].map(taken);
        // (It can always go back to where it came from.)
        expect(options.length).toBeGreaterThan(0);
        const s = options[(i * 5 + k) % options.length];
        const { gm, minRadius, a } = here.place;
        expect(s.out).toBe(here.w);
        // The orbit left on meets the body at that v∞, turned no more than one pass can; and the next one as said.
        // (An orbit that only touches a circle may miss it by rounding.)
        const on = (r: number) => ({ rp: Math.min(s.orbit.rp, r), ra: Math.max(s.orbit.ra, r) });
        expect(s.orbit.rp / a).toBeLessThan(1 + 1e-9);
        expect(s.orbit.ra / a).toBeGreaterThan(1 - 1e-9);
        expect(Math.abs(vInfAt(on(a), a, mu)! - here.w!)).toBeLessThan(1e-5 * speed(here.place));
        expect(Math.abs(pumpAt(on(a), a, mu) - here.pump)).toBeLessThanOrEqual(maxTurn(here.w!, gm, minRadius) + 1e-5);
        expect(Math.abs(vInfAt(on(place(s.to).a), place(s.to).a, mu)! - s.into)).toBeLessThan(1e-5 * speed(place(s.to)));
        const f = flightOf(here, s, all, mu);
        expect(f.tof).toBeGreaterThan(0);
        expect(Number.isFinite(f.tof + f.sweep)).toBe(true);
        // The way flown is one whole: every step of it, on the sides it came by.
        const [way] = hereOf(grow(tour, s), all, mu).ways;
        expect(way.flights).toHaveLength(tour.steps.length + 1);
        way.flights.slice(1).forEach((g, j) => { if (way.flights[j].side) expect(g.from).toBe(way.flights[j].side); });
        expect(way.time / way.flights.reduce((x, g) => x + g.tof, 0)).toBeCloseTo(1, 9);
        if (s.ratio) returns++;
        // The next line begins at the point just reached.
        const next = hereOf(grow(tour, s), all, mu);
        const o = orbitAt(circular(next.place.a, mu), next.w!, next.pump, 0, mu)!;
        expect(o.rp / s.orbit.rp).toBeCloseTo(1, 5);
        expect(o.ra / s.orbit.ra).toBeCloseTo(1, 4);
        tour = grow(tour, s);
        steps++;
      }
    }
    expect(steps).toBeGreaterThan(100);
    expect(returns).toBeGreaterThan(5);
  });

  it('a body shown on the line is at the slowest orbit there is to it, by what one pass reaches', () => {
    for (const from of all) for (const to of all) {
      if (from === to) continue;
      const w0 = slowest(from, all, mu).find((x) => x.id === to.id)!.w;
      const tour = grow({ start: from.id, steps: [] }, taken(goOn(hereOf({ start: from.id, steps: [] }, all, mu), orbitMeeting(from.a, w0 * 1.2, to.a, 0.3 * speed(to), mu) ?? slowest(from, all, mu).find((x) => x.id === to.id)!.orbit, to, mu)));
      const here = hereOf(tour, all, mu);
      const one = reachOfPass(here, mu)!;
      const line = lineOf(here.place, here.w!, mu)!;
      const got = goals(here, all, mu);
      for (const b of all) {
        if (b === here.place) continue;
        const speeds = (r: readonly [number, number]) => curve(circular(here.place.a, mu), here.w!, 0, mu, r[0], r[1], 400).map((o) => vInfAt(o, b.a, mu)).filter((v) => v !== null);
        const [near, any] = [speeds(one), speeds(line)];
        const g = got.find((x) => x.id === b.id);
        if (!any.length) continue;
        expect(g, `${from.id} ${to.id} ${b.id}`).toBeDefined();
        if (near.length) expect(g!.passes).toBe(1);
        else if (g!.passes > 1) expect('why' in goOn(here, g!.orbit, b, mu)).toBe(true);
        if (b !== from) expect(g!.w).toBeLessThanOrEqual(Math.min(...(g!.passes === 1 && near.length ? near : any)) * (1 + 1e-3) + 1);
      }
    }
  });
});

describe('exploring', () => {
  const sun = systemOf(J2000_BODIES);
  const mu = sun.center.gm;
  const all = placesOf(sun);
  const place = (id: string) => all.find((p) => p.id === id)!;
  const start: Tour = { start: 'earth', steps: [] };
  const orbit = orbitMeeting(place('earth').a, 3.5e3, place('venus').a, 6e3, mu)!;
  const venus = grow(start, taken(goOn(hereOf(start, all, mu), orbit, place('venus'), mu)));
  const go = (t: Tour, id: string): Tour => { const h = hereOf(t, all, mu); return grow(t, taken(goOn(h, goals(h, all, mu).find((g) => g.id === id)!.orbit, place(id), mu))); };

  it('Earth, Venus, Earth, back at the Earth, and on: with the times of the orbits', () => {
    expect(venus.steps[0].out).toBeCloseTo(3.5e3, 3);
    expect(venus.steps[0].into).toBeCloseTo(6e3, 3);
    const earth = go(venus, 'earth');
    const h = hereOf(earth, all, mu);
    const back = RATIOS.map((r) => comeBack(h, r, mu)).filter((s): s is Step => !('why' in s));
    expect(back.length).toBeGreaterThan(0);
    const again = grow(earth, back[0]);
    const time = flightOf(h, back[0], all, mu).tof;
    expect(time / DAY).toBeCloseTo(back[0].ratio!.m * 365.25, 0);
    expect(orbitPeriod(back[0].orbit, mu) * back[0].ratio!.n).toBeCloseTo(time, -2);
    const on = goals(hereOf(again, all, mu), all, mu).filter((g) => g.passes === 1);
    expect(on.map((g) => g.id)).toContain('venus');
    // Going back is only leaving steps out: from there it is as it was, and another way can be taken.
    const before = { ...again, steps: again.steps.slice(0, 1) };
    expect(hereOf(before, all, mu)).toEqual(hereOf(venus, all, mu));
  });

  it('refuses an orbit at another v∞, and one that takes several passes', () => {
    const h = hereOf(venus, all, mu);
    const other = orbitMeeting(place('venus').a, 9e3, place('earth').a, 9e3, mu)!;
    expect(goOn(h, other, place('earth'), mu)).toMatchObject({ why: 'speed', need: expect.closeTo(9e3, 2) });
    // Mars hardly turns a ship.
    const mars = hereOf(grow(start, taken(goOn(hereOf(start, all, mu), slowest(place('earth'), all, mu).find((x) => x.id === 'mars')!.orbit, place('mars'), mu))), all, mu);
    const one = reachOfPass(mars, mu)!;
    const line = lineOf(place('mars'), mars.w!, mu)!;
    expect(one[0]).toBeGreaterThan(line[0]);
    const far = orbitAt(circular(place('mars').a, mu), mars.w!, line[0] + 0.02, 0, mu)!;
    expect(leaveOn(mars, far, mu)).toMatchObject({ why: 'passes', passes: expect.any(Number) });
  });

  it('flight times and angles are those of the orbit between the two circles', () => {
    const [a, b] = [place('earth').a, place('mars').a];
    for (const angle of [0.6, -0.6, 1.1, -1.1]) {
      const w = 6e3;
      const both = meet(a, w, angle, b, mu)!;
      const o = orbitAt(circular(a, mu), w, Math.abs(angle), 0, mu)!;
      // (As if it came by the Earth on that side; Mars was not passed yet.)
      const side = angle > 0 ? 1 : -1;
      const h = hereOf(start, all, mu);
      const f = flightOf({ ...h, w, pump: Math.abs(angle), ways: [{ ...h.ways[0], flights: [{ tof: 0, revs: 0, sweep: 0, from: side, side, miss: null }] }] }, taken(goOn({ ...h, w, pump: Math.abs(angle) }, o, place('mars'), mu)), all, mu);
      const soonest = both.reduce((x, y) => (x.tof < y.tof ? x : y));
      expect(f.tof / soonest.tof).toBeCloseTo(1, 6);
      expect(f.sweep).toBeCloseTo(soonest.sweep, 6);
      expect([f.miss, f.revs]).toEqual([null, 0]);
    }
  });

  it('a planet passed before is where it has moved on to: the diamonds are where it is met', () => {
    // From Venus back to the Earth at the slowest: it is not there.
    const h = hereOf(venus, all, mu);
    const rate = Math.sqrt(mu / place('earth').a ** 3);
    const there = goals(h, all, mu).filter((g) => g.id === 'earth');
    expect(there.length).toBeGreaterThan(0);
    for (const g of there) {
      expect(g.passes).toBe(1);
      const s = taken(goOn(h, g.orbit, place('earth'), mu));
      const [way] = hereOf(grow(venus, s), all, mu).ways;
      expect(Math.abs(way.flights[1].miss!)).toBeLessThan(THERE);
      // Counted from the launch: the angle gone by is the Earth's own, but for whole turns.
      const turns = (rate * way.time - way.lon) / (2 * Math.PI);
      expect(Math.abs(turns - Math.round(turns)) * 360).toBeLessThan(5.01);
    }
    // Any other orbit can still be taken, and says how far off it is.
    const any = curve(circular(place('venus').a, mu), h.w!, 0, mu, ...reachOfPass(h, mu)!, 60).filter((o) => o.ra >= place('earth').a).map((o) => flightOf(h, taken(goOn(h, o, place('earth'), mu)), all, mu));
    expect(any.some((f) => Math.abs(f.miss!) > 0.2)).toBe(true);
    // A return is always met, and a planet not passed yet may be anywhere.
    expect(flightOf(h, taken(comeBack(h, { m: 1, n: 1 }, mu)), all, mu).miss).toBe(0);
    expect(flightOf(h, taken(goOn(h, goals(h, all, mu).find((g) => g.id === 'mars')!.orbit, place('mars'), mu)), all, mu).miss).toBeNull();
  });

  it('backward orbits, which the graph cannot tell from others, are on no line', () => {
    const p = place('jupiter');
    const w = 1.2 * Math.sqrt(mu / p.a);
    const [lo, hi] = lineOf(p, w, mu)!;
    const flying = (x: number) => Math.sqrt(mu / p.a) + w * Math.cos(x);
    expect(flying(lo)).toBeGreaterThan(0);
    expect(flying(hi)).toBeGreaterThan(0);
    expect(flying(hi + 2e-3)).toBeLessThan(0);
    for (const o of curve(circular(p.a, mu), w, 0, mu, lo, hi, 20)) expect(vInfAt(o, p.a, mu)! / w).toBeCloseTo(1, 5);
  });

  it('becomes a chain that the search for dates takes, returns included, in a made-up system', () => {
    const s = systemOf(kessa, 'brenn');
    const places = placesOf(s), m = s.center.gm;
    const [tavi, ulme] = places;
    let t: Tour = { start: ulme.id, steps: [] };
    t = grow(t, taken(goOn(hereOf(t, places, m), slowest(ulme, places, m)[0].orbit, tavi, m)));
    const h = hereOf(t, places, m);
    const back = RATIOS.map((r) => comeBack(h, r, m)).filter((x): x is Step => !('why' in x));
    const on = (x: Step) => goals(hereOf(grow(t, x), places, m), places, m).find((y) => y.id === ulme.id && y.passes === 1);
    const ret = back.find(on)!;
    const g = on(ret)!;
    t = grow(t, ret);
    t = grow(t, taken(goOn(hereOf(t, places, m), g.orbit, ulme, m)));
    const r = routeOf(t, hereOf(t, places, m));
    expect(r.stops).toEqual(['ulme', 'tavi', 'tavi', 'ulme']);
    expect(r.legs[1]).toMatchObject({ resonance: ret.ratio, revs: 0 });
    const legs = r.legs.map((l): LegSpec => (l.resonance ? { resonance: l.resonance, crank: l.crank } : { type: 'auto' }));
    // The editor keeps the return as one.
    expect(dropBadResonances(r.stops, legs)).toEqual(legs);
    const period = (id: string) => memberOf(s, id)!.period;
    const tof = r.legs.map((l, i) => flightTimes(l.tof, Math.sqrt(period(r.stops[i]) * period(r.stops[i + 1])), 0, s.tick));
    const found = searchChainDates(twoBody(kessa), kessa, r.stops, { from: 0, to: 12 * period('ulme'), tof, range: { from: -10 * s.tick, to: 20000 * s.tick }, cranks: true }, { central: 'brenn', legs });
    expect(found.flyable).toBe(true);
    expect(found.legs[1].resonance).toEqual(ret.ratio);
  });
});
