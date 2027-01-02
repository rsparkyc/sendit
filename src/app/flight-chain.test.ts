/**
 * The flight that is open as a flyby chain. Two tours of all the planets, flown in the app (test/fixtures/planet-tours.json: what their replays
 * tell of passes and burns), and passes made up for the rest.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import tours from '../../test/fixtures/planet-tours.json';
import { coreEngine, realEphemeris } from '../../test/helpers/real-world';
import { flightChain, flightStops, hyperbola, NOT_ONE_ARC } from './flight-chain';
import type { MissionPlan, ReplayResult, TrajectoryEvent } from './mission-layer';
import { BODY_DATA } from './physics';
import { evaluateChain, flyable, memberOf, systemOf } from './planning-layer';

type Flight = Pick<ReplayResult, 'events' | 'burns' | 'launch'>;
const SUN = systemOf(BODY_DATA);
const DAY = 86400;

function tour(name: keyof typeof tours): { r: Flight; plan: MissionPlan } {
  const t = tours[name];
  return {
    r: {
      events: t.events.map(([kind, body, at, distance, altitude, rel]) => ({ kind, body, t: at, distance, altitude, rel, speed: 0, mass: 0 }) as unknown as TrajectoryEvent),
      burns: t.burns.map(([, deltaV, burnTime]) => ({ deltaV, burnTime })) as unknown as ReplayResult['burns'],
      launch: null as unknown as ReplayResult['launch'],
    },
    plan: { epoch: t.epoch, start: t.start, burns: t.burns.map(([start]) => ({ start })) } as unknown as MissionPlan,
  };
}
const year = (t: number) => Math.floor(2000 + t / (365.25 * DAY) + 0.00137);

/** One pass: in through the edge of a sphere of influence at v-infinity w and past the body at radius rp, as the events have it. */
function pass(id: string, t: number, rp: number, w = 6e3, system = SUN): TrajectoryEvent[] {
  const m = memberOf(system, id)!;
  const e = 1 + (rp * w * w) / m.gm, a = m.gm / (w * w), p = a * (e * e - 1), h = Math.sqrt(m.gm * p);
  const at = (r: number, side: 1 | -1) => {
    const f = side * Math.acos(Math.min(1, (p / r - 1) / e));
    return [r * Math.cos(f), r * Math.sin(f), 0, (-m.gm / h) * Math.sin(f), (m.gm / h) * (e + Math.cos(f)), 0];
  };
  const ev = (kind: string, when: number, r: number, side: 1 | -1) => ({ kind, body: id, t: when, distance: r, altitude: r - m.radius, rel: at(r, side), speed: 0, mass: 0 }) as unknown as TrajectoryEvent;
  return [ev('enter', t - m.soi / w, m.soi * 0.999999, -1), ev('periapsis', t, rp, 1), ev('exit', t + m.soi / w, m.soi * 0.999999, 1)];
}
const leaving = (id: string, t: number, system = SUN) => pass(id, t, memberOf(system, id)!.radius + 2e5, 3e3, system).slice(2);
const plan = (start: object, burns: object[] = []) => ({ epoch: 0, start, burns }) as unknown as MissionPlan;
const fly = (...events: TrajectoryEvent[][]): Flight => ({ events: events.flat(), burns: [], launch: null as unknown as ReplayResult['launch'] });
const EARTH = plan({ kind: 'state', center: 'earth' });
const radius = (id: string) => memberOf(SUN, id)!.radius;

