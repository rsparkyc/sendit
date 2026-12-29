/** The flight as planned (#351) of a real tour of Jupiter's moons (#310), flown by the core: its passes, and what is expected once a burn went a little off. */
import { describe, expect, it } from 'vitest';
import saved from '../../test/fixtures/moon-tour-flown.json';
import { loadTestCore } from './core-test-module';
import type { MissionPlan } from './mission-layer';
import { comesBy, samePass } from './pass-scale';
import { commanded, expectedPasses, passOff } from './profile';
import { flyProfile } from './profile-flight';

const engine = await loadTestCore();
const { plan, stops } = saved as unknown as { plan: MissionPlan; stops: { body: string; t: number; altitude: number }[] };
const radius = (p: { at: readonly number[] }) => Math.hypot(...p.at);

describe.skipIf(!engine)('a tour of moons as planned', () => {
  const flown = engine ? flyProfile(engine, commanded(plan)) : null!;
  const events = (p: MissionPlan) => { engine!.setTracking(null); return engine!.replayFull(p, 'sandbox', null, 1).result.events; };

  it('has every pass of the tour, each paired with itself', () => {
    for (const z of stops) expect(flown.passes.some((p) => p.body === z.body && Math.abs(p.t - z.t) < 600 && Math.abs(p.altitude - z.altitude) < 1e4), `${z.body} ${z.t}`).toBe(true);
    const now = expectedPasses(flown.passes, events(plan));
    flown.passes.forEach((p, i) => expect(passOff(p, now[i]!).onPlan).toBe(true));
  });

  it('with one burn 0.02 % longer, a later pass is the one meant or none', () => {
    const now = expectedPasses(flown.passes, events({ ...plan, burns: plan.burns.map((b, k) => (k === 7 ? { ...b, duration: b.duration * 1.0002 } : b)) }));
    const callisto = flown.passes.findIndex((p) => p.body === 'callisto'), i = (k: number) => callisto + k;
    expect(now.slice(0, i(3)).every((p) => p !== null)).toBe(true);
    expect(passOff(flown.passes[i(2)], now[i(2)]!).onPlan).toBe(false);
    now.forEach((p, k) => {
      if (!p) return;
      expect(radius(p)).toBeLessThanOrEqual(comesBy(p.body));
      expect(Math.abs(p.t - flown.passes[k].t)).toBeLessThanOrEqual(samePass(p.body));
    });
    // (The ship is somewhere else by then.)
    expect(now.slice(i(3)).filter((p) => p).length).toBeLessThan(5);
  });

  it('is drawn once round its last orbit, not for the year after it', () => {
    const last = plan.burns[plan.burns.length - 1];
    const end = flown.samples[flown.samples.length - 8] - (plan.epoch + last.start + last.duration);
    expect(end / 86400).toBeGreaterThan(1);
    expect(end / 86400).toBeLessThan(25);
  });
});
