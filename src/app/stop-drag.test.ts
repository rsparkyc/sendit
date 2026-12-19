import { describe, expect, it } from 'vitest';
import { dropTarget } from './stop-drag';

describe('stop drop target', () => {
  // Two rows of cards 100 x 50 with 10 px between them: 0 1 / 2.
  const box = (left: number, top: number) => ({ left, top, right: left + 100, bottom: top + 50 });
  const cards = [box(0, 0), box(110, 0), box(0, 60)];

  it('is the card under the pointer, or the nearest one within reach', () => {
    expect(dropTarget(cards, 50, 20)).toBe(0);
    expect(dropTarget(cards, 115, 20)).toBe(1);
    expect(dropTarget(cards, 108, 20)).toBe(1);
    expect(dropTarget(cards, 60, 100)).toBe(2);
    expect(dropTarget(cards, 150, 70)).toBe(1);
  });

  it('is nothing far from every card', () => {
    expect(dropTarget(cards, 50, 300)).toBe(-1);
    expect(dropTarget([], 0, 0)).toBe(-1);
  });
});
