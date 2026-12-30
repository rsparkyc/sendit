import { describe, expect, it, vi } from 'vitest';
import type { MissionPlan, PlanBurn, TrajectoryEvent } from './mission-layer';
import { WORLD_FINGERPRINT } from './mission-layer';
import { CHAIN_LINK } from './owner-chain-fixture';
import { asItStands, cleanProfile, commanded, decodeProfile, encodeProfile, expectedPasses, meetsAims, passesOf, passOff, sameProfile, type Pass, type PlannedFlight } from './profile';
import { ProfileKeeper } from './profile-keeper';
import type { FlownProfile } from './profile-flight';
import { capped } from './profile-flight';
import { parsePlanHash, parseSavedEditor, planHash, serializeEditor } from './share';
import { Store, type AppState } from './store';

const link = parsePlanHash(CHAIN_LINK, WORLD_FINGERPRINT);
const plan = link.plan!;
const at = <T>(xs: readonly T[], i: number, x: T): T[] => xs.map((y, j) => (j === i ? x : y));
/** With a correction after the burn flown, and the next burn worked out again. */
const corrected: MissionPlan = { ...plan, burns: [plan.burns[0], { ...plan.burns[1], start: plan.burns[0].start + 30 * 86400, duration: 3 }, { ...plan.burns[1], duration: plan.burns[1].duration * 1.01 }, ...plan.burns.slice(2)] };

describe('the flight as planned beside the plan', () => {
  it('has no clock and no seeds', () => {
    const p = commanded(plan).plan;
    expect(p.now).toBeUndefined();
    expect(p.burns.some((b) => b.seed !== undefined)).toBe(false);
    expect(p.burns.map((b) => b.start)).toEqual(plan.burns.map((b) => b.start));
  });

  it('comes back from a link exactly, from any plan it lies beside', () => {
    const cases: [PlannedFlight, MissionPlan][] = [
      [commanded(plan), plan], [commanded(plan), corrected], [commanded(plan), { ...plan, duration: plan.duration + 86400 }],
      [commanded(plan), { ...plan, burns: plan.burns.slice(0, 1) }], [asItStands(plan, [3]), plan], [asItStands(plan, [-1]), corrected],
      // Rewound and fired again: another error.
      [asItStands(plan, [-1]), { ...plan, burns: at<PlanBurn>(plan.burns, 0, { ...plan.burns[0], seed: '0123456789abcdef' }) }],
    ];
    for (const [f, beside] of cases) expect(sameProfile(decodeProfile(encodeProfile(f, beside), beside), f)).toBe(true);
    expect(decodeProfile(encodeProfile('none', plan), plan)).toBe('none');
  });

  it('adds little to a link: a few characters, or the burns the plan no longer has', () => {
    expect(encodeProfile(commanded(plan), plan)!.length).toBeLessThan(20);
    expect(encodeProfile(commanded(plan), corrected)!.length).toBeLessThan(planHash('sandbox', plan)!.length);
    expect(encodeProfile(commanded(plan), corrected)).toMatch(/^[\w.-]+$/); // (nothing to escape)
  });

  it('leaves the plan in the link as it is, and an older link has none', () => {
    const with_ = planHash('sandbox', plan, [], link.aims, [], commanded(plan))!;
    expect(with_.startsWith(planHash('sandbox', plan, [], link.aims)!)).toBe(true);
    expect(sameProfile(parsePlanHash(with_, WORLD_FINGERPRINT).profile, commanded(plan))).toBe(true);
    expect(link.profile).toBeNull();
  });

  it('is kept in storage, and anything unusable is none', () => {
    const s = parseSavedEditor(serializeEditor('sandbox', plan, [], [], [], [], commanded(plan)))!;
    expect(sameProfile(s.profile!, commanded(plan))).toBe(true);
    expect(parseSavedEditor(serializeEditor('sandbox', plan, []))!.profile).toBeNull();
    for (const x of [1, {}, { plan: {}, levels: [] }, { plan, levels: [1, 2, 3, 4, 5, 6, 7, 8, 9] }, { plan: { ...plan, burns: [{}] }, levels: [] }]) expect(cleanProfile(x, plan)).toBeNull();
    for (const x of ['', 'y', '.9', '.0_1.zz', 'q.0', '.o']) expect(decodeProfile(x, plan)).toBeNull();
  });
});

const ev = (kind: TrajectoryEvent['kind'], body: string, t: number, rel = [2e7, 0, 0, 0, 1.2e4, 0]): TrajectoryEvent => ({ kind, body, t, distance: 2e7, altitude: 2e7 - 6.05e6, speed: 1.2e4, rel, mass: 1 });
const slow = [2e7, 0, 0, 0, 1e3, 0];

