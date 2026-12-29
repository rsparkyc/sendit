/**
 * The system module (planning/system.ts) on the real bodies and on a made-up star's, and the flyby planner's math run about
 * the made-up star, its giant planet and Jupiter: orbit map, routes, chains, plots and the search for dates (issue #310).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { KESSA, madeUp, twoBody } from './helpers/made-up-system';
import { realEphemeris } from './helpers/real-world';
import { ATMOSPHERE_HEIGHT } from '../src/mission/world';
import { J2000_BODIES } from '../src/physics/solar-system';
import type { Ephemeris } from '../src/physics/types';
import { findBody, MIN_FLYBY_ALTITUDE, minFlybyAltitude, parkingAltitude, type PlanningBody } from '../src/planning/bodies';
import { ChainSolver, dayTime, GridJob, timeDay } from '../src/planning/chain-grid';
import { restOfChain } from '../src/planning/chain-rest';
import { flightTimes, searchChainDates } from '../src/planning/chain-search';
import { evaluateChain, progradeTransferAngle, type LegSpec } from '../src/planning/flyby';
import { dot, ECLIPTIC_POLE_ICRF } from '../src/planning/kepler';
import { COST, searchRoutes, type RouteQuery } from '../src/planning/routes';
import { memberOf, rootOf, systemOf, systemsOf, type System } from '../src/planning/system';
import { circular, curve, orbitMeeting, orbitPeriod, vInfAt } from '../src/planning/tisserand';

const DAY = 86400;
const DEG = 180 / Math.PI;
const useful = (s: System) => s.members.filter((m) => m.useful).map((m) => m.id);
const auto: LegSpec = { type: 'auto' };
const ratios = [[1, 1], [2, 1], [3, 2], [1, 2], [2, 3], [4, 3], [3, 4]].map(([m, n]) => ({ m, n }));
const routeBodies = (s: System) => s.members.filter((m) => m.flat).map(({ id, a, e, gm, minRadius, useful: via }) => ({ id, a, e, gm, minRadius, via }));
const routeQuery = (s: System, q: Pick<RouteQuery, 'from' | 'to' | 'maxVInf' | 'maxFlybys'>): RouteQuery => ({ ...q, ratios, mu: s.center.gm, tick: s.tick, speed: s.speed });
const hohmann = (s: System, a: string, b: string) => Math.PI * Math.sqrt(((memberOf(s, a)!.a + memberOf(s, b)!.a) / 2) ** 3 / s.center.gm);

describe('the real systems', () => {
  it('about the Sun: the planets, days, the ecliptic', () => {
    const s = systemOf(J2000_BODIES);
    expect(s.members.map((m) => m.id)).toEqual(['mercury', 'venus', 'earth', 'mars', 'jupiter', 'saturn', 'uranus', 'neptune', 'pluto']);
    expect(useful(s)).toHaveLength(9);
    // Exactly: what the planner does about the Sun hangs on it.
    expect([s.tick, s.speed]).toEqual([86400, 1]);
    expect(s.pole).toBe(ECLIPTIC_POLE_ICRF);
    expect([s.root, s.noun, s.distance.unit, s.time.unit]).toEqual([true, 'planet', 'AU', 'd']);
    expect(systemOf(J2000_BODIES, 'sun').tick).toBe(86400);
  });

  it('which moons are worth a flyby follows from how far they turn a ship', () => {
    const all = Object.fromEntries(systemsOf(J2000_BODIES).map((s) => [s.center.id, useful(s)]));
    expect(all).toEqual({
      sun: expect.any(Array), earth: ['moon'], jupiter: ['io', 'europa', 'ganymede', 'callisto'], saturn: ['rhea', 'titan', 'iapetus'],
      uranus: ['ariel', 'umbriel', 'titania', 'oberon'], neptune: ['triton'], pluto: ['charon'],
    });
    expect(systemOf(J2000_BODIES, 'saturn').members).toHaveLength(7);
  });

  it('steps of time and speed fit each system', () => {
    const of = (id: string) => { const s = systemOf(J2000_BODIES, id); return [s.tick / 3600, s.speed, s.time.unit]; };
    expect(Object.fromEntries(['earth', 'jupiter', 'saturn', 'uranus', 'neptune', 'pluto'].map((id) => [id, of(id)]))).toEqual({
      earth: [12, 0.05, 'd'], jupiter: [0.5, 1, 'h'], saturn: [2, 0.5, 'd'], uranus: [1, 0.2, 'd'], neptune: [2, 0.2, 'd'], pluto: [3, 0.01, 'd'],
    });
    // Ticks fill a day, and are counted from midnight.
    for (const tick of [1800, 7200, 43200]) expect([dayTime(0, tick) - dayTime(0) + 1e9 * DAY, timeDay(dayTime(7, tick), tick)].map((x, i) => (i ? x : x % tick))).toEqual([0, 7]);
  });

  it('Uranus lies on its side, Triton goes backward, Charon is half of a pair', () => {
    const uranus = systemOf(J2000_BODIES, 'uranus');
    expect(Math.acos(dot(uranus.pole, ECLIPTIC_POLE_ICRF)) * DEG).toBeGreaterThan(80);
    expect(uranus.members.every((m) => m.flat && !m.retrograde)).toBe(true);
    // Alone about Neptune, Triton is what sets the way around: against Neptune's own turning.
    const neptune = systemOf(J2000_BODIES, 'neptune');
    expect(dot(neptune.pole, J2000_BODIES[findBody(J2000_BODIES, 'neptune')].pole!)).toBeLessThan(0);
    expect(memberOf(neptune, 'triton')).toMatchObject({ retrograde: false, flat: true, heavy: false });
    // Charon's period takes both masses: 6.387 days, not the 6.76 of Pluto's alone.
    const charon = memberOf(systemOf(J2000_BODIES, 'pluto'), 'charon')!;
    expect(charon.heavy).toBe(true);
    expect(charon.period / DAY).toBeCloseTo(6.39, 1);
  });

  it('a member that goes around the other way among others is told from them', () => {
    const list = madeUp([...KESSA, { id: 'rev', name: 'Rev', parent: 'brenn', gm: 6e12, radius: 2e6, a: 2e9, inc: 150, node: 230 }]);
    const s = systemOf(list, 'brenn');
    expect(memberOf(s, 'rev')).toMatchObject({ retrograde: true, flat: false, useful: true });
    expect(memberOf(s, 'ulme')).toMatchObject({ retrograde: false, flat: true });
    // On real dates it is met nearly head on, many times as fast as circles in one plane, all the same way around, have it.
    const e = twoBody(list);
    const r = evaluateChain(e, list, ['ulme', 'rev'], [0, 5 * DAY], { central: 'brenn' });
    expect(r.ok).toBe(true);
    const mu = s.center.gm;
    const slowest = vInfAt({ rp: 1.1e9, ra: 2e9 * (1 + 1e-9) }, 2e9, mu)!;
    expect(r.arrivalVInf).toBeGreaterThan(4 * slowest);
  });
});

describe('lowest safe passes', () => {
  const at = (id: string) => minFlybyAltitude(J2000_BODIES[findBody(J2000_BODIES, id)]) / 1e3;

  it('the listed ones, and those that follow from the data: a margin over the surface', () => {
    expect(Object.fromEntries(Object.keys(MIN_FLYBY_ALTITUDE).map((id) => [id, at(id)]))).toEqual({
      venus: 250, earth: 200, mars: 150, jupiter: 1000, saturn: 1000, uranus: 1000, neptune: 1000, titan: 1525, pluto: 100, triton: 50,
    });
    expect(Object.fromEntries(['mercury', 'moon', 'io', 'europa', 'ganymede', 'callisto', 'iapetus', 'mimas', 'titania', 'charon'].map((id) => [id, at(id)]))).toEqual({
      mercury: 50, moon: 35, io: 40, europa: 35, ganymede: 55, callisto: 50, iapetus: 25, mimas: 25, titania: 25, charon: 25,
    });
  });

  it('no body is passed at its surface or inside its atmosphere, and none is entered by the orbit a departure starts from', () => {
    for (const b of J2000_BODIES) {
      const least = minFlybyAltitude(b);
      expect(least, b.id).toBeGreaterThanOrEqual(25e3);
      // (With room for what a flight is off by: 5% of the altitude counts as on target, transfer.ts.)
      expect(0.95 * least, b.id).toBeGreaterThan(ATMOSPHERE_HEIGHT[b.id] ?? 0);
      expect(parkingAltitude(b), b.id).toBeGreaterThanOrEqual(Math.max(least, 200e3));
    }
    // Everything with an atmosphere in the game is a body here, so none is left unchecked.
    for (const id of Object.keys(ATMOSPHERE_HEIGHT)) expect(J2000_BODIES.some((b) => b.id === id), id).toBe(true);
  });

  it('Titan\'s is what the rule gives for the atmosphere it has', () => {
    const titan = J2000_BODIES[findBody(J2000_BODIES, 'titan')];
    expect(minFlybyAltitude({ ...titan, id: 'other', atmosphere: ATMOSPHERE_HEIGHT.titan })).toBe(at('titan') * 1e3);
  });

  it('a made-up body: above the atmosphere it has, or that a heavy one must have', () => {
    const [, aro, brenn, , tavi] = madeUp(KESSA);
    expect([aro, brenn, tavi].map(minFlybyAltitude)).toEqual([230e3, 2400e3, 45e3]);
    // (Told that it has none, a heavy body is as any airless one.)
    expect(minFlybyAltitude({ ...brenn, atmosphere: 0 })).toBe(1000e3);
  });
});

describe('a made-up system', () => {
  let bodies: PlanningBody[];
  let ephem: Ephemeris;
  let star: System;
  let giant: System;
  beforeAll(() => {
    bodies = madeUp(KESSA);
    ephem = twoBody(bodies);
    star = systemOf(bodies);
    giant = systemOf(bodies, 'brenn');
  });

  it('is described from its bodies', () => {
    expect(rootOf(bodies)).toBe('kessa');
    expect(star.members.map((m) => m.id)).toEqual(['aro', 'brenn', 'cald']);
    expect(giant.members.map((m) => m.id)).toEqual(['tavi', 'ulme']);
    expect(systemsOf(bodies).map((s) => s.center.id)).toEqual(['kessa', 'brenn']);
    expect([giant.noun, giant.time.unit, giant.distance.unit]).toEqual(['moon', 'd', 'thousand km']);
    expect(memberOf(star, 'aro')!.period / DAY).toBeCloseTo((2 * Math.PI * Math.sqrt(0.5e11 ** 3 / 8e19)) / DAY, 3);
    expect(memberOf(star, 'aro')!.e).toBeCloseTo(0.02, 6);
  });

  it('the lines of two moons cross at an orbit that meets both', () => {
    const { center: { gm } } = giant;
    const [t, u] = giant.members;
    // (Half as much again as the cheapest way between them needs.)
    const w = 1.5 * vInfAt({ rp: t.a * (1 - 1e-9), ra: u.a }, t.a, gm)!;
    const o = orbitMeeting(t.a, w, u.a, w, gm)!;
    expect(vInfAt(o, t.a, gm)).toBeCloseTo(w, 3);
    expect(vInfAt(o, u.a, gm)).toBeCloseTo(w, 3);
    expect(orbitPeriod(o, gm)).toBeGreaterThan(t.period);
    // (An end of a line that only touches the moon's circle may miss it by rounding.)
    const line = curve(circular(t.a, gm), w, 0, gm).map((p) => vInfAt(p, t.a, gm)).filter((x) => x !== null);
    expect(line.length).toBeGreaterThan(20);
    for (const x of line) expect(x / w).toBeCloseTo(1, 6);
  });

  it('routes about the star and about the giant, priced at that system\'s speeds and times', () => {
    const far = searchRoutes(routeBodies(star), routeQuery(star, { from: 'aro', to: 'cald', maxVInf: 11e3, maxFlybys: 2 }));
    // (Straight there takes 13.6 km/s: with 11 it has to go by the giant.)
    expect(far.length).toBeGreaterThan(0);
    expect(far.every((r) => r.stops.includes('brenn'))).toBe(true);
    const near = searchRoutes(routeBodies(giant), routeQuery(giant, { from: 'ulme', to: 'tavi', maxVInf: 2e3, maxFlybys: 2 }));
    expect(near.length).toBeGreaterThan(0);
    // Ends, and no leg longer than four of its "years".
    for (const r of near) {
      expect([r.stops[0], r.stops[r.stops.length - 1]]).toEqual(['ulme', 'tavi']);
      for (const l of r.legs) expect(l.tof).toBeLessThanOrEqual(4 * 365.25 * giant.tick);
      expect(r.cost).toBeGreaterThan(((COST.year * giant.speed) / (365.25 * giant.tick)) * r.time);
    }
    // One not worth a flyby is not on the way, but can be where a route ends.
    const without = routeBodies(star).map((p) => ({ ...p, via: p.id !== 'brenn' }));
    expect(searchRoutes(without, routeQuery(star, { from: 'aro', to: 'cald', maxVInf: 15e3, maxFlybys: 2 })).map((r) => r.stops)).toContainEqual(['aro', 'cald']);
    expect(searchRoutes(without, routeQuery(star, { from: 'aro', to: 'cald', maxVInf: 15e3, maxFlybys: 2 })).some((r) => r.stops.includes('brenn'))).toBe(false);
    expect(searchRoutes(without, routeQuery(star, { from: 'aro', to: 'brenn', maxVInf: 11e3, maxFlybys: 1 })).length).toBeGreaterThan(0);
  });

  /** Search dates for a chain about a center, over `turns` of its first stop. */
  const search = (s: System, seq: string[], legs: LegSpec[], turns: number, e = ephem, b: readonly PlanningBody[] = bodies, from = 0) => {
    const period = (id: string) => memberOf(s, id)!.period;
    const tof = legs.map((l, i) => flightTimes(seq[i] === seq[i + 1] ? period(seq[i]) : hohmann(s, seq[i], seq[i + 1]), Math.sqrt(period(seq[i]) * period(seq[i + 1])), l.revs ?? 0, s.tick));
    const range = { from: from - 10 * s.tick, to: from + 20000 * s.tick };
    return searchChainDates(e, b, seq, { from, to: from + turns * period(seq[0]), tof, range, cranks: true }, { central: s.center.id, legs });
  };
  /** The search's answer holds up: it is what evaluateChain says of its dates, and every pass is high enough. */
  const holds = (s: System, r: ReturnType<typeof search>, seq: string[], e = ephem, b: readonly PlanningBody[] = bodies) => {
    expect(r.flyable).toBe(true);
    const again = evaluateChain(e, b, seq, r.times, { central: s.center.id, legs: r.legs });
    expect(again.totalDv).toBeCloseTo(r.result.totalDv, 3);
    for (const f of r.result.flybys) expect(f.rpPowered).toBeGreaterThanOrEqual(f.minRadius);
    expect(r.result.totalDv).toBeCloseTo(r.result.departureDv + r.result.flybys.reduce((x, f) => x + f.periapsisDv, 0), 6);
  };

  it('date search among the planets: cheap where the planets line up', () => {
    const seq = ['aro', 'brenn', 'cald'];
    const r = search(star, seq, [auto, auto], 8);
    holds(star, r, seq);
    expect(r.result.flybys[0].periapsisDv).toBeLessThan(50);
  });

  it('date search among the moons, with a return to the same one', () => {
    const seq = ['ulme', 'tavi', 'tavi', 'ulme'];
    const legs: LegSpec[] = [auto, { resonance: { m: 2, n: 1 }, crank: 0 }, auto];
    // (2:1 needs a v-infinity that a cheap transfer does not have: 1:1 does.)
    legs[1] = { resonance: { m: 1, n: 1 }, crank: 0 };
    const r = search(giant, seq, legs, 10);
    holds(giant, r, seq);
    const back = r.result.legs[1];
    expect((back.t1 - back.t0) / memberOf(giant, 'tavi')!.period).toBeCloseTo(1, 3);
    expect(back.resonant!.returnError).toBeLessThan(1e3);
  });

  it('a plot\'s cells are the chain at their dates, in ticks', () => {
    const seq = ['ulme', 'tavi', 'ulme'];
    const legs = [auto, auto];
    const r = search(giant, seq, legs, 10);
    const s = new ChainSolver(ephem, bodies, undefined, 'brenn');
    expect(s.tick).toBe(giant.tick);
    const [x0, y0] = [Math.floor(timeDay(r.times[0], s.tick)) - 2, Math.floor((r.times[1] - r.times[0]) / s.tick) - 2];
    const job = new GridJob(s, { seq, legs }, r.times, 0, { x0, y0, sx: 1, sy: 1, nx: 5, ny: 5 }, ephem.gm, { minTof: 5 * s.tick });
    job.step();
    let n = 0;
    for (let j = 0; j < 5; j++) for (let i = 0; i < 5; i++) {
      const t0 = dayTime(x0 + i, s.tick);
      const t1 = t0 + (y0 + j) * s.tick;
      const c = evaluateChain(ephem, bodies, seq, [t0, t1, t1 + r.times[2] - r.times[1]], { central: 'brenn', legs });
      if (!c.ok) continue;
      n++;
      expect(job.grid.total[j * 5 + i] / c.totalDv).toBeCloseTo(1, 5);
    }
    expect(n).toBeGreaterThan(10);
    // And the solver's own chain goes around the same center.
    expect(s.chain({ seq, legs }, r.times).totalDv).toBeCloseTo(r.result.totalDv, 3);
  });

  it('the rest of a chain under way goes around its center too', () => {
    const seq = ['ulme', 'tavi', 'ulme'];
    const r = search(giant, seq, [auto, auto], 10);
    const late = r.times.map((t, i) => (i === 1 ? t + 0.5 * giant.tick : t));
    const rest = restOfChain(ephem, bodies, { central: 'brenn', seq, times: late, legs: r.legs, soi: seq.map((id) => memberOf(giant, id)!.soi), arrival: 3e6, at: 1 }, {});
    expect(rest.result?.ok).toBe(true);
    expect(rest.cost).toBeLessThan(500);
    expect(Math.abs(rest.times[2] - late[2])).toBeLessThan(Math.max(30 * giant.tick, 0.35 * (late[2] - late[1])) + 1);
  });

  it('forward is the way the moons go, also in a system on its side', () => {
    const tipped = madeUp(KESSA.map((m) => (m.parent ? { ...m, inc: 118 } : m)));
    const s = systemOf(tipped, 'brenn');
    const e = twoBody(tipped);
    const at = (id: string, t: number) => { const [p, c] = [new Float64Array(6), new Float64Array(6)]; e.bodyState(findBody(tipped, id), t, p); e.bodyState(findBody(tipped, 'brenn'), t, c); return p.map((v, k) => v - c[k]); };
    // A quarter of a turn on, a moon is a quarter of a turn ahead.
    expect(progradeTransferAngle(at('tavi', 0), at('tavi', memberOf(s, 'tavi')!.period / 4), s.pole) * DEG).toBeCloseTo(90, 0);
    const r = search(s, ['ulme', 'tavi'], [auto], 10, e, tipped);
    expect(r.flyable).toBe(true);
    expect(r.result.legs[0].retrograde).toBe(false);
    // As cheap as it is upright: nothing here depends on which way up it is.
    expect(r.result.totalDv / search(giant, ['ulme', 'tavi'], [auto], 10).result.totalDv).toBeCloseTo(1, 1);
  });

  it.skipIf(!realEphemeris)('Jupiter\'s moons and Charon\'s returns, where they really are', () => {
    const jupiter = systemOf(J2000_BODIES, 'jupiter');
    const from = 9.5e8;
    realEphemeris!.ensure(from - 400 * DAY, from + 500 * DAY);
    const seq = ['callisto', 'ganymede', 'europa', 'ganymede'];
    const r = search(jupiter, seq, [auto, auto, auto], 2, realEphemeris!, J2000_BODIES, from);
    holds(jupiter, r, seq, realEphemeris!, J2000_BODIES);
    // Pluto and Charon go around each other: three turns later Charon is back, not a turn off.
    const pluto = systemOf(J2000_BODIES, 'pluto');
    const { period } = memberOf(pluto, 'charon')!;
    const c = new ChainSolver(realEphemeris!, J2000_BODIES, { from: from - 300 * DAY, to: from + 400 * DAY }, 'pluto');
    const back = c.returns({ seq: ['charon', 'charon', 'charon'], legs: [auto, { resonance: { m: 9, n: 8 } }] }).after(1, from);
    expect((back - from) / period).toBeCloseTo(9, 2);
  });
});
