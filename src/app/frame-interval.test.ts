import { describe, expect, it } from 'vitest';
import { averageInterval, sliceMs } from './frame-interval';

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

describe('sliceMs', () => {
  it('is as asked at a good frame rate, also before one is measured', () => expect([0, 8, 16.7, 25].map((x) => sliceMs(5, x))).toEqual([5, 5, 5, 5]));
  it('gets 100 ms of work done within a second or two however slow the frames are, and leaves most of each frame', () => {
    for (const interval of [100, 250, 550, 1000]) {
      const ms = sliceMs(5, interval);
      expect(ms).toBeLessThanOrEqual(0.2 * interval);
      expect(Math.ceil(100 / ms) * interval).toBeLessThanOrEqual(1100);
    }
  });
});
