/** Passes at the planned height that leave for somewhere else: the owner's flight by Venus, and the same for moons, captures and last passes. */
import { describe, expect, it } from 'vitest';
import saved from '../../test/fixtures/moon-tour-flown.json';
import { loadTestCore } from './core-test-module';
import { WORLD_FINGERPRINT, type MissionPlan, type TrajectoryEvent } from './mission-layer';
import { AT_EARTH, AT_VENUS, EARLY_LINK } from './owner-chain-fixture';
import { leavingLimit, velocityOut } from './pass-leaving';
import { orbitSpeed } from './pass-scale';
import { BODIES } from './physics';
import { commanded, expectedPasses, passesOff, type Pass, type PlannedFlight } from './profile';
import { flyProfile } from './profile-flight';
import { restText } from './profile-ui';
import { explainPass, nowLabel, offText, type PassPair } from './profile-view';
import { parsePlanHash } from './share';

const HOUR = 3600, DAY = 86400;
const engine = await loadTestCore();
const pairsOf = (planned: readonly Pass[], now: readonly (Pass | null)[]): PassPair[] => {
  const off = passesOff(planned, now);
  return planned.map((p, i) => ({ planned: p, now: now[i], off: off[i] }));
};
const fly = (p: MissionPlan) => { engine!.setTracking(null); return engine!.replayFull(p, 'sandbox', null, 1).result.events; };

describe.skipIf(!engine)('the flight whose correction was made by hand', () => {
  const link = parsePlanHash(EARLY_LINK, WORLD_FINGERPRINT), plan = link.plan!, now = plan.now!;
  const planned = engine ? flyProfile(engine, link.profile as PlannedFlight).passes : [];
  const pairs = (burns: MissionPlan['burns']) => pairsOf(planned, expectedPasses(planned, fly({ ...plan, burns })));
  const label = (p: PassPair) => nowLabel(p as PassPair & { now: Pass }, '');

  it('as it is: Venus is not on plan, and the label says why', () => {
    const p = pairs(plan.burns);
    expect(p[0].off).toMatchObject({ asAimed: true, onPlan: false });
    expect(p[0].off!.astray!.cost).toBeGreaterThan(200); // (a new third burn costs 190 m/s more than the planned one)
    expect(p[0].off!.astray!.cost).toBeLessThan(270);
    expect(label(p[0])).toMatch(/^Venus pass now: 12,869 km alt · 9 h early, leaves 2\d0 m\/s off plan$/);
    expect(explainPass(p[0])).toContain('goes elsewhere');
    expect(restText(p, now)).toMatch(/^Venus is passed at the planned height, but .*Correct for Venus again/);
  });

  it('corrected for Venus: on plan, though the later burns are the old ones and the Earth is off', () => {
    const p = pairs([plan.burns[0], AT_VENUS, ...plan.burns.slice(2)]);
    expect(label(p[0])).toMatch(/^Venus pass now: 12,65\d km alt · on plan$/);
    expect(p[1].off?.onPlan ?? false).toBe(false);
    expect(restText(p, now)).toMatch(/^The burns after Venus were worked out for the flight as planned/);
  });

  it('through Venus straight at the Earth: early, and no trouble', () => {
    const p = pairs([plan.burns[0], AT_EARTH, ...plan.burns.slice(3)]);
    expect(p[0].off!.t).toBeLessThan(-5 * HOUR);
    expect(offText(p[0])).toBe('on plan');
    expect(offText(p[1])).toBe('on plan');
  });

  it('with the third burn worked out again for it, the plan is met', () => {
    const now = expectedPasses(planned, fly(plan)), reached = [now[0], planned[1], null, null, null];
    expect(passesOff(planned, reached)[0]!.onPlan).toBe(true);
  });

  it('as the last pass planned, it only has to be as high and on the side', () => {
    expect(passesOff(planned.slice(0, 1), expectedPasses(planned, fly(plan)).slice(0, 1))[0]!.onPlan).toBe(true);
  });
});

