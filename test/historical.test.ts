/**
 * The shipped historical missions (src/mission/historical.ts): each pre-built
 * plan replays exactly as solved (same digest), completes, and passes its
 * flybys near the historical dates. Regenerate with test/historical-repair.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { HISTORICAL } from '../src/mission/historical';
import { PHYSICS_MODEL } from '../src/mission/world';
import solved from '../src/mission/data/historical-plans.json' with { type: 'json' };
import { coreEngine } from './helpers/real-world';
import { REPLAY_SAMPLE_STRIDE } from '../src/app/mission-layer';

const DAY = 86400;
const data = solved as unknown as Record<string, { digest: string }>;

describe('historical missions', () => {
  it('are both shipped', () => {
    expect(HISTORICAL.map((h) => h.id)).toEqual(['messenger', 'parker', 'l1-station']);
    expect(HISTORICAL.map((h) => h.hypothetical)).toEqual([false, false, true]);
  });
  for (const h of HISTORICAL) {
    it.skipIf(!coreEngine)(`${h.id} replays as solved and keeps its flyby dates`, () => {
      expect(h.plan.model).toBe(PHYSICS_MODEL);
      expect(h.plan.burns.every((b) => b.seed !== undefined)).toBe(true); // flown, with this model's errors
      const r = coreEngine!.replayFull(h.plan, '-', null, 1).result;
      expect(r.outcome).toBe('completed');
      expect(r.stages.at(-1)!.propellantLeft).toBeGreaterThan(1); // no burn was cut short
      expect(r.digest).toBe(data[h.id].digest);
      for (const e of h.events) {
        const hist = Date.parse(e.historicalDate);
        const got = Date.UTC(2000, 0, 1, 12) + (e.t - 64.184) * 1000;
        expect(Math.abs(got - hist) / 1000 / DAY, e.label).toBeLessThan(e.body === 'sun' ? 3 : 1);
        // The event really is in the replay: a periapsis of that body at that time.
        const ev = r.events.find((x: (typeof r.events)[number]) => x.kind === 'periapsis' && x.body === e.body && x.t === e.t);
        expect(ev, e.label).toBeDefined();
        expect(Math.abs(ev!.altitude / 1e3 - e.altitudeKm)).toBeLessThan(0.1);
      }
      if (h.id === 'messenger') {
        // Captured: its orbit at the end is near the 200 x 15 193 km of the real insertion.
        const last = (kind: string) => r.events.filter((x: (typeof r.events)[number]) => x.body === 'mercury' && x.kind === kind).at(-1)!.altitude / 1e3;
        console.log(`messenger's last orbit: ${last('periapsis').toFixed(0)} x ${last('apoapsis').toFixed(0)} km`);
        expect(Math.abs(last('periapsis') - 200)).toBeLessThan(100);
        expect(Math.abs(last('apoapsis') - 15_193)).toBeLessThan(1_500);
      }
    }, 600_000);
  }
});

describe('hypothetical L1 station', () => {
  const h = HISTORICAL.find((x) => x.id === 'l1-station')!;
  const info = (solved as unknown as Record<string, { l1: { arrival: number; holdDays: number } }>)['l1-station'].l1;
  it.skipIf(!coreEngine)('launches from Cape Canaveral and holds at Earth–Moon L1 for 60 days on under 8 m/s of trims, after a course correction', async () => {
    const { fromL1 } = await import('./helpers/l1-point');
    expect(h.plan.start.kind === 'launch' && h.plan.start.site).toBe('cape-canaveral');
    const { result: r, samples } = coreEngine!.replayFull(h.plan, '-', null, 8);
    expect(r.outcome).toBe('completed');
    expect(info.holdDays).toBe(60);
    expect(r.finalT - info.arrival).toBeGreaterThanOrEqual(60 * DAY - 1);
    // Burns: the injection (upper stage), the insertion (main engine), then trims on the small thruster.
    const trims = r.burns.map((b, i) => ({ b, p: h.plan.burns[i] })).filter((x) => x.p.engine === 1 && x.p.stage === 2);
    const insertion = r.burns.find((_, i) => h.plan.burns[i].engine === 0 && h.plan.burns[i].stage === 2)!;
    expect(insertion.deltaV).toBeLessThan(800);
    // On the way, the correction of the injection's error (an ordinary one: about 10 m/s); then holding the station, which
    // includes trimming out the insertion's error over the first days.
    const at = h.plan.burns.find((b) => b.engine === 0 && b.stage === 2)!.start;
    const sum = (xs: typeof trims) => xs.reduce((a, x) => a + x.b.deltaV, 0);
    expect(sum(trims.filter((x) => x.p.start < at))).toBeLessThan(15);
    expect(sum(trims.filter((x) => x.p.start > at))).toBeLessThan(8);
    let worstEarly = 0, worstAfter = 0;
    for (let i = 0; i < samples.length; i += REPLAY_SAMPLE_STRIDE) {
      const t = samples[i];
      if (t < info.arrival + 600) continue;
      const d = fromL1(t, samples.subarray(i + 1, i + 7)).d;
      if (t < info.arrival + 10 * DAY) worstEarly = Math.max(worstEarly, d);
      else worstAfter = Math.max(worstAfter, d);
    }
    // Within 500 km of L1 from the insertion on, and within 5 km from day 10, once the arrival error is trimmed out.
    expect(worstEarly).toBeLessThan(500e3);
    expect(worstAfter).toBeLessThan(5e3);
    console.log(`L1: worst ${(worstEarly / 1e3).toFixed(1)} km in the first 10 days, ${(worstAfter / 1e3).toFixed(2)} km after`);
  }, 600_000);
});
