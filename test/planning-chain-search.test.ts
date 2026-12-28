/** Dates for a flyby chain (src/planning/chain-search.ts), on the real ephemeris. */
import { beforeAll, describe, expect, it } from 'vitest';
import { calendarToTdb } from '../src/app/time';
import { J2000_BODIES } from '../src/physics/solar-system';
import { aimMiss, flightTimes, flyable, searchChainDates, type DateSearch } from '../src/planning/chain-search';
import { evaluateChain, type ChainOptions, type LegSpec } from '../src/planning/flyby';
import { realEphemeris } from './helpers/real-world';

const DAY = 86400;
const YEAR = 365.25 * DAY;
const at = (year: number, month: number, day = 1) => calendarToTdb({ year, month, day, hour: 0, minute: 0, second: 0 });
const auto: LegSpec = { type: 'auto' };
/** Hohmann times, days, and a year of the planet for a leg back to it. */
const REF: Record<string, number> = { 'earth venus': 146, 'venus earth': 146, 'venus mercury': 76, 'earth earth': 365, 'venus venus': 225, 'earth jupiter': 997, 'venus mars': 217 };
const range = { from: at(2026, 1), to: at(2034, 6) };

function search(seq: string, mid: number, years: number, more: Partial<DateSearch> = {}, opts: ChainOptions = {}) {
  const ids = seq.split(' ');
  const tof = ids.slice(1).map((id, i) => flightTimes(REF[`${ids[i]} ${id}`] * DAY, 0, 0));
  return searchChainDates(realEphemeris!, J2000_BODIES, ids, { from: mid - years * YEAR, to: mid + years * YEAR, tof, range, ...more }, { legs: ids.slice(1).map(() => auto), ...opts });
}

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
