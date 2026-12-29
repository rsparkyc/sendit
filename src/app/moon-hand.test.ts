// Tours of moons built by hand (moon-hand.ts) and kept beside the plan (kept-tour.ts).
import { describe, expect, it } from 'vitest';
import { cleanTour, followTour, markOf, revived, stopName, stopOfBurn, tourLine, type KeptTour } from './kept-tour';
import type { MissionPlan, PlanBurn } from './mission-layer';
import { cutTour, moreTime, plainAsk, refusalText, wishesOf, without } from './moon-hand';
import { tourFor, type SavedEditor } from './share';
import type { MoonAsk, MoonStop, MoonTour } from './moon-types';

const D = 86400;
const stop = (o: Partial<MoonStop>): MoonStop => ({ kind: 'pass', body: 'ganymede', t: 0, altitude: 1e6, vInf: 6e3, after: null, pass: null, chosen: false, burns: [], ...o });
const leg = (t0: number, burn: number) => ({ t0, t1: t0 + 10 * D, burn });
const tour = (): MoonTour => ({
  stops: [stop({ kind: 'capture', body: 'jupiter', vInf: 5e3 }), stop({ body: 'callisto', t: 10 * D }), stop({ body: 'io', t: 20 * D }), stop({ body: 'io', t: 30 * D }),
    stop({ kind: 'goal', body: 'ganymede', t: 40 * D, burns: [{ kind: 'correction', index: null, t: 35 * D, dv: 2, planned: 2 }, { kind: 'goal', index: null, t: 40 * D, dv: 300, planned: 300 }] })],
  dv: 911, corrections: 12, losses: 7, likely: [1023, 1767], days: 40,
  capture: { t: 0, rp: 1e8, corrections: 12, dv: 911, time: 40 * D, f: 1, fixed: 0, start: { dv: 600, at: { moon: 3, t: 10 * D } }, tour: { legs: [leg(10 * D, 5), leg(20 * D, -4), leg(30 * D, 2)], goalDv: 300, dv: 11, time: 30 * D, last: { rp: 1 } } },
}) as unknown as MoonTour;

describe('a tour cut short', () => {
  it('has the burns, time and legs up to its last pass, which is open again', () => {
    const t = cutTour(tour(), 3)!;
    expect(t.stops.map((z) => z.body)).toEqual(['jupiter', 'callisto', 'io', 'io']);
    expect(t.dv).toBe(609); // capture, and both ways of the two legs' burns
    expect(t.days).toBe(30);
    expect(t.capture.tour.legs).toHaveLength(2);
    expect(t.capture.tour.last).toBeNull();
    expect(t.capture.fixed).toBe(3);
    expect(t.stops[3].altitude).toBeNaN();
    expect(t.stops.map((z) => z.chosen)).toEqual([false, true, true, true]);
    expect(t.corrections).toBeGreaterThan(0);
    expect(t.likely[0] / (t.dv + t.corrections + t.losses)).toBeCloseTo(1.1, 6);
  });
  it('is only the first moon at 1, nothing at 0, and leaves the tour given alone', () => {
    const whole = tour();
    expect(cutTour(whole, 1)!.dv).toBe(600);
    expect(cutTour(whole, 1)!.days).toBe(10);
    expect(cutTour(whole, 0)).toBeNull();
    expect(cutTour(whole, 9)).toBe(whole);
    expect(whole).toEqual(tour());
  });
  it('without a pass wishes for the ones before at their times, and the ones after whenever they can be', () => {
    expect(wishesOf(tour().stops)).toHaveLength(4);
    expect(without(tour().stops, 2)).toEqual([{ moon: 'callisto', t: 10 * D }, { moon: 'io' }, { moon: 'ganymede' }]);
  });
});

it('says in words why a wish was not kept', () => {
  expect(refusalText({ stop: 0, why: 'altitude', highest: 1234e3 }, 'io')).toMatch(/lower.*1,234 km/);
  expect(refusalText({ stop: 0, why: 'date', nearest: 0 }, 'io')).toContain('nearest pass');
  for (const why of ['no-moon', 'out-of-reach', 'time', 'date', 'altitude', 'resonance'] as const) expect(refusalText({ stop: 0, why }, 'io')).not.toMatch(/undefined|NaN/);
});

it('allows more time after long picks: enough that the owner\'s chain gets there', () => {
  expect(moreTime(900, 268)).toBe(1400);
  expect(moreTime(900, 600)).toBe(1500);
  expect(moreTime(200, 10)).toBe(300);
});

