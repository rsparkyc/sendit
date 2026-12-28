import { describe, expect, it } from 'vitest';
import { averageInterval } from './frame-interval';

const after = (gaps: number[]) => gaps.reduce(averageInterval, 0);

describe('averageInterval', () => {
  it('starts at the first gap', () => expect(after([16])).toBe(16));
  it('measures frames slower than 200 ms (#283)', () => expect(after(Array(10).fill(800))).toBeCloseTo(800));
  it('follows a change slowly', () => {
    expect(after([16, 36])).toBeCloseTo(17);
    expect(after([800, ...Array(200).fill(16)])).toBeCloseTo(16, 1);
  });
  it('a hidden tab counts as one second at most', () => expect(after([20, 3_600_000])).toBeCloseTo(69));
});