describe('the stops of a flight', () => {
  it('are all the passes of a tour of the planets, the distant one of Saturn included', () => {
    const { r, plan: p } = tour('planets-out-of-order');
    const f = flightStops(r, p, SUN)!;
    expect(f.stops.map((s) => `${s.id} ${year(s.t)}`)).toEqual(['earth 2028', 'venus 2028', 'earth 2029', 'venus 2030', 'venus 2032', 'mercury 2033', 'venus 2034', 'venus 2036', 'earth 2037', 'mars 2039', 'earth 2041',
      'jupiter 2043', 'neptune 2065', 'saturn 2092', 'uranus 2101', 'pluto 2115']);
    expect(f.stops[13].altitude! / 1e3).toBeCloseTo(1013860, -2);
    expect([f.stops[0].altitude, f.capture, f.leaves]).toEqual([null, null, null]);
  });

  it('are those of another, in order', () => {
    const { r, plan: p } = tour('planets-in-order');
    expect(flightStops(r, p, SUN)!.stops.map((s) => s.id).join(' ')).toBe('earth venus earth venus venus venus mercury venus mars venus earth jupiter saturn uranus neptune pluto');
  });

  it('are not a graze of a sphere of influence, nor a pass of a moon', () => {
    const { soi } = memberOf(SUN, 'mars')!;
    const moon = { ...pass('mars', 250 * DAY, 2e6)[1], body: 'moon' } as TrajectoryEvent;
    const go = (rp: number) => flightStops(fly(leaving('earth', DAY), [moon], pass('mars', 250 * DAY, rp)), EARTH, SUN);
    expect(go(0.5 * soi)).toBeNull();
    expect(go(0.2 * soi)!.stops.map((s) => s.id)).toEqual(['earth', 'mars']);
  });

  it('begin where the flight leaves from: a planet, a moon\'s planet, or the first pass of a flight that starts on an orbit of its own', () => {
    const rest = [pass('venus', 150 * DAY, 2 * radius('venus')), pass('mars', 400 * DAY, 2 * radius('mars'))];
    const from = (center: string) => flightStops(fly(leaving('earth', DAY), ...rest), plan({ kind: 'state', center }), SUN)!.stops.map((s) => s.id);
    expect(from('earth')).toEqual(['earth', 'venus', 'mars']);
    expect(from('moon')).toEqual(['earth', 'venus', 'mars']);
    expect(flightStops(fly(...rest), plan({ kind: 'state', center: 'sun' }), SUN)!.stops.map((s) => s.id)).toEqual(['venus', 'mars']);
    expect(flightStops(fly(leaving('earth', DAY)), EARTH, SUN)).toBeNull();
    expect(flightStops(fly(), EARTH, SUN)).toBeNull();
  });

  it('end where it stays in an orbit, and say when it leaves again', () => {
    const [into, low, out] = pass('mars', 250 * DAY, radius('mars') + 5e5);
    const at = (kind: string, t: number, altitude: number) => ({ ...low, kind, t, altitude, distance: radius('mars') + altitude }) as TrajectoryEvent;
    const orbit = [into, low, at('apoapsis', 251 * DAY, 2e7), at('periapsis', 252 * DAY, 4e5)];
    const stay = flightStops(fly(leaving('earth', DAY), orbit), EARTH, SUN)!;
    expect(stay.stops.map((s) => s.id)).toEqual(['earth', 'mars']);
    expect([stay.capture, stay.leaves]).toEqual([{ periapsis: 4e5, apoapsis: 2e7 }, null]);
    const on = flightStops(fly(leaving('earth', DAY), orbit, [{ ...out, t: 500 * DAY }], pass('earth', 800 * DAY, 2 * radius('earth'))), EARTH, SUN)!;
    expect([on.stops.length, on.leaves]).toEqual([2, 500 * DAY]);
  });

  it('are found by the closest approach alone where a mission does not watch spheres of influence', () => {
    const low = pass('venus', 150 * DAY, 2 * radius('venus')).slice(1, 2);
    const f = flightStops({ ...fly(low), burns: [{ deltaV: 3500, burnTime: 100 }] as unknown as ReplayResult['burns'] }, plan({ kind: 'state', center: 'earth' }, [{ start: DAY }]), SUN)!;
    expect(f.stops.map((s) => [s.id, s.t])).toEqual([['earth', DAY + 50], ['venus', 150 * DAY]]);
    expect(Math.hypot(...f.stops[1].into!)).toBeCloseTo(6e3, 3);
  });

  it('are the same about another planet, for its moons', () => {
    const jupiter = systemOf(BODY_DATA, 'jupiter');
    const r = (id: string) => memberOf(jupiter, id)!.radius;
    const f = flightStops(fly(pass('ganymede', DAY, 1.3 * r('ganymede'), 6e3, jupiter), pass('europa', 5 * DAY, 1.2 * r('europa'), 6e3, jupiter), pass('mars', 250 * DAY, 2 * radius('mars'))), EARTH, jupiter)!;
    expect(f.stops.map((s) => s.id)).toEqual(['ganymede', 'europa']);
  });
});

