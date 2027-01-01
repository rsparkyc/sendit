/** Dates for a flyby chain (src/planning/chain-search.ts), on the real ephemeris. */
import { beforeAll, describe, expect, it } from 'vitest';
import { calendarToTdb } from '../src/app/time';
import { J2000_BODIES } from '../src/physics/solar-system';
import { aimMiss, flightTimes, flungTime, flyable, lapsOn, legOrbits, NEAR_ORBIT, orbitMiss, searchChainDates, type DateSearch, type TourAim } from '../src/planning/chain-search';
import { routeOf, hereOf } from '../src/planning/explore';
import { evaluateChain, type ChainOptions, type LegSpec } from '../src/planning/flyby';
import { systemOf } from '../src/planning/system';
import { exploredTour, lowTour, placesOf } from './helpers/explored-tour';
import { KESSA, madeUp, twoBody } from './helpers/made-up-system';
import { realEphemeris } from './helpers/real-world';

const DAY = 86400;
const YEAR = 365.25 * DAY;
const at = (year: number, month: number, day = 1) => calendarToTdb({ year, month, day, hour: 0, minute: 0, second: 0 });
const auto: LegSpec = { type: 'auto' };
/** Hohmann times, days, and a year of the planet for a leg back to it. */
const REF: Record<string, number> = { 'earth venus': 146, 'venus earth': 146, 'venus mercury': 76, 'earth earth': 365, 'venus venus': 225, 'earth jupiter': 997, 'venus mars': 217, 'earth mars': 259, 'mars jupiter': 1127 };
const range = { from: at(2026, 1), to: at(2034, 6) };

function search(seq: string, mid: number, years: number, more: Partial<DateSearch> = {}, opts: ChainOptions = {}) {
  const ids = seq.split(' ');
  const tof = ids.slice(1).map((id, i) => flightTimes(REF[`${ids[i]} ${id}`] * DAY, 0, 0));
  return searchChainDates(realEphemeris!, J2000_BODIES, ids, { from: mid - years * YEAR, to: mid + years * YEAR, tof, range, ...more }, { legs: ids.slice(1).map(() => auto), ...opts });
}

const SUN = systemOf(J2000_BODIES);
const GRAND = ['earth', 'jupiter', 'saturn', 'uranus', 'neptune'];
/** Flight times of Voyager 2 on those legs, years. */
const VOYAGER = [1.88, 2.13, 4.42, 3.58];
/** Flight times tried for the outer planets, by their Hohmann times in days. */
const grandTimes = () => [997, 3660, 9930, 22300].map((ref, i) => flightTimes(ref * DAY, 0, 0, DAY, flungTime(SUN, GRAND, i)));

describe('the least flight time tried', () => {
  it('is a third of the Hohmann time until a pass can have made the ship fast, then it is less', () => {
    const years = (seq: string[], i: number) => flungTime(SUN, seq, i) / YEAR;
    expect(years(['earth', 'venus', 'earth', 'mars', 'jupiter'], 3)).toBe(Infinity);
    expect(years(GRAND, 0)).toBe(Infinity);
    // Room for Voyager 2 on each, but no more than that takes.
    for (const i of [1, 2, 3]) {
      expect(years(GRAND, i)).toBeLessThan(0.9 * VOYAGER[i]);
      expect(years(GRAND, i)).toBeGreaterThan(0.25 * VOYAGER[i]);
      expect(grandTimes()[i][0]).toBe(flungTime(SUN, GRAND, i));
    }
    // A ship stays fast past a body that could not have flung it, and inward it is as fast. A leg back to the same body is no such leg.
    expect(years(['neptune', 'pluto', 'neptune'], 1)).toBe(years(['neptune', 'pluto', 'neptune'], 0));
    expect(years(['saturn', 'jupiter'], 0)).toBe(years(['jupiter', 'saturn'], 0));
    expect(years(['jupiter', 'jupiter'], 0)).toBe(Infinity);
    // With revolutions it is not for it.
    expect(flightTimes(1000 * DAY, 500 * DAY, 1, DAY, 10 * DAY)).toEqual(flightTimes(1000 * DAY, 500 * DAY, 1));
  });

  it('goes by masses and distances, whatever the center', () => {
    const kessa = madeUp(KESSA);
    const star = systemOf(kessa);
    expect(flungTime(star, ['aro', 'brenn', 'cald'], 0)).toBe(Infinity);
    const t = flungTime(star, ['aro', 'brenn', 'cald'], 1);
    expect(t).toBeGreaterThan(0);
    expect(t).toBeLessThan(0.35 * Math.PI * Math.sqrt(((1.6e11 + 4.4e11) / 2) ** 3 / star.center.gm));
    // No moon here is heavy enough, as none of Jupiter's is.
    expect(flungTime(systemOf(kessa, 'brenn'), ['tavi', 'ulme'], 0)).toBe(Infinity);
    expect(flungTime(systemOf(J2000_BODIES, 'jupiter'), ['ganymede', 'callisto'], 0)).toBe(Infinity);
  });
});

