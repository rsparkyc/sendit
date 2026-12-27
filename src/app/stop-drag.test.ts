import { describe, expect, it } from 'vitest';
import { dropTarget } from './stop-drag';

describe('stop drop target', () => {
  // A column of cards 100 x 50 with 10 px between them.
  const cards = [0, 60, 120].map((top) => ({ left: 0, top, right: 100, bottom: top + 50 }));

  it('is the card under the pointer, or the nearest one within reach', () => {
    expect(dropTarget(cards, 50, 20)).toBe(0);
    expect(dropTarget(cards, 50, 57)).toBe(1);
    expect(dropTarget(cards, 60, 130)).toBe(2);
    expect(dropTarget(cards, 150, 70)).toBe(1);
    expect(dropTarget(cards, 50, 200)).toBe(2);
  });

  it('is nothing far from every card', () => {
    expect(dropTarget(cards, 50, 300)).toBe(-1);
    expect(dropTarget(cards, 200, 70)).toBe(-1);
    expect(dropTarget([], 0, 0)).toBe(-1);
  });
});