it('a hyperbola\'s v-infinity and time since its closest approach come from any point of it', () => {
  const m = memberOf(SUN, 'venus')!;
  const [a, low, b] = pass('venus', 0, 1.5 * m.radius).map((e) => hyperbola(e.rel, m.gm)!);
  for (const h of [a, low, b]) h.into.concat(h.out).forEach((x, i) => expect(x).toBeCloseTo(low.into.concat(low.out)[i], 4));
  expect(low.since).toBeCloseTo(0, 3);
  expect(a.since).toBeCloseTo(-b.since, 3);
  // (A little less than in a straight line: the pull.)
  expect(b.since).toBeLessThan(m.soi / 6e3);
  expect(b.since).toBeGreaterThan((0.9 * m.soi) / 6e3);
});

describe.skipIf(!realEphemeris)('the legs of a flight', () => {
  beforeAll(async () => {
    const fs = await import('node:fs' as string);
    coreEngine!.addCheckpoints(fs.readFileSync(new URL('../data/checkpoints-2100-2500.bin', import.meta.url)));
  });
  const size = (v: readonly number[]) => Math.hypot(...v);
  const chainOf = (r: Flight, p: MissionPlan) => {
    const stops = flightStops(r, p, SUN)!;
    return { stops: stops.stops, chain: flightChain(realEphemeris!, stops, r, p, SUN) };
  };

  it('are what was flown: revolutions, returns in resonance, v-infinity and heights', () => {
    const { r, plan: p } = tour('planets-out-of-order');
    const { stops, chain } = chainOf(r, p);
    expect(chain.gaps.every((g) => g === null)).toBe(true);
    const text = chain.legs.map((l) => (typeof l.resonance === 'object' ? `${l.resonance.m}:${l.resonance.n}` : `${l.type} ${l.revs ?? 0}`));
    expect(text).toEqual(['auto 0', 'auto 1', 'auto 0', '4:3', 'auto 1', 'auto 1', '3:2', 'auto 0', 'auto 0', 'auto 1', 'auto 0', 'auto 0', 'auto 0', 'auto 0', 'auto 0']);
    const c = evaluateChain(realEphemeris!, BODY_DATA, chain.seq, chain.times, { legs: chain.legs, headStart: chain.headStart });
    expect(flyable(c)).toBe(true);
    c.flybys.forEach((f, i) => {
      const s = stops[i + 1];
      expect(Math.abs(f.t - s.t)).toBeLessThan(3600);
      expect(Math.abs(f.vInfInMag / size(s.into!) - 1)).toBeLessThan(0.01);
      expect(Math.abs(f.vInfOutMag / size(s.out!) - 1)).toBeLessThan(0.015);
      expect(Math.abs((f.rpPowered - f.radius) / s.altitude! - 1)).toBeLessThan(0.08);
    });
    // Without what Jupiter's pull saves, the leg from it would leave 1.3 km/s slower than it was flown.
    const plain = evaluateChain(realEphemeris!, BODY_DATA, chain.seq, chain.times, { legs: chain.legs });
    expect(size(stops[11].out!) - plain.flybys[10].vInfOutMag).toBeGreaterThan(1000);
  }, 120_000);

  it('say that they are no single arc, and why', () => {
    const { r, plan: p } = tour('planets-out-of-order');
    // Up to the second pass of Venus, without the one of the Earth before it.
    const events = r.events.filter((e) => (e.body !== 'earth' || e.t < 9e8) && e.t < 9.783e8);
    const without = chainOf({ ...r, events }, p).chain;
    expect(without.seq.join(' ')).toBe('earth venus venus');
    expect(without.gaps.map((g) => !!g)).toEqual([false, true]);
    expect(without.gaps[1]).toBe(`${NOT_ONE_ARC}: other bodies bent it on the way`);
    const burned = { ...r, events, burns: [{ deltaV: 2345, burnTime: 100 }] as unknown as ReplayResult['burns'] };
    const at = { ...p, burns: [{ start: 9.152e8 - p.epoch }] } as unknown as MissionPlan;
    expect(chainOf(burned, at).chain.gaps[1]).toBe(`${NOT_ONE_ARC}: 2,345 m/s was burned on the way`);
  }, 120_000);
});
