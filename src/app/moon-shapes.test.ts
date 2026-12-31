/** The drawn shapes of Phobos and Deimos (moon-shapes.ts): the right way round, and as far from the sphere that is flown as the docs say. */
import { describe, expect, it } from 'vitest';
import { bodyFixedSphere } from './body-visuals';
import { moonShape } from './moon-shapes';
import { BODIES, bodyIndex } from './physics';

const DEG = Math.PI / 180;
const km = (id: string) => (lat: number, east: number) => (moonShape(id)!.radius(lat * DEG, ((east + 360) % 360) * DEG) * BODIES[bodyIndex(id)].radius) / 1000;

describe('shapes of moons', () => {
  it('only Phobos and Deimos have one', () => {
    expect(BODIES.filter((b) => moonShape(b.id)).map((b) => b.id)).toEqual(['phobos', 'deimos']);
  });

  it('Stickney (1 N, 49 W) is a hollow on Phobos, not at 49 E', () => {
    const at = km('phobos'), rim = (east: number) => [at(1, east - 28), at(1, east + 28), at(29, east), at(-27, east)].reduce((a, b) => a + b) / 4;
    expect(rim(-49) - at(1, -49)).toBeGreaterThan(rim(49) - at(1, 49) + 0.5);
  });

  it('are longest toward Mars, and depart from the mean radius by what is written down', () => {
    for (const [id, low, high] of [['phobos', -2.97, 2.82], ['deimos', -2.62, 2.51]] as const) {
      const at = km(id), R = BODIES[bodyIndex(id)].radius / 1000;
      expect(at(0, 0) + at(0, 180), id).toBeGreaterThan(at(0, 90) + at(0, 270));
      let [a, b] = [Infinity, -Infinity];
      for (let lat = -90; lat <= 90; lat += 2.5) for (let l = 0; l < 360; l += 2.5) [a, b] = [Math.min(a, at(lat, l) - R), Math.max(b, at(lat, l) - R)];
      expect([a, b], id).toEqual([expect.closeTo(low, 1), expect.closeTo(high, 1)]);
      expect(moonShape(id)!.most * R - R).toBeCloseTo(high, 1);
    }
  });

  it('make a closed surface whose normals point out of it', () => {
    for (const id of ['phobos', 'deimos']) {
      const s = moonShape(id)!, g = bodyFixedSphere(s.columns, s.rows - 1, s), p = g.getAttribute('position'), n = g.getAttribute('normal'), row = s.columns + 1;
      for (let i = 0; i < p.count; i++) {
        expect(Math.hypot(n.getX(i), n.getY(i), n.getZ(i))).toBeCloseTo(1, 5);
        expect(p.getX(i) * n.getX(i) + p.getY(i) * n.getY(i) + p.getZ(i) * n.getZ(i)).toBeGreaterThan(0.2);
      }
      // The seam and the poles.
      for (let j = 0; j < s.rows; j++) for (const a of [p, n]) for (const k of [0, 1, 2]) expect(a.getComponent(j * row, k)).toBeCloseTo(a.getComponent(j * row + s.columns, k), 6);
      for (let k = 1; k <= s.columns; k++) expect(n.getZ(k)).toBeCloseTo(n.getZ(0), 6);
    }
  });
});
