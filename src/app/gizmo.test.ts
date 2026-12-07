import { describe, expect, it } from 'vitest';
import { pullRate } from './gizmo';

describe('pullRate', () => {
  it('is zero in the dead zone, signed, and grows faster than the pull', () => {
    expect(pullRate(0)).toBe(0);
    expect(pullRate(3)).toBe(0);
    expect(pullRate(-3)).toBe(0);
    expect(pullRate(40)).toBeGreaterThan(0);
    expect(pullRate(-40)).toBe(-pullRate(40));
    expect(pullRate(120) / pullRate(40)).toBeGreaterThan(3);
    expect(pullRate(19)).toBeCloseTo(1, 6);
  });
});
