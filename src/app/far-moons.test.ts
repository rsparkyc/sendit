import { describe, expect, it } from 'vitest';
import { deriveMeta } from './body-meta';
import { farMoons, MOON_ORBIT_PX } from './far-moons';
import { BODIES } from './physics';

const meta = deriveMeta(BODIES);
const parents = meta.map((m) => m.parent);
const moons = parents.flatMap((p, i) => (p >= 0 && parents[p] >= 0 ? [i] : []));
/** The bodies left out with every planet `d` m away, in a view where 1 m at 1 m is 1000 px. */
const leftOut = (d: number, keep: (number | null)[] = []) => farMoons({ parents, orbitPx: (i) => (meta[i].orbit / d) * 1000, keep }).flatMap((x, i) => (x ? [i] : []));

describe('moons left out when zoomed far out', () => {
  it('out where the planets are, every moon and nothing else', () => {
    expect(moons.length).toBeGreaterThan(5);
    expect(leftOut(1.5e12)).toEqual(moons);
  });

  it('close in, none', () => {
    expect(leftOut(1e8)).toEqual([]);
  });

  it('zooming in, a planet\'s moons come back from the outermost in', () => {
    const planet = parents.find((p, i) => moons.includes(i) && parents.filter((q) => q === p).length > 2)!;
    const own = moons.filter((i) => parents[i] === planet).sort((a, b) => meta[b].orbit - meta[a].orbit);
    const back: number[] = [];
    for (let d = 1e12; d > 1e8; d *= 0.98) {
      const out = leftOut(d);
      for (const i of own) if (!out.includes(i) && !back.includes(i)) back.push(i);
    }
    expect(back).toEqual(own);
  });

  it('the focus, the target and the center of the frame stay, however far', () => {
    const [a, b, c] = moons;
    expect(leftOut(1e13, [a, b, c])).toEqual(moons.slice(3));
    expect(leftOut(1e13, [-1, null, a])).toEqual(moons.slice(1)); // the spacecraft in focus, a frame without a center
  });

  it('goes by the parents given, in any system', () => {
    // A star (2) with a planet (0) that has a moon (1) with a moon of its own (3).
    const px = [1, 40, 0, 5];
    const go = (scale: number) => farMoons({ parents: [2, 0, -1, 1], orbitPx: (i) => px[i] * scale, keep: [] });
    expect(go(1)).toEqual([false, false, false, true]);
    expect(go(0.5)).toEqual([false, true, false, true]);
    expect(go(10)).toEqual([false, false, false, false]);
  });

  it('is shown from the threshold on', () => {
    const at = (px: number) => farMoons({ parents: [-1, 0, 1], orbitPx: () => px, keep: [] })[2];
    expect([at(MOON_ORBIT_PX - 0.01), at(MOON_ORBIT_PX)]).toEqual([true, false]);
  });

  it('the size of an orbit is its semi-major axis', () => {
    const v = Math.sqrt(1e14 * (2 / 1e7 - 1 / 2e7)); // at 1e7 m on an orbit of 2e7 m
    const [star, , moon] = deriveMeta([
      { id: 'x', gm: 1e14, radius: 1, state0: [0, 0, 0, 0, 0, 0] },
      { id: 'y', gm: 1, radius: 1, state0: [1e9, 0, 0, 0, 1e9, 0] }, // unbound: how far it is
      { id: 'z', gm: 1e-3, radius: 1, state0: [1e7, 0, 0, 0, v, 0] },
    ]);
    expect(star.orbit).toBe(0);
    expect(moon.orbit / 2e7).toBeCloseTo(1, 9);
  });
});
