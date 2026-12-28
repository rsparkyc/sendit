import { describe, expect, it } from 'vitest';
import { openingChain } from '../src/app/opening-chain';
import { flyable } from '../src/planning/chain-search';
import { evaluateChain } from '../src/planning/flyby';
import { J2000_BODIES } from '../src/physics/solar-system';
import { calendarToTdb } from '../src/app/time';
import { realEphemeris } from './helpers/real-world';

const DAY = 86400;
const at = (year: number, month = 1) => calendarToTdb({ year, month, day: 10, hour: 0, minute: 0, second: 0 });

describe('the chain the Flyby chain tab opens with', () => {
  it('leaves after the mission starts, and never long after', () => {
    for (let t = at(1951); t < at(2098); t += 37 * DAY) {
      const { times } = openingChain(t);
      const wait = (times[0] - t) / DAY;
      expect(wait).toBeGreaterThanOrEqual(4.4);
      expect(wait).toBeLessThan(620);
    }
  });

  // (The planet positions of a flight a few decades off take seconds to build, so here: the start of the sandbox and what is
  // around it. The whole range was looked at when the windows were chosen.)
  it.skipIf(!realEphemeris)('can be flown as it stands, with a small launch and a high pass', () => {
    for (const start of [at(2024, 9), at(2026, 3), at(2027), at(2028, 6), at(2030)]) {
      const { seq, times } = openingChain(start);
      realEphemeris!.ensure(times[0], times[2]);
      const r = evaluateChain(realEphemeris!, J2000_BODIES, seq, times);
      expect(flyable(r)).toBe(true);
      expect(r.totalDv).toBeLessThan(3.8e3);
      expect(r.flybys[0].rpPowered).toBeGreaterThan(6052e3 + 1000e3);
    }
  }, 60_000);
});
