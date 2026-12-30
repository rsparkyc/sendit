// The same in a system nobody knows (test/helpers/made-up-system.ts): nothing goes by a body's name (#310).
import { expect, it, vi } from 'vitest';

vi.mock('./physics', async (original) => {
  const { madeUp, KESSA } = await import('../../test/helpers/made-up-system');
  const bodies = madeUp(KESSA);
  return { ...(await original<typeof import('./physics')>()), BODIES: bodies.map((b, index) => ({ ...b, index, state0: b.state, refRadius: b.radius })), BODY_DATA: bodies, bodyIndex: (id: string) => bodies.findIndex((b) => b.id === id) };
});

it('a made-up giant and its moons', async () => {
  const { comesBy, samePass } = await import('./pass-scale');
  const { leavingLimit } = await import('./pass-leaving');
  const { systemOf } = await import('../planning/system');
  const { BODY_DATA } = await import('./physics');
  const moons = systemOf(BODY_DATA, 'brenn').members;
  expect(moons.length).toBeGreaterThan(1);
  for (const m of moons) {
    expect(samePass(m.id)).toBe(Math.min(40 * 86400, m.period / 2));
    expect(comesBy(m.id)).toBeGreaterThanOrEqual(Math.min(2e9, m.soi));
    expect(comesBy(m.id)).toBeLessThan(m.a);
    // How far off plan it may leave (pass-leaving.ts): a little of how fast that moon goes around.
    const limit = leavingLimit({ body: m.id, altitude: 5e5, vinf: 5e3, t: 0, leaves: null }, 25e3);
    expect(limit).toBeGreaterThanOrEqual((2 * Math.PI * m.a) / m.period / 1000);
    expect(limit).toBeLessThan(200);
  }
  expect(comesBy(systemOf(BODY_DATA).center.id)).toBe(2e9);
});
