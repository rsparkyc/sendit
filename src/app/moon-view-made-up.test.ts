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

it('zooms the map of a system nobody knows: finer lines and closer marks, by its own sizes', async () => {
  const v = await import('./moon-view');
  const { graph, inFrame, mapFrame, mapLimits, placeOf, ticksFor, wholeView } = await import('./pass-map-view');
  const { zoomSpan } = await import('./plot-zoom');
  const { systemView } = await import('./system-view');
  const { bodies, mu } = systemView('brenn');
  const look = v.tourLook('brenn'), all = wholeView(look), L = mapLimits(look);
  const [near, far] = v.usefulMoons(systemView('brenn').system).map((m) => m.a);
  const p = placeOf({ rp: near * 0.8, ra: far * 1.05 });
  const f = mapFrame(700, 500, look, { x: zoomSpan(all.x, p.x, 1 / 8, L.x), y: zoomSpan(all.y, p.y, 1 / 8, L.y) });
  const count = (g: ReturnType<typeof graph>) => g.planets.flatMap((q) => q.lines).filter((l) => l.pts.filter((o) => inFrame(o, f)).length > 1).length;
  expect(count(graph(bodies, mu, f))).toBeGreaterThan(count(graph(bodies, mu, mapFrame(700, 500, look))));
  for (const axis of ['x', 'y'] as const) {
    const [lo, hi] = f.view[axis].map((s) => 1 / s ** 2 / look.unit.size);
    expect(ticksFor(f, axis).filter((t) => t >= lo && t <= hi).length).toBeGreaterThan(2);
  }
});
