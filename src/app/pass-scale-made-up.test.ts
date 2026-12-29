// The same in a system nobody knows (test/helpers/made-up-system.ts): nothing goes by a body's name (#310).
import { expect, it, vi } from 'vitest';

vi.mock('./physics', async (original) => {
  const { madeUp, KESSA } = await import('../../test/helpers/made-up-system');
  const bodies = madeUp(KESSA);
  return { ...(await original<typeof import('./physics')>()), BODIES: bodies.map((b, index) => ({ ...b, index, state0: b.state })), BODY_DATA: bodies, bodyIndex: (id: string) => bodies.findIndex((b) => b.id === id) };
});

it('a made-up giant and its moons', async () => {
  const { comesBy, samePass } = await import('./pass-scale');
  const { systemOf } = await import('../planning/system');
  const { BODY_DATA } = await import('./physics');
  const moons = systemOf(BODY_DATA, 'brenn').members;
  expect(moons.length).toBeGreaterThan(1);
  for (const m of moons) {
    expect(samePass(m.id)).toBe(Math.min(40 * 86400, m.period / 2));
    expect(comesBy(m.id)).toBeGreaterThanOrEqual(Math.min(2e9, m.soi));
    expect(comesBy(m.id)).toBeLessThan(m.a);
  }
  expect(comesBy(systemOf(BODY_DATA).center.id)).toBe(2e9);
});
