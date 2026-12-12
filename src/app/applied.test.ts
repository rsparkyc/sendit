import { describe, expect, it } from 'vitest';
import { WORLD_FINGERPRINT } from './mission-layer';
import { initialPlan, missionById } from './missions';
import { addNode } from './nodes';
import { hasUnapplied } from './applied';

describe('applied plan (#144)', () => {
  const p0 = initialPlan(missionById('sandbox')!, WORLD_FINGERPRINT);
  const p1 = addNode(p0, { t: 3600, dv: [10, 0, 0], frame: { kind: 'orbital', body: 'earth' }, engine: 0 }).plan;
  it('nothing applied yet: no comparison', () => {
    expect(hasUnapplied(null, p1)).toBe(false);
  });
  it('a new node is unapplied until applied', () => {
    expect(hasUnapplied(p0, p1)).toBe(true);
    expect(hasUnapplied(p1, p1)).toBe(false);
  });
  it('an equal plan (e.g. undo back to the applied one) is not a change', () => {
    expect(hasUnapplied(p0, { ...p0 })).toBe(false);
  });
});
