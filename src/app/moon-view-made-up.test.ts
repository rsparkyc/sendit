// The moon tour screens in a system nobody knows (test/helpers/made-up-system.ts): nothing may be keyed to a body's name (#310).
import { expect, it, vi } from 'vitest';

vi.mock('./physics', async (original) => {
  const { madeUp, KESSA } = await import('../../test/helpers/made-up-system');
  const bodies = madeUp(KESSA);
  return { ...(await original<typeof import('./physics')>()), BODIES: bodies, BODY_DATA: bodies, bodyIndex: (id: string) => bodies.findIndex((b) => b.id === id) };
});

it('finds the giant and its moons, with goals, axes and words of its own', async () => {
  const v = await import('./moon-view');
  const { orbitSize } = await import('./moon-map');
  const { systemView } = await import('./system-view');
  expect(v.tourCenters()).toEqual(['brenn']);
  expect(v.usefulMoons(systemView('brenn').system).map((m) => m.id)).toEqual(['tavi', 'ulme']);
  for (const about of ['brenn', 'tavi', 'ulme']) expect(v.goalFault('brenn', v.firstGoal('brenn', about))).toBeNull();
  expect(v.farthest('brenn')).toBeGreaterThan(2e9);
  expect(v.firstLongest('brenn')).toBeGreaterThan(10);
  expect(orbitSize('brenn', { rp: 1e8, ra: 3e9 })).toBe('0.10 × 3.00 million km');
});
