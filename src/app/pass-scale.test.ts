import { describe, expect, it } from 'vitest';
import { withAim, type Aim } from './aims';
import { byChance, type KeptTour } from './kept-tour';
import type { TrajectoryEvent } from './mission-layer';
import { comesBy, samePass } from './pass-scale';
import { expectedPasses, meetsAims, passesOf, type Pass } from './profile';

const D = 86400;
const pass = (body: string, t: number, altitude = 5e5): Pass => ({ body, t, altitude, speed: 1e4, theta: 10, vinf: 5e3, impact: false, at: [2e6, 0, 0], leaves: null });
const ev = (body: string, t: number, distance: number): TrajectoryEvent => ({ kind: 'periapsis', body, t, distance, altitude: distance - 1.7e6, speed: 1e4, rel: [distance, 0, 0, 0, 1e4, 0], mass: 1 });

describe('what counts as a pass', () => {
  it('for the planets as before, for a moon by its own orbit, and never less than its sphere of influence', () => {
    for (const p of ['mercury', 'venus', 'earth', 'mars', 'jupiter', 'neptune']) expect([p, comesBy(p), samePass(p)]).toEqual([p, 2e9, 40 * D]);
    expect([comesBy('sun'), samePass('sun'), samePass('nothing known')]).toEqual([2e9, 40 * D, 40 * D]);
    expect(comesBy('io') / 1e6).toBeCloseTo(42.2, 0);
    expect(samePass('io') / D).toBeCloseTo(0.885, 2);
    expect(comesBy('moon') / 1e6).toBeGreaterThan(60);
    expect(samePass('moon') / D).toBeCloseTo(13.7, 0);
  });
  it('a poor pass of the Moon is still one; a revolution about Jupiter is no pass of Io', () => {
    expect(expectedPasses([pass('moon', 0)], [ev('moon', D, 5e7)])[0]?.t).toBe(D);
    expect(expectedPasses([pass('io', 0)], [ev('io', 0.3 * D, 1.6e9)])).toEqual([null]);
    expect(expectedPasses([pass('io', 0), pass('io', 5 * D)], [ev('io', 4.9 * D, 2e7), ev('io', 0.2 * D, 3e6)]).map((p) => p?.t)).toEqual([0.2 * D, 4.9 * D]);
  });
  it('aiming at one pass of Io leaves the aims at the others', () => {
    const at = (t: number, body = 'io'): Aim => ({ body, altitude: 3e5, theta: null, t });
    const aims = [at(10 * D), at(15 * D), at(40 * D), at(12 * D, 'callisto')];
    expect(withAim(aims, { ...at(15.3 * D), altitude: 9e5 }).map((a) => [a.body, a.t / D, a.altitude])).toEqual([['io', 10, 3e5], ['callisto', 12, 3e5], ['io', 15.3, 9e5], ['io', 40, 3e5]]);
    expect(withAim([at(100 * D, 'venus')], at(130 * D, 'venus'))).toHaveLength(1);
    // Two days late at Io is another time around.
    expect(meetsAims([pass('io', 1.8 * D, 3e5)], [at(0)])).toBe(false);
    expect(meetsAims([pass('venus', 1.8 * D, 3e5)], [at(0, 'venus')])).toBe(true);
  });
  it('a pass the tour does not have is by chance; one of a planet, or without a tour, never', () => {
    const tour = { body: 'jupiter', flown: { stops: [{ body: 'io', t: 10 * D }] } } as unknown as KeptTour;
    expect([pass('io', 10.01 * D), pass('io', 14 * D), pass('europa', 10 * D), pass('venus', 1)].map((p) => byChance(tour, p))).toEqual([false, true, true, false]);
    expect(byChance(null, pass('io', 0))).toBe(false);
  });
  it('is found among events in the order they come', () => {
    expect(passesOf([{ ...ev('io', 0, 2e6), kind: 'enter' }, ev('io', 1, 2e6)])).toHaveLength(1);
  });
});