describe('dates for a tour of the outer planets', () => {
  it('with a century and more to look at are found without trying everything every 16 days', () => {
    const from = at(1976, 7);
    const r = searchChainDates(twoBody(J2000_BODIES), J2000_BODIES, GRAND, { from, to: from + YEAR, tof: grandTimes(), range: { from: from - YEAR, to: from + 200 * YEAR } });
    expect(r.flyable).toBe(true);
    // (Of work, not of time: with 16-day steps for every planet it is 1.9 million.)
    expect(r.evaluations).toBeLessThan(8e5);
  }, 60_000);

  it.skipIf(!realEphemeris)('are about those of Voyager 2, when the planets were where they were for it', () => {
    const r = searchChainDates(realEphemeris!, J2000_BODIES, GRAND, { from: at(1977, 1), to: at(1978, 1), tof: grandTimes(), range: { from: at(1976, 6), to: at(1993, 1) } });
    expect(r.flyable).toBe(true);
    for (const f of r.result.flybys) expect(f.rpPowered).toBeGreaterThanOrEqual(f.minRadius);
    const tof = r.times.slice(1).map((t, i) => (t - r.times[i]) / YEAR);
    tof.forEach((t, i) => {
      expect(t / VOYAGER[i], `leg ${i + 1}: ${tof.map((x) => x.toFixed(2)).join(', ')} years`).toBeGreaterThan(0.6);
      expect(t / VOYAGER[i], `leg ${i + 1}: ${tof.map((x) => x.toFixed(2)).join(', ')} years`).toBeLessThan(1.5);
    });
    // Jupiter does the work: hardly a burn on the way.
    expect(r.result.flybys.reduce((s, f) => s + f.periapsisDv, 0)).toBeLessThan(200);
  }, 120_000);
});