describe('leaving a body', () => {
  it('the velocity far away is where the ship really goes', () => {
    // A flyby in a plane, incoming along +x: it leaves turned by 2 asin(1/e), as fast as it came.
    const mu = 3.25e14, rp = 1.87e7, w = 4550, e = 1 + (rp * w * w) / mu, vp = Math.sqrt(w * w + (2 * mu) / rp);
    const out = velocityOut([rp, 0, 0], [0, vp, 0], mu)!;
    expect(Math.hypot(...out)).toBeCloseTo(w, 6);
    expect(out[0] / w).toBeCloseTo(-1 / e, 9);
    expect(out[1]).toBeGreaterThan(0);
    expect(velocityOut([rp, 0, 0], [0, 0.5 * Math.sqrt(mu / rp), 0], mu)).toBeNull();
  });

  it('may be off by what the height allows, or by a little of the speed of the body', () => {
    const at = (body: string, altitude: number, vinf: number | null) => leavingLimit({ body, altitude, vinf, t: 0, leaves: null }, Math.max(1e4, 0.05 * altitude));
    expect(at('venus', 1.265e7, 4552)).toBeCloseTo(86, 0);
    expect(at('mars', 1.5e5, 16542)).toBeCloseTo(orbitSpeed('mars')! / 1000, 6);
    expect(at('io', 4.42e6, 1305)).toBeGreaterThan(orbitSpeed('io')! / 1000);
    expect(at('callisto', 1.74e5, 11000)).toBeCloseTo(8.2, 1);
  });

  const pass = (body: string, t: number, leaves: Pass['leaves']): Pass => ({ body, t, altitude: 5e5, speed: 1e4, theta: 10, vinf: 5e3, impact: false, at: [2e6, 0, 0], leaves });
  const off = (a: Pass[], b: (Pass | null)[]) => pairsOf(a, b).map(offText);

  it('of a moon: minutes count there, and seconds do not', () => {
    const plan = [pass('io', 0, [2e4, 0, 0]), pass('callisto', 10 * DAY, [5e3, 0, 0])];
    expect(off(plan, [pass('io', 10, [2e4, 0, 0]), null])[0]).toBe('on plan');
    expect(off(plan, [pass('io', 40 * 60, [2e4, 0, 0]), null])[0]).toBe('40 min late, leaves 56 m/s off plan');
    expect(off(plan, [pass('io', 0, [2e4, 300, 0]), null])[0]).toBe('leaves 300 m/s off plan');
    expect(off(plan, [pass('io', 40 * 60, [2e4, 300, 0]), plan[1]])[0]).toBe('on plan');
  });

  it('or not leaving it: an arrival into orbit that flies on, or comes too late for the moon after it', () => {
    const plan = [pass('jupiter', 0, 'stays'), pass('jupiter', 30 * DAY, 'stays'), pass('callisto', 35 * DAY, [5e3, 0, 0])];
    expect(off(plan, [pass('jupiter', -9 * HOUR, [5e3, 0, 0]), null, null])[0]).toBe('9 h early, flies on, off plan');
    expect(off(plan, [pass('jupiter', -9 * HOUR, 'stays'), null, null])[0]).toBe('9 h early, off plan');
    expect(off(plan, [pass('jupiter', 60, 'stays'), null, null])[0]).toBe('on plan');
    // Nothing after it: any time will do, but it must stay.
    expect(off(plan.slice(0, 1), [pass('jupiter', -9 * HOUR, 'stays')])[0]).toBe('on plan');
    expect(off(plan.slice(0, 1), [pass('jupiter', 0, [5e3, 0, 0])])[0]).toBe('flies on, off plan');
    expect(off([pass('mars', 0, [5e3, 0, 0])], [pass('mars', 0, 'stays')])[0]).toBe('stays in orbit, off plan');
  });

  it('a flight that ends at the body is judged by the pass alone', () => {
    const plan = [pass('venus', 0, [5e3, 0, 0]), pass('earth', 200 * DAY, null)];
    expect(off(plan, [pass('venus', 0, null), null])[0]).toBe('on plan');
  });

  it('every body of the list has a speed to go by, but the one in the middle', () => {
    expect(BODIES.filter((b) => orbitSpeed(b.id) === null).map((b) => b.id)).toEqual(['sun']);
  });
});

describe.skipIf(!engine)('a tour of moons', () => {
  const { plan } = saved as unknown as { plan: MissionPlan };
  const passes = (events: readonly TrajectoryEvent[], of: readonly Pass[]) => pairsOf(of, expectedPasses(of, events));
  const planned = engine ? flyProfile(engine, commanded(plan)).passes : [];
  const jupiter = planned.findIndex((p) => p.body === 'jupiter');

  it('goes into orbit at Jupiter and leaves every moon', () => {
    expect(planned[jupiter].leaves).toBe('stays');
    for (const p of planned) if (BODIES.find((b) => b.id === p.body)?.parentId === 'jupiter') expect(p.leaves, p.body).toHaveLength(3);
  });

  it('without the burn that captures it, it flies on from Jupiter, which is not on plan', () => {
    const k = plan.burns.reduce((a, b, i) => (Math.abs(plan.epoch + b.start - planned[jupiter].t) < Math.abs(plan.epoch + plan.burns[a].start - planned[jupiter].t) ? i : a), 0);
    const p = passes(fly({ ...plan, burns: plan.burns.slice(0, k) }), planned)[jupiter];
    expect(p.now!.leaves).toHaveLength(3);
    expect(p.off!.onPlan).toBe(false);
  });
});
