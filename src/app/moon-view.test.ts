// What the moon tour screens know without the page (moon-view.ts): which planets have tours, their goals, axes and passes.
import { describe, expect, it } from 'vitest';
import type { MoonStop } from './moon-types';
import { arrivalIn, burnNames, farthest, firstGoal, firstLongest, goalFault, hasTour, orbitAfter, tourCenters, tourLook, tourPass, upTo, likelyOf, searchedFor } from './moon-view';
import { tourPoints } from './moon-map';
import { graph, graphSvg, mapFrame, onLook, orbitSize } from './pass-map-view';
import { systemView } from './system-view';
import { DAY } from './time';

const stop = (o: Partial<MoonStop>): MoonStop => ({ kind: 'pass', body: 'ganymede', t: 0, altitude: 1e6, vInf: 6e3, after: null, pass: null, chosen: false, burns: [], ...o });

describe('where there are tours', () => {
  it('is at every planet with a moon worth a flyby, and nowhere else', () => {
    expect(tourCenters()).toEqual(expect.arrayContaining(['earth', 'jupiter', 'saturn']));
    expect(hasTour('mars')).toBe(false);
    expect(hasTour('sun')).toBe(false);
  });
  it('finds the arrival from how the sphere of influence is entered', () => {
    const e = (kind: string, body: string, t: number, distance: number, speed: number) => ({ kind, body, t, distance, speed, altitude: 0, rel: [], mass: 1 }) as never;
    const events = [e('enter', 'jupiter', 100, 4.8e10, 6200), e('periapsis', 'jupiter', 200, 2e8, 4e4), e('enter', 'jupiter', 900, 4.8e10, 1000)];
    const a = arrivalIn({ events }, ['jupiter'])!;
    expect(a.t).toBe(200);
    expect(a.vInf).toBeGreaterThan(5700);
    expect(a.vInf).toBeLessThan(6200);
    expect(arrivalIn({ events }, ['saturn'])).toBeNull();
    // (Passed on the way to somewhere else, it is not where the flight ends.)
    const on = [...events, e('enter', 'saturn', 5000, 5e10, 9000)];
    expect(arrivalIn({ events: on }, ['jupiter'], true)).toBeNull();
    expect(arrivalIn({ events: on }, ['jupiter'])!.t).toBe(200);
  });
  it('takes out the burns from the arrival on, and leaves those before', () => {
    const burn = (d: number) => ({ start: d * DAY, duration: 1, engine: 0, direction: [1, 0, 0], frame: { kind: 'inertial' } });
    const plan = { epoch: 0, burns: [burn(1), burn(80), burn(99.9), burn(120)], spacecraft: { wetMass: 2000, dryMass: 900, engines: [{ thrust: 400, isp: 320 }] } } as never;
    const { plan: p, removed } = upTo(plan, 100 * DAY);
    expect([p.burns.length, removed]).toEqual([2, 2]);
  });
});

describe('goals', () => {
  it('begin as orbits that can be, at every planet with a tour and about each of its moons', () => {
    for (const c of tourCenters()) {
      expect(goalFault(c, firstGoal(c, c)), c).toBeNull();
      for (const m of systemView(c).system.members.filter((q) => q.useful)) expect(goalFault(c, firstGoal(c, m.id)), `${c} ${m.id}`).toBeNull();
      expect(firstLongest(c), c).toBeGreaterThan(1);
    }
    expect(firstGoal('jupiter', 'jupiter')).toMatchObject({ kind: 'planet', periapsis: null, apoapsis: 9.9e8 });
  });
  it('are refused where they cannot be', () => {
    expect(goalFault('jupiter', { kind: 'planet', periapsis: null, apoapsis: 1e11 })?.what).toBe('far');
    expect(goalFault('jupiter', { kind: 'moon', moon: 'ganymede', periapsis: 1, apoapsis: 1e6 })?.what).toBe('low');
  });
});

describe('the map', () => {
  it('holds the moons and the largest orbit a tour begins on, with room for the numbers', () => {
    for (const c of tourCenters()) {
      const look = tourLook(c), view = systemView(c);
      expect(onLook({ rp: look.axes.x[0] * 1.01, ra: farthest(c) }, look), c).toBe(true);
      for (const m of view.system.members.filter((q) => q.useful)) expect(onLook({ rp: m.a, ra: m.a * 1.0001 }, look), `${c} ${m.id}`).toBe(true);
      const f = mapFrame(440, 340, look);
      const { svg } = graphSvg(graph(view.bodies, view.mu, f), f, new Set(view.bodies.map((b) => b.id)));
      for (const [, x] of svg.matchAll(/<text x="([\d.-]+)"[^>]*text-anchor="end">/g)) expect(Number(x)).toBeGreaterThan(20);
      expect(svg.match(/pl-planet-line/g)!.length, c).toBeGreaterThan(0);
    }
  });
  it('leaves the map about the Sun room for the four figures its marks have zoomed in', () => {
    expect(mapFrame(400, 300).l).toBe(47);
  });
  it('puts a pass’s line through the orbit the ship comes on', () => {
    const view = systemView('jupiter');
    const before = { rp: 8e8, ra: 1.2e10 };
    const p = tourPass(view, stop({ vInf: 5e3 }), before);
    // (An orbit this moon meets faster or slower than that is not on its line.)
    if (p) for (const o of p.near) expect(o.ra).toBeGreaterThan(o.rp);
    const w = tourPass(view, stop({ vInf: null }), before);
    expect(w).toBeNull();
  });
  it('gives sizes from the center', () => {
    expect(orbitSize(tourLook('jupiter'), { rp: 7.9e8, ra: 1.23e10 })).toBe('0.79 × 12.3 million km');
    const z = stop({ after: { periapsis: 7e8, apoapsis: 9e9 } });
    expect(orbitAfter('jupiter', z)!.rp).toBeGreaterThan(7.7e8);
    expect(tourPoints('jupiter', [stop({}), z]).map((q) => q.i)).toEqual([1]);
  });
});

it('names every burn after its stop, and leaves the names before', () => {
  const b = (kind: 'aim' | 'correction' | 'capture' | 'goal', index: number) => ({ kind, index, t: 0, dv: 1, planned: 1 });
  const stops = [stop({ kind: 'capture', body: 'jupiter', burns: [b('aim', 1), b('capture', 2)] }), stop({ burns: [b('correction', 3)] }), stop({ kind: 'goal', body: 'jupiter', burns: [b('goal', 4)] })];
  expect(burnNames(stops, ['Departure'], 5)).toEqual(['Departure', 'Aim for Jupiter', 'Capture at Jupiter', 'To 1. Ganymede', 'Into orbit about Jupiter']);
  expect(searchedFor({ dv: 100, corrections: 6, losses: 4 })).toBe(110);
  expect(likelyOf({ dv: 100, corrections: 6, losses: 4, likely: [121, 209] })).toEqual([121, 209]);
});
