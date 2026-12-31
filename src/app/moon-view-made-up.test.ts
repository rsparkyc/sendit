// The moon tour screens in a system nobody knows (test/helpers/made-up-system.ts): nothing may be keyed to a body's name (#310).
import { expect, it, vi } from 'vitest';

vi.mock('./physics', async (original) => {
  const { madeUp, KESSA } = await import('../../test/helpers/made-up-system');
  const bodies = madeUp([...KESSA, { id: 'pip', name: 'Pip', parent: 'aro', gm: 7e5, radius: 1.1e4, a: 2e7, inc: 21, node: 10 }]);
  return { ...(await original<typeof import('./physics')>()), BODIES: bodies.map((b, index) => ({ ...b, index, state0: b.state })), BODY_DATA: bodies, bodyIndex: (id: string) => bodies.findIndex((b) => b.id === id) };
});

it('finds the giant and its moons, with goals, axes and words of its own', async () => {
  const v = await import('./moon-view');
  const { orbitSize } = await import('./pass-map-view');
  const { systemView } = await import('./system-view');
  expect(v.tourCenters()).toEqual(['brenn']);
  expect(v.moonsTooSmall()).toEqual(['aro']);
  expect(v.usefulMoons(systemView('brenn').system).map((m) => m.id)).toEqual(['tavi', 'ulme']);
  for (const about of ['brenn', 'tavi', 'ulme']) expect(v.goalFault('brenn', v.firstGoal('brenn', about))).toBeNull();
  expect(v.farthest('brenn')).toBeGreaterThan(2e9);
  expect(v.firstLongest('brenn')).toBeGreaterThan(10);
  expect(orbitSize(v.tourLook('brenn'), { rp: 1e8, ra: 3e9 })).toBe('0.10 × 3.00 million km');
});