describe.skipIf(!realEphemeris)('dates for a flyby chain', () => {
  beforeAll(() => realEphemeris!.ensure(range.from, range.to), 60_000);

  it('are ones that can be flown, and say what evaluateChain says of them', () => {
    for (const seq of ['earth venus earth', 'earth venus mercury', 'earth venus mars', 'earth venus earth jupiter']) {
      for (const mid of [at(2027, 3), at(2028, 1)]) {
        const r = search(seq, mid, 1);
        expect(r.flyable, seq).toBe(true);
        const again = evaluateChain(realEphemeris!, J2000_BODIES, seq.split(' '), r.times, { legs: r.legs });
        expect(flyable(again)).toBe(true);
        expect(again.totalDv).toBe(r.result.totalDv);
        expect(Math.abs(r.times[0] - mid)).toBeLessThanOrEqual(YEAR);
      }
    }
  });

  it('are no worse from a wider range, nor when searched again from the answer', () => {
    for (const seq of ['earth venus earth', 'earth venus mercury', 'earth venus mars']) {
      let last = Infinity;
      for (const years of [0.25, 0.5, 1, 1.5]) {
        const r = search(seq, at(2027, 9), years);
        // (Each is brought to its minimum to some m/s.)
        expect(r.result.cost, `${seq} ±${years}`).toBeLessThan(last + 20);
        last = Math.min(last, r.result.cost);
        const two = search(seq, at(2027, 9), years, { seed: { times: r.times, legs: r.legs } });
        expect(two.result.cost).toBeLessThanOrEqual(r.result.cost + 1e-6);
      }
    }
  });

  it('stay within the planet positions there are, also when the chain begun with does not', () => {
    const short = { from: range.from, to: at(2030, 1) };
    const seed = { times: [at(2027, 9), at(2030, 6), at(2040, 1)], legs: [auto, auto] };
    const r = search('earth venus mercury', at(2027, 9), 1, { range: short, seed });
    expect(r.flyable).toBe(true);
    expect(r.times[2]).toBeLessThanOrEqual(short.to);
    // Room for the shortest flights only, and none of those any good: it still has an answer, within them.
    const tight = { from: range.from, to: at(2027, 9) + 80 * DAY };
    const none = search('earth venus mercury', at(2027, 9), 0, { range: tight, seed });
    expect(none.times[2]).toBeLessThanOrEqual(tight.to);
  });

  it('are found up to the end of the planet positions, and none are asked for there or after', () => {
    // (As the page's workers have them: a chunk that was not sent cannot be had. The range ends where a chunk does, a date that is looked at: Earth's are 8 days apart, chunks 128.)
    const e = realEphemeris! as unknown as { layout: { chunkSpan: number }; t0: number; chunkIndex(t: number): number; chunk(k: number): Float64Array };
    const last = e.chunkIndex(at(2028, 9)), end = e.t0 + (last + 1) * e.layout.chunkSpan;
    const real = e.chunk;
    e.chunk = (k) => {
      if (k > last) throw new Error(`no planet positions for chunk ${k}`);
      return real.call(e, k);
    };
    try {
      const r = search('earth venus earth', at(2027, 9), 1, { range: { from: range.from, to: end } });
      expect(r.flyable).toBe(true);
      expect(r.times[2]).toBeLessThan(end);
    } finally {
      delete (e as Partial<typeof e>).chunk;
    }
  });

  it('end within a time limit, also when the chain begun with does not', () => {
    const free = search('earth venus mercury', at(2027, 9), 1.5);
    const until = free.times[2] - 30 * DAY;
    const r = search('earth venus mercury', at(2027, 9), 1.5, { until, seed: { times: free.times, legs: free.legs } });
    expect(r.flyable).toBe(true);
    expect(r.times[2]).toBeLessThanOrEqual(until);
    expect(r.result.cost).toBeGreaterThanOrEqual(free.result.cost);
  });

  it('count the flight time after a return from its end: Earth, Venus, Venus (3:4), Mercury', () => {
    const legs = [auto, { resonance: { m: 3, n: 4 }, crank: 0 } as LegSpec, auto];
    const r = search('earth venus venus mercury', at(2027, 7), 1, {}, { legs });
    expect(r.flyable).toBe(true);
    expect((r.times[2] - r.times[1]) / DAY).toBeCloseTo(674, 0);
    expect(r.result.flybys.reduce((s, f) => s + f.periapsisDv, 0)).toBeLessThan(50);
  });

  it('come with the crank angle of a return, where it may be changed (#308): the way to Jupiter by Venus, Earth, Earth', () => {
    const legs = [auto, auto, { resonance: { m: 2, n: 1 }, crank: 0 } as LegSpec, auto];
    // (Periapsis 2,000 km, apoapsis 5,000,000 km above the clouds of Jupiter.)
    const arrivalOrbit = { kind: 'capture', altitude: 2000e3, eccentricity: (5e9 - 2e6) / (5e9 + 2e6 + 2 * 71492e3) } as const;
    const seq = 'earth venus earth earth jupiter';
    const free = search(seq, at(2026, 10), 0.5, { cranks: true }, { legs, arrivalOrbit });
    const fixed = search(seq, at(2026, 10), 0.5, {}, { legs, arrivalOrbit });
    expect(free.flyable).toBe(true);
    expect(free.result.totalDv).toBeLessThan(4.5e3);
    expect(fixed.result.totalDv).toBeGreaterThan(6e3);
    expect(fixed.legs[2].crank).toBe(0);
  });

  it('are the cheapest there are, not where the first local search stops: Earth, Venus, Earth, Earth (2:1), Mars, Jupiter', () => {
    const legs = (crank: number): LegSpec[] => [auto, auto, { resonance: { m: 2, n: 1 }, crank }, auto, auto];
    const seq = 'earth venus earth earth mars jupiter';
    const mid = at(2027, 8, 22);
    // Dates at 6,083 m/s with a crank of 213 deg; with none a pass is below the surface. (The search once ended at 6,419 from here.)
    const times = [mid, at(2028, 5, 23), at(2029, 2, 14), at(2031, 2, 14), at(2031, 5, 19), at(2033, 4, 23)];
    const one = search(seq, mid, 1, { cranks: true, seed: { times, legs: legs(0) } }, { legs: legs(0) });
    expect(one.flyable).toBe(true);
    expect(one.result.totalDv).toBeLessThan(5.1e3);
    const two = search(seq, mid, 2, { cranks: true }, { legs: legs(0) });
    expect(two.result.totalDv).toBeLessThan(one.result.totalDv + 40);
  }, 30_000);

  it('have crank angles from -180 to 180 degrees, as they are set, also from a chain with one beyond', () => {
    const legs = (deg: number): LegSpec[] => [auto, auto, { resonance: { m: 2, n: 1 }, crank: (deg * Math.PI) / 180 }, auto];
    const seq = 'earth venus earth earth jupiter';
    for (const deg of [0, 175, -175]) {
      const r = search(seq, at(2026, 10), 0.5, { cranks: true }, { legs: legs(deg) });
      expect(Math.abs(r.legs[2].crank!)).toBeLessThanOrEqual(Math.PI);
      // The same chain a turn farther round: nothing better is found from it, and it comes back as it is set.
      const beyond = r.legs.map((l) => (l.resonance ? { ...l, crank: l.crank! + 2 * Math.PI } : l));
      const again = search(seq, at(2026, 10), 0.02, { cranks: true, seed: { times: r.times, legs: beyond } }, { legs: beyond });
      expect(Math.abs(again.legs[2].crank!)).toBeLessThanOrEqual(Math.PI);
      expect(again.result.cost).toBeLessThanOrEqual(r.result.cost + 1e-3);
    }
  }, 30_000);

  it('come close to the v∞ asked for at both planets, with every flyby high enough all the same', () => {
    const aim = { leg: 1, out: 9e3, in: 12e3 };
    const r = search('earth venus mercury', at(2027, 7), 1, { aim });
    expect(r.flyable).toBe(true);
    expect(aimMiss(r.result, aim)).toBeLessThan(300);
    // Asked for what no dates give, it still finds a chain that can be flown.
    const hard = search('earth venus mercury', at(2028, 3), 0.5, { aim: { leg: 1, out: 3e3, in: 5e3 } });
    expect(hard.flyable).toBe(true);
  });
});

