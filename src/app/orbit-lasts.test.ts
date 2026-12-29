/** Passes too low on the way, and orbits that do not stay up (orbit-lasts.ts), read from made-up replays. */
import { describe, expect, it } from 'vitest';
import type { MissionPlan } from './mission-layer';
import { orbitLasts, tooLow, type Flown, type FlownEvent } from './orbit-lasts';
import { BODY_DATA } from './physics';
import { minFlybyAltitude } from './planning-layer';

const DAY = 86400;
const safe = (id: string) => minFlybyAltitude(BODY_DATA.find((b) => b.id === id)!);
const event = (kind: string, body: string, t: number, altitude: number): FlownEvent => ({ kind, body, t, altitude });
const about = ['jupiter', 'io', 'ganymede'];

describe('a pass too low', () => {
  it('is found at the planet and at any moon, the first one, whichever way it is met', () => {
    const fine = [event('periapsis', 'jupiter', 10, safe('jupiter') + 1e4), event('periapsis', 'io', 20, safe('io') + 1e3), event('apoapsis', 'io', 25, 0)];
    expect(tooLow(fine, about, 0, 100)).toBeNull();
    const io = event('periapsis', 'io', 30, safe('io') - 5e3);
    const back = event('periapsis', 'jupiter', 40, safe('jupiter') - 5e4);
    expect(tooLow([...fine, io, back], about, 0, 100)).toEqual({ body: 'io', t: 30, altitude: safe('io') - 5e3, lowest: safe('io') });
    expect(tooLow([...fine, back], about, 0, 100)).toMatchObject({ body: 'jupiter', t: 40 });
    expect(tooLow([event('impact', 'ganymede', 50, 0)], about, 0, 100)).toMatchObject({ body: 'ganymede', altitude: 0 });
  });
  it('counts only from the arrival to the last orbit, for the bodies there, and not where lower was asked for', () => {
    const e = [event('periapsis', 'jupiter', 40, 1e5), event('periapsis', 'earth', 5, 1e3)];
    expect(tooLow(e, about, 0, 39)).toBeNull();
    expect(tooLow(e, about, 41, 100)).toBeNull();
    expect(tooLow(e, about, 0, 100, { jupiter: 1e5 })).toBeNull();
    expect(tooLow(e, about, 0, 100)).not.toBeNull();
  });
});

describe('an orbit that lasts', () => {
  const plan = { epoch: 0, duration: 1 } as MissionPlan;
  const run = (r: Partial<Flown>) => orbitLasts(() => ({ outcome: 'completed', finalT: 365 * DAY, finalState: [], events: [], ...r }), () => 5e5, plan, 'ganymede', 0);
  const low = (d: number, h: number) => event('periapsis', 'ganymede', d * DAY, h);
  it('stays up all the time', () => {
    expect(run({ events: [low(1, 3e5), low(2, 2e5)] })).toMatchObject({ ok: true, days: 365, lowest: 2e5, hits: null });
    expect(run({ events: [low(1, 3e5), low(2, 1e4)] }).ok).toBe(false);
  });
  it('says what it runs into, and when', () => {
    expect(run({ outcome: 'impact', finalT: 1.5 * DAY, events: [low(1, 3e5), event('impact', 'ganymede', 1.5 * DAY, 0)] })).toMatchObject({ ok: false, days: 1.5, lowest: 0, hits: 'ganymede' });
  });
});