it('asks again without the wishes of one search', () => {
  const a = { body: 'jupiter', t: 1, vInf: [1, 2, 3], altitude: null, goal: { kind: 'capture' }, longest: 5, stops: [], only: true, aim: { B: [1, 2, 3], far: 4 } } as unknown as MoonAsk;
  const b = plainAsk(a, { kind: 'capture' }, 700);
  expect(b).not.toHaveProperty('stops');
  expect(b).not.toHaveProperty('only');
  expect(b).toMatchObject({ longest: 700, aim: { far: 4 } });
});

describe('a tour kept beside the plan', () => {
  const burn = (t: number) => ({ start: t, duration: 2, engine: 0, direction: [1, 0, 0] }) as unknown as PlanBurn;
  const b = (index: number) => ({ kind: 'correction' as const, index, t: 0, dv: 1, planned: 1 });
  const kept = (): KeptTour => ({
    body: 'jupiter', goal: { kind: 'capture' }, longest: 900, ask: { body: 'jupiter' } as MoonAsk, alone: null, found: tour(),
    flown: { totals: {}, stops: [stop({ kind: 'capture', body: 'jupiter', burns: [b(1)] }), stop({ burns: [b(2), b(3)] })] } as unknown as KeptTour['flown'],
  });
  const burns = [burn(0), burn(10), burn(20), burn(30)];

  it('knows the stop of each burn, and is called by where it is', () => {
    expect([...stopOfBurn(kept())]).toEqual([[1, 0], [2, 1], [3, 1]]);
    expect(markOf(null)).toBeNull();
    expect(markOf(kept())).toBe(1);
    expect(tourLine(kept(), 3)).toBe('Jupiter by its moons: 3 burns');
    expect(stopName('jupiter', stop({}), 1)).toBe('1. Ganymede');
    expect(stopName('jupiter', stop({ kind: 'goal', body: 'jupiter' }), 4)).toBe('Last orbit');
  });
  it('follows its burns when one before them is taken out, and is gone with the last of them', () => {
    const t = followTour(kept(), burns, burns.slice(1))!;
    expect([...stopOfBurn(t)]).toEqual([[0, 0], [1, 1], [2, 1]]);
    const same = kept();
    expect(followTour(same, burns, [...burns])).toBe(same);
    expect(followTour(kept(), burns, burns.slice(0, 1))).toBeNull();
  });
  it('comes back when the page is loaded again from its own address, but not with another flight', () => {
    const plan = { epoch: 5, burns } as unknown as MissionPlan;
    const saved = { v: 1, missionId: 'sandbox', plan, parked: [], tour: kept() } as unknown as SavedEditor;
    expect(tourFor({ missionId: 'sandbox', plan: JSON.parse(JSON.stringify(plan)) as MissionPlan }, saved)).toBe(saved.tour);
    expect(tourFor({ missionId: 'sandbox', plan: { ...plan, burns: [burn(1), ...burns.slice(1)] } }, saved)).toBeNull();
    expect(tourFor({ missionId: 'sandbox', plan: { ...plan, burns: burns.slice(1) } }, saved)).toBeNull();
    expect(tourFor({ missionId: 'other', plan }, saved)).toBeNull();
    expect(tourFor({ missionId: 'sandbox', plan }, null)).toBeNull();
  });
  it('comes back from storage as it was, with what is not known yet still not known', () => {
    const open = cutTour(tour(), 2)!;
    const back = revived(JSON.parse(JSON.stringify(open)) as MoonTour);
    expect(back.stops[2].altitude).toBeNaN();
    expect(back.capture.tour.legs.every((l) => l.tBurn !== null)).toBe(true);
    expect(back.stops[1]).toEqual(open.stops[1]);
  });
  it('is taken from storage only when it fits the plan', () => {
    const back = (o: object = {}) => JSON.parse(JSON.stringify({ ...kept(), ...o })) as unknown;
    expect(cleanTour(back(), { burns })).toMatchObject({ body: 'jupiter' });
    expect(cleanTour(back(), { burns: burns.slice(0, 3) })).toBeNull();
    expect(cleanTour(back({ found: null }), { burns })).toBeNull();
    expect(cleanTour(null, { burns })).toBeNull();
    expect(cleanTour('x', { burns })).toBeNull();
  });
});