describe('how far an orbit is from the one asked for', () => {
  const AU = 149597870700;
  const o = (rp: number, ra: number) => ({ rp: rp * AU, ra: ra * AU });

  it('goes by the map: the same at any scale, and little for a farthest distance far out', () => {
    expect(orbitMiss(o(0.25, 0.74), o(0.25, 0.74))).toBe(0);
    expect(orbitMiss(o(0.3, 0.74), o(0.25, 0.74))).toBeLessThan(NEAR_ORBIT);
    expect(orbitMiss(o(0.46, 0.94), o(0.25, 0.74))).toBeGreaterThan(3 * NEAR_ORBIT);
    expect(orbitMiss(o(46, 94), o(25, 74))).toBeCloseTo(orbitMiss(o(0.46, 0.94), o(0.25, 0.74)), 12);
    expect(orbitMiss(o(1, 45), o(1, 39))).toBeLessThan(0.02);
    expect(orbitMiss(null, o(1, 39))).toBe(Infinity);
  });

  it('a ship goes around up to twice on an orbit while that takes no longer than two years of the slower body', () => {
    const mu = SUN.center.gm;
    expect(lapsOn(o(0.25, 0.74), 224.7 * DAY, mu)).toBe(2);
    expect(lapsOn(o(1, 1), 1.5 * YEAR, mu)).toBe(2);
    expect(lapsOn(o(1, 5.2), 11.86 * YEAR, mu)).toBe(2);
    expect(lapsOn(o(1, 3), YEAR, mu)).toBe(0);
  });
});

