import { describe, expect, it } from 'vitest';
import { findChoice, placeList, stepChoice } from './select-list';

const all = (...texts: string[]) => texts.map((t) => ({ text: t.replace('!', ''), disabled: t.startsWith('!') }));

describe('placeList', () => {
  const view = { width: 1000, height: 800 }, box = (top: number, left = 100) => ({ left, top, right: left + 120, bottom: top + 28 });
  it('stands under its box, at its left edge', () => expect(placeList(box(100), { width: 200, height: 300 }, view)).toEqual({ left: 100, top: 130, height: 300 }));
  it('goes over the box where it does not fit under it and there is more room', () => expect(placeList(box(700), { width: 200, height: 300 }, view)).toEqual({ left: 100, top: 398, height: 300 }));
  it('stays under it, and scrolls, where there is no more room over it', () => expect(placeList(box(200), { width: 200, height: 900 }, { width: 1000, height: 500 })).toEqual({ left: 100, top: 230, height: 266 }));
  it('is no taller than it needs to be read, and never off the side', () => {
    expect(placeList(box(10), { width: 200, height: 2000 }, { width: 1000, height: 2000 }).height).toBe(380);
    expect(placeList(box(100, 950), { width: 200, height: 50 }, view).left).toBe(796);
  });
});

describe('stepChoice', () => {
  const xs = all('!a', 'b', '!c', 'd', '!e');
  it('passes over what cannot be chosen, and stops at the ends', () => {
    expect(stepChoice(xs, 1, 1)).toBe(3);
    expect(stepChoice(xs, 3, 1)).toBe(3);
    expect(stepChoice(xs, 3, -1)).toBe(1);
    expect(stepChoice(xs, 1, -1)).toBe(1);
  });
  it('goes far, and to the first and the last', () => {
    expect(stepChoice(xs, 1, 10)).toBe(3);
    expect(stepChoice(xs, -1, 1)).toBe(1);
    expect(stepChoice(xs, xs.length, -1)).toBe(3);
  });
});

describe('findChoice', () => {
  const xs = all('Mercury', 'Venus', 'Earth', 'Moon', 'Mars', '!Metis', '2. Geostationary', 'Low Earth orbit');
  it('finds what starts with what was typed', () => {
    expect(findChoice(xs, 'mar', 0)).toBe(4);
    expect(findChoice(xs, 'v', 0)).toBe(1);
    expect(findChoice(xs, 'low e', 0)).toBe(7);
  });
  it('one letter again goes to the next', () => {
    expect(findChoice(xs, 'm', 0)).toBe(3);
    expect(findChoice(xs, 'mm', 3)).toBe(4);
    expect(findChoice(xs, 'mmm', 4)).toBe(0);
  });
  it('typing on stays where it is while that fits', () => expect(findChoice(xs, 'mo', 3)).toBe(3));
  it('takes a word inside when nothing starts with it, and never what cannot be chosen', () => {
    expect(findChoice(xs, 'geo', 0)).toBe(6);
    expect(findChoice(xs, 'earth', 0)).toBe(2);
    expect(findChoice(xs, 'metis', 0)).toBe(-1);
    expect(findChoice(xs, 'zz', 0)).toBe(-1);
  });
});
