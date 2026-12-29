import { describe, expect, it } from 'vitest';
import { EphemerisGaps } from './ephemeris-gaps';

describe('EphemerisGaps', () => {
  const have = new Set([0, 1]);
  const eph = { chunkIndex: (t: number) => Math.floor(t / 10), has: (k: number) => have.has(k) };

  it('is filled by a chunk that was lacking, not by any other', () => {
    const gaps = new EphemerisGaps(eph);
    for (const t of [3, 12, 25, 27, 38]) gaps.look(t);
    expect(gaps.any).toBe(true);
    expect(gaps.filled()).toBe(false);
    have.add(7);
    expect(gaps.filled()).toBe(false);
    have.add(3);
    expect(gaps.filled()).toBe(true);
  });

  it('has nothing to wait for where everything was there', () => {
    const gaps = new EphemerisGaps(eph);
    gaps.look(3);
    have.delete(0);
    expect(gaps.any).toBe(false);
    have.add(0);
    expect(gaps.filled()).toBe(false);
  });
});
