import { describe, expect, it } from 'vitest';
import type { LegSpec } from './planning-layer';
import { loadingOf, setByFlight, setDated, settledStops, type DatedStop, type KnownReturns } from './return-dates';

const DAY = 86400;
const HOUR = 3600;
/** The Earth's 2:1 return: 24 h more than 730 days by its period, 12 h more as its positions have it (#453). */
const GUESS = 730 * DAY + 24 * HOUR;
const EXACT = 730 * DAY + 12 * HOUR;
const LEGS: LegSpec[] = [{}, {}, { resonance: { m: 2, n: 1 } }, {}, {}];
const returns = (exact: boolean, length = GUESS, there = EXACT): KnownReturns => ({
  exact: () => exact, length: () => length,
  after: (_, t) => t + (exact ? there : length), before: (_, t) => t - (exact ? there : length),
});
const at = (...days: number[]): DatedStop[] => days.map((d) => ({ t: d * DAY }));
const days = (s: readonly DatedStop[]) => s.map((x) => x.t / DAY);
const settle = (s: readonly DatedStop[], exact: boolean, legs = LEGS) => settledStops(s, legs, returns(exact), DAY);

describe('dates after a resonant return that was only guessed', () => {
  // The return at 1,171 by its period and at 1,170.5 in truth, then 90 and 800 days.
  const loading = settle(at(0, 190, 440, 1171, 1261, 2061), false);

  it('without a date of their own they keep their flight times', () => {
    expect(loading[3].guessed).toBe(GUESS);
    expect(days(settle(loading, true))).toEqual([0, 190, 440, 1170.5, 1260.5, 2060.5]);
    expect(settle(loading, true).some((s) => s.guessed !== undefined || s.dated)).toBe(false);
  });

  it('a date set meanwhile stays, and what comes after it with it', () => {
    const s = loading.map((x) => ({ ...x }));
    s[4].t = 1250 * DAY;
    s[5].t = 2050 * DAY;
    setDated(s, 4);
    const still = settle(s, false);
    expect(still[4].dated, 'while they load').toBe(true);
    const there = settle(still, true);
    expect(days(there)).toEqual([0, 190, 440, 1170.5, 1250, 2050]);
    // Once is enough: from then on it moves along like any other.
    expect(there.some((x) => x.dated)).toBe(false);
    expect(days(settle(there, true))).toEqual(days(there));
  });

  it('a date before the return, or with nothing guessed, is no such date', () => {
    const s = loading.map((x) => ({ ...x }));
    setDated(s, 2);
    expect(s[2].dated).toBeUndefined();
    const known = settle(loading, true);
    setDated(known, 4);
    expect(known[4].dated).toBeUndefined();
  });

  it('another return than the one guessed moves what follows along, dated or not', () => {
    const s = loading.map((x) => ({ ...x }));
    setDated(s, 4);
    const one = settledStops(s, [{}, {}, { resonance: { m: 1, n: 1 } }, {}, {}], returns(true, GUESS / 2, 365 * DAY), DAY);
    expect(days(one)).toEqual([0, 190, 440, 805, 895, 1695]);
  });

  it('it comes no sooner after the return than a leg can be', () => {
    const s = settle(at(0, 190, 440, 1171, 1172), false, LEGS.slice(0, 4));
    s[4].dated = true;
    expect(days(settledStops(s, LEGS.slice(0, 4), returns(true, GUESS, 731.5 * DAY), DAY))[4]).toBe(1172.5);
  });

  it('a flight time set after the guess takes the dates from there on along, one set before it does not', () => {
    const typed = () => { const s = loading.map((x) => ({ ...x })); setDated(s, 4); return s; };
    const after = typed();
    setByFlight(after, 4);
    expect(days(settle(after, true))[4]).toBe(1260.5);
    const before = typed();
    setByFlight(before, 1);
    expect(days(settle(before, true))[4]).toBe(1261);
  });

  it('stops made anew, for Undo or in another order, keep what they need for it', () => {
    const s = loading.map((x) => ({ ...x }));
    setDated(s, 4);
    const anew = s.map((x) => ({ t: x.t, ...loadingOf(x) }));
    expect(anew).toEqual(s);
    expect(days(settle(anew, true))[4]).toBe(1261);
    expect(loadingOf({ t: 1 })).toEqual({});
  });
});