/** The search for a tour explored, as the Flyby chain tab asks it: `near` its orbits, or the cheapest. */
function explored(ephem: Parameters<typeof searchChainDates>[0], bodies: Parameters<typeof searchChainDates>[1], sys: typeof SUN, tour: ReturnType<typeof lowTour>, from: number, years: number, near: boolean | TourAim) {
  const mu = sys.center.gm;
  const plan = routeOf(tour, hereOf(tour, placesOf(sys), mu));
  const member = (id: string) => sys.members.find((m) => m.id === id)!;
  const legs = plan.legs.map((l): LegSpec => (l.resonance ? { resonance: l.resonance, crank: l.crank } : { type: 'auto', revs: l.revs }));
  const slower = (i: number) => Math.max(member(plan.stops[i]).period, member(plan.stops[i + 1]).period);
  const aim: TourAim = typeof near === 'object' ? near : { orbits: plan.orbits!, laps: legs.map((l, i) => (l.resonance || !i ? 0 : lapsOn(plan.orbits![i], slower(i), mu))) };
  const tof = legs.map((l, i): [number, number] => {
    const [a, b] = [member(plan.stops[i]), member(plan.stops[i + 1])];
    const times = (revs: number) => flightTimes(Math.PI * Math.sqrt(((a.a + b.a) / 2) ** 3 / mu), Math.sqrt(a.period * b.period), revs, sys.tick);
    return near ? [times(0)[0], times(aim.laps[i])[1]] : times(l.revs ?? 0);
  });
  const to = from + years * YEAR;
  const r = searchChainDates(ephem, bodies, plan.stops, { from, to, tof, range: { from, to: to + 15 * YEAR }, cranks: true, aim: near ? aim : null }, { central: sys.center.id, legs });
  return { r, misses: legOrbits(r.result, mu).map((x, i) => orbitMiss(x, plan.orbits![i])), orbits: plan.orbits! };
}

describe('dates for a tour explored', () => {
  it.skipIf(!realEphemeris)('keep low to the Sun where the cheapest do not: Earth, Venus, Venus (3:4), Venus (2:3), Mercury, Venus', () => {
    const tour = lowTour(SUN);
    const AU = 149597870700;
    expect(tour.steps.slice(3).map((s) => [s.orbit.rp, s.orbit.ra].map((x) => (x / AU).toFixed(2)))).toEqual([['0.25', '0.74'], ['0.25', '0.73']]);
    const from = at(2026, 1);
    const cheap = explored(realEphemeris!, J2000_BODIES, SUN, tour, from, 4, false);
    expect([cheap.r.flyable, Math.max(...cheap.misses) > 3 * NEAR_ORBIT]).toEqual([true, true]);
    const near = explored(realEphemeris!, J2000_BODIES, SUN, tour, from, 4, true);
    expect([near.r.flyable, near.r.near]).toEqual([true, true]);
    for (const m of near.misses) expect(m).toBeLessThan(NEAR_ORBIT);
    // It takes more revolutions on the same orbits, not more burns: cost still counts.
    expect(near.r.result.totalDv).toBeLessThan(cheap.r.result.totalDv + 2e3);
    expect(near.r.result.totalDv).toBeGreaterThanOrEqual(cheap.r.result.totalDv - 20);
    // What is found is a chain as any other, flown the way its legs say.
    expect(evaluateChain(realEphemeris!, J2000_BODIES, ['earth', 'venus', 'venus', 'venus', 'mercury', 'venus'], near.r.times, { legs: near.r.legs }).totalDv).toBeCloseTo(near.r.result.totalDv, 3);
  }, 120_000);

  it('keep near in a made-up system too, and say so when none do', () => {
    const kessa = madeUp(KESSA), star = systemOf(kessa), ephem = twoBody(kessa);
    const tour = exploredTour(star, 'brenn', { to: 'aro', orbit: { rp: 0.45e11, ra: 1.65e11 } }, [[2, 1], { to: 'brenn' }]);
    const { r, misses } = explored(ephem, kessa, star, tour, 0, 12, true);
    expect([r.flyable, r.near]).toEqual([true, true]);
    for (const m of misses) expect(m).toBeLessThan(NEAR_ORBIT);
    // Orbits no leg between those bodies can be on.
    const none = explored(ephem, kessa, star, tour, 0, 2, { orbits: misses.map(() => ({ rp: 1e9, ra: 2e9 })), laps: misses.map(() => 0) });
    expect(none.r.near).toBe(false);
  }, 60_000);
});
