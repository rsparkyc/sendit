/**
 * The flight as planned (#351) flown by the real core: a flight under way to Jupiter by Venus, the Earth twice and Mars whose
 * link has only the aims, as it came in.
 */
import { describe, expect, it } from 'vitest';
import { loadTestCore } from './core-test-module';
import { WORLD_FINGERPRINT, type MissionPlan } from './mission-layer';
import { CHAIN_LINK } from './owner-chain-fixture';
import { asItStands, commanded, expectedPasses, meetsAims, passOff } from './profile';
import { flyProfile, PROFILE_POINTS } from './profile-flight';
import { parsePlanHash } from './share';

const engine = await loadTestCore();
const { plan: loaded, aims } = parsePlanHash(CHAIN_LINK, WORLD_FINGERPRINT);
const plan = loaded!;

describe.skipIf(!engine)('the flight as planned, flown', () => {
  const flown = engine ? flyProfile(engine, commanded(plan)) : null!;

  it('goes by every planet the link names, as high and on the side it was aimed', () => {
    expect(flown.passes.map((p) => p.body)).toEqual(['venus', 'earth', 'earth', 'mars', 'jupiter']);
    expect(meetsAims(flown.passes, aims)).toBe(true);
    expect(flown.passes[0].altitude / 1e3).toBeCloseTo(12650, -2);
    for (const p of flown.passes) expect(p.vinf).toBeGreaterThan(1000);
  });

  it('is the same whatever errors the burns turn out to have', () => {
    const other: MissionPlan = { ...plan, burns: plan.burns.map((b) => (b.seed ? { ...b, seed: '00000000000000ff' } : b)) };
    expect(commanded(other)).toEqual(commanded(plan));
    expect(JSON.stringify(commanded(plan))).not.toContain('seed');
  });

  it('is not the flight expected now, which misses Venus', () => {
    engine!.setTracking(null);
    const { events } = engine!.replayFull(plan, 'sandbox', null, 1).result;
    const now = expectedPasses(flown.passes, events);
    expect(now[0]!.altitude).toBeGreaterThan(4e8);
    expect(now.slice(1)).toEqual([null, null, null, null]);
    const off = passOff(flown.passes[0], now[0]!);
    expect(off.onPlan).toBe(false);
    expect(off.apart).toBeGreaterThan(4e8);
  });

  it('kept as it stands under way, it goes where the flight is expected to go now, and no further', () => {
    const f = flyProfile(engine!, asItStands(plan, [-1]));
    engine!.setTracking(null);
    const { events } = engine!.replayFull(plan, 'sandbox', null, 1).result;
    // (Venus is passed far off, but inside its sphere of influence.)
    expect(passOff(f.passes[0], expectedPasses(f.passes, events)[0]!).onPlan).toBe(true);
  });

  it('its path is of a bounded number of points, from the first burn on', () => {
    expect(flown.samples.length / 8).toBeLessThanOrEqual(PROFILE_POINTS);
    expect(flown.samples[0]).toBeGreaterThanOrEqual(plan.epoch + plan.burns[0].start - 1);
  });

  it('a plan with a correction in it is not taken for the one planned', () => {
    const more = { ...plan, burns: [plan.burns[0], { ...plan.burns[0], start: plan.burns[0].start + 40 * 86400, duration: 1 }, ...plan.burns.slice(1)] };
    expect(meetsAims(flyProfile(engine!, commanded(more)).passes, aims)).toBe(false);
  });
});
