/** The rest of a flyby chain once some of it is flown (src/planning/chain-rest.ts): what a day costs, and the best dates from there. */
import { beforeAll, describe, expect, it } from 'vitest';
import type { ChebyshevEphemeris } from '../src/physics/chebyshev-ephemeris';
import { J2000_BODIES } from '../src/physics/solar-system';
import { headStart, restOfChain, type FlownChain } from '../src/planning/chain-rest';
import { evaluateChain, type LegSpec } from '../src/planning/flyby';
import { realEphemeris } from './helpers/real-world';

const DAY = 86400;
let ephem: ChebyshevEphemeris;

/** Earth, Venus, Earth, 2:1 return, Mars, Jupiter: 4,931 m/s, and past Mars as low as it may be. */
const seq = ['earth', 'venus', 'earth', 'earth', 'mars', 'jupiter'];
const times = [881330789.98, 897685427.21, 919579294.64, 982695778.5, 990513879.83, 1062226924.48];
const legs: LegSpec[] = [{}, {}, { resonance: { m: 2, n: 1 }, crank: 3.13287 }, {}, {}];
const opts = { arrivalOrbit: { kind: 'flyby' as const } };
const soi = [9.2e8, 6.2e8, 9.2e8, 9.2e8, 5.8e8, 4.8e10];
const chain = (c: Partial<FlownChain>): FlownChain => ({ seq, times, legs, soi, arrival: 72e6, at: 3, ...c });
const rest = (c: Partial<FlownChain>, leg?: (t: number) => number) => restOfChain(ephem, J2000_BODIES, chain(c), opts, leg);

describe('head start', () => {
  it('hours at the Earth, weeks at Jupiter, and little for a fast pass', () => {
    expect(headStart(3.986e14, 9000, 7e6, 9.2e8) / 3600).toBeGreaterThan(0.1);
    expect(headStart(3.986e14, 9000, 7e6, 9.2e8) / 3600).toBeLessThan(12);
    const jupiter = headStart(1.26687e17, 6000, 72e6, 4.8e10) / DAY;
    expect(jupiter).toBeGreaterThan(10);
    expect(jupiter).toBeLessThan(60);
    expect(headStart(1.26687e17, 20000, 72e6, 4.8e10) / DAY).toBeLessThan(jupiter / 5);
  });
});

describe.skipIf(!realEphemeris)('the rest of a chain', () => {
  beforeAll(() => {
    ephem = realEphemeris!;
    ephem.ensure(times[0], 0);
  }, 600_000);

  it('a day late at a pass that can turn the ship no further costs hundreds of m/s', () => {
    const at = (days: number) => rest({ met: true, times: times.map((t, i) => (i === 4 ? t + days * DAY : t)) }).cost;
    const best = Math.min(at(-0.2), at(0), at(0.2));
    expect(best).toBeLessThan(150);
    expect(at(2) - best).toBeGreaterThan(400);
    expect(at(4)).toBeGreaterThan(at(2));
  });

  it('a leg that is cheaper when late still arrives when the rest takes least', () => {
    // 90 m/s saved for each day late.
    const r = rest({}, (t) => 400 - (90 * (t - times[4])) / DAY);
    expect(r.result).not.toBeNull();
    expect(Math.abs(r.times[4] - times[4])).toBeLessThan(DAY);
    // Where a day costs more in the leg than in all that follows, the leg has its way.
    const own = rest({}, (t) => (2000 * Math.abs(t - times[4] - DAY)) / DAY);
    expect(Math.abs(own.times[4] - times[4] - DAY)).toBeLessThan(0.1 * DAY);
  });

  it('what was flown is kept, and nothing is later than the mission may last', () => {
    const r = rest({ latest: times[5] + DAY });
    expect(r.times.slice(0, 4)).toEqual(times.slice(0, 4));
    expect(r.times[5]).toBeLessThanOrEqual(times[5] + DAY);
  });

  it('without head starts, and none held, a chain is what it was', () => {
    const a = evaluateChain(ephem, J2000_BODIES, seq, times, { ...opts, legs });
    const b = evaluateChain(ephem, J2000_BODIES, seq, times, { ...opts, legs, headStart: times.map(() => 0) });
    expect(b.totalDv).toBe(a.totalDv);
    expect(b.times).toEqual(a.times);
  });
});