describe('passes', () => {
  it('are of bodies come to: not of the orbit it starts in, and once of one it stays in', () => {
    const list = passesOf([
      ev('periapsis', 'earth', 1, slow), ev('periapsis', 'moon', 2), ev('exit', 'earth', 3), ev('periapsis', 'mercury', 4),
      ev('enter', 'venus', 5), ev('periapsis', 'venus', 6), ev('exit', 'venus', 7), ev('enter', 'mars', 8), ev('periapsis', 'mars', 9, slow), ev('periapsis', 'mars', 10, slow),
    ]);
    expect(list.map((p) => [p.body, p.t])).toEqual([['venus', 6], ['mars', 9]]);
  });
  it('coming back to the Earth from the Moon is one', () => {
    const list = passesOf([ev('periapsis', 'earth', 1, slow), ev('enter', 'moon', 2), ev('periapsis', 'moon', 3), ev('exit', 'moon', 4), ev('periapsis', 'earth', 5, slow)]);
    expect(list.map((p) => p.body)).toEqual(['moon', 'earth']);
  });
  it('one that comes late is held against its own, by what is seen from the body', () => {
    const day = 86400;
    const planned = passesOf([ev('enter', 'venus', 0), ev('periapsis', 'venus', 100 * day), ev('periapsis', 'venus', 110 * day)]);
    const now = expectedPasses(planned, [ev('periapsis', 'venus', 101 * day), ev('periapsis', 'venus', 400 * day)]);
    expect(now[0]!.t).toBe(101 * day);
    expect(now[1]).toBeNull();
    const off = passOff(planned[0], now[0]!);
    expect(off).toMatchObject({ apart: 0, altitude: 0, t: day, onPlan: true });
  });
  it('one as high but on the other side is not on plan', () => {
    const p = passesOf([ev('enter', 'venus', 0), ev('periapsis', 'venus', 1)])[0];
    const q: Pass = { ...p, theta: (p.theta! + 180) % 360, at: [-2e7, 0, 0] };
    expect(passOff(p, q)).toMatchObject({ onPlan: false, apart: 4e7 });
    expect(meetsAims([p], [{ body: 'venus', altitude: p.altitude, theta: p.theta, t: 1 }])).toBe(true);
    expect(meetsAims([p], [{ body: 'venus', altitude: p.altitude, theta: q.theta, t: 1 }])).toBe(false);
    expect(meetsAims([p], [])).toBe(false);
  });
  it('a long path is thinned to a cap with its ends', () => {
    const x = Float64Array.from({ length: 8000 }, (_, i) => i);
    const y = capped(x, 100);
    expect(y.length).toBe(800);
    expect([y[0], y[792]]).toEqual([0, 7992]);
  });
});

describe('ProfileKeeper', () => {
  const good: FlownProfile = { samples: new Float64Array(16), passes: link.aims.map((a) => ({ body: a.body, t: a.t, altitude: a.altitude, theta: a.theta, speed: 1, vinf: 1, impact: false, at: [1, 0, 0], leaves: null })) };
  const rig = (over: Partial<AppState>, answer: FlownProfile) => {
    const store = new Store({ missionId: 'sandbox', plan, aims: link.aims, profile: null, planned: null, plannedState: 'none', selectedPass: null, ...over } as unknown as AppState);
    const fly = vi.fn(() => ({ done: Promise.resolve(answer), stop: () => {} }));
    new ProfileKeeper(store, fly);
    return { store, fly };
  };
  const later = () => new Promise((r) => setTimeout(r, 0));

  it('works out what a flight under way was planned to do, and keeps it through a correction', async () => {
    const { store, fly } = rig({}, good);
    await later();
    expect(sameProfile(store.get().profile, commanded(plan))).toBe(true);
    expect(store.get().plannedState).toBe('ready');
    store.set({ plan: corrected });
    await later();
    expect(sameProfile(store.get().profile, commanded(plan))).toBe(true);
    expect(fly).toHaveBeenCalledTimes(1);
  });
  it('says when it cannot, and asks again only for other burns', async () => {
    const { store, fly } = rig({}, { ...good, passes: [] });
    await later();
    expect(store.get()).toMatchObject({ profile: null, planned: null, plannedState: 'lost' });
    store.set({ plan: { ...plan } });
    await later();
    expect(fly).toHaveBeenCalledTimes(1);
  });
  it('makes up none for a flight not begun, one without aims, or one taken away', async () => {
    for (const over of [{ plan: commanded(plan).plan }, { aims: [] }, { profile: 'none' as const }]) {
      const { store, fly } = rig(over, good);
      await later();
      expect(fly).not.toHaveBeenCalled();
      expect(store.get().plannedState).toBe('none');
    }
  });
});
