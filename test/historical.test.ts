/**
 * The shipped historical missions (src/mission/historical.ts): each pre-built
 * plan replays exactly as solved (same digest), completes, and passes its
 * flybys near the historical dates. Regenerate with test/historical-solve.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { HISTORICAL } from '../src/mission/historical';
import solved from '../src/mission/data/historical-plans.json';
import { replay } from '../src/mission/replay';
import { realWorld } from './helpers/real-world';

const { world } = realWorld();
const DAY = 86400;
const data = solved as unknown as Record<string, { digest: string }>;

describe('historical missions', () => {
  it('are both shipped', () => {
    expect(HISTORICAL.map((h) => h.id)).toEqual(['messenger', 'parker']);
  });
  for (const h of HISTORICAL) {
    it(`${h.id} replays as solved and keeps its flyby dates`, () => {
      const r = replay(h.plan, world);
      expect(r.outcome).toBe('completed');
      expect(r.digest).toBe(data[h.id].digest);
      for (const e of h.events) {
        const hist = Date.parse(e.historicalDate);
        const got = Date.UTC(2000, 0, 1, 12) + (e.t - 64.184) * 1000;
        expect(Math.abs(got - hist) / 1000 / DAY, e.label).toBeLessThan(e.body === 'sun' ? 3 : 1);
        // The event really is in the replay: a periapsis of that body at that time.
        const ev = r.events.find((x) => x.kind === 'periapsis' && x.body === e.body && x.t === e.t);
        expect(ev, e.label).toBeDefined();
        expect(Math.abs(ev!.altitude / 1e3 - e.altitudeKm)).toBeLessThan(0.1);
      }
    }, 600_000);
  }
});
