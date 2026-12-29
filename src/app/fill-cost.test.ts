import { describe, expect, it } from 'vitest';
import { legRings } from './ahead';
import { COARSE_FRAGMENTS, fillLayers, fillPlan, SHARP_FRAGMENTS, type FillPlan } from './fill-cost';
import { coneFill, CONE_FILL_RINGS, type FramePath } from './paths';

// A camera at the origin looking along -z, 90 degrees high and wide (three.js projection, column by column).
const near = 1e-3, far = 1e12;
const VIEW = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -(far + near) / (far - near), -1, 0, 0, (-2 * far * near) / (far - near), 0];
/** `n` squares (two triangles each) of half-width w at distances z0, z0 + dz… */
const squares = (n: number, w: number, z0: number, dz = 1, x0 = 0) => {
  const verts: number[] = [], index: number[] = [];
  for (let i = 0; i < n; i++) {
    const z = -(z0 + dz * i), v = 4 * i;
    verts.push(x0 - w, -w, z, x0 + w, -w, z, x0 + w, w, z, x0 - w, w, z);
    index.push(v, v + 1, v + 2, v, v + 2, v + 3);
  }
  return [verts, index] as const;
};

describe('fillLayers', () => {
  it('counts the layers over the whole screen', () => {
    expect(fillLayers(...squares(1, 10, 10), VIEW)).toBeCloseTo(1);
    expect(fillLayers(...squares(1, 5, 10), VIEW)).toBeCloseTo(0.25);
    // Far wider than the view: no more than all of it each.
    expect(fillLayers(...squares(1, 1e6, 10), VIEW)).toBeCloseTo(1);
    // (Only some of these triangles are looked at.)
    expect(fillLayers(...squares(3000, 1e6, 10), VIEW)).toBeCloseTo(3000, 0);
  });
  it('leaves out what is beside or behind the camera, and clips what goes past it', () => {
    expect(fillLayers(...squares(5, 5, 10, 1, 100), VIEW)).toBe(0);
    expect(fillLayers(...squares(5, 5, -50), VIEW)).toBe(0);
    // The ground plane 1 below, from far behind to far ahead: the lower half of the view.
    const w = 1e6;
    expect(fillLayers([-w, -1, w, w, -1, w, w, -1, -w, -w, -1, -w], [0, 1, 2, 0, 2, 3], VIEW)).toBeCloseTo(0.5, 3);
    expect(fillLayers([], [], VIEW)).toBe(0);
  });
});

/** Fragments drawn as planned, sharp and coarse. */
const drawn = (layers: readonly number[], p: FillPlan, w: number, h: number, ratio: number) => {
  const sum = (c: boolean) => layers.reduce((a, l, i) => a + (p.coarse[i] === c ? l : 0), 0);
  return [sum(false) * w * h * ratio * ratio, sum(true) * w * h * p.scale * p.scale];
};

describe('fillPlan', () => {
  it('draws a band that is no more than a few layers as it is', () => {
    expect(fillPlan([2, 0.1, 1.5], 2560, 1300, 2)).toEqual({ coarse: [false, false, false], scale: 0 });
    // The small pieces stay sharp beside a big one.
    expect(fillPlan([400, 0.1, 3, 700], 2560, 1300, 2).coarse).toEqual([true, false, false, true]);
  });
  it('stays within the budget whatever the layers, the map and the frame before', () => {
    for (const [w, h, ratio] of [[1280, 720, 1], [2560, 1300, 2], [3840, 2160, 2]]) {
      let was: FillPlan | null = null;
      for (const deep of [0, 1, 5, 30, 1460, 1e5, 900, 40, 3, 60, 2500, 0.1]) {
        const layers = [deep, deep / 3, 0.2, deep / 50];
        for (const p of [fillPlan(layers, w, h, ratio), was = fillPlan(layers, w, h, ratio, was)]) {
          const [sharp, coarse] = drawn(layers, p, w, h, ratio);
          expect(sharp).toBeLessThanOrEqual(SHARP_FRAGMENTS);
          expect(coarse).toBeLessThanOrEqual(COARSE_FRAGMENTS * (1 + 1e-9));
        }
      }
    }
  });
  it('does not go back and forth at a limit', () => {
    const at = SHARP_FRAGMENTS / (1000 * 1000);
    let p = fillPlan([1.01 * at], 1000, 1000, 1);
    expect(p.coarse).toEqual([true]);
    expect((p = fillPlan([0.99 * at], 1000, 1000, 1, p)).coarse).toEqual([true]);
    expect((p = fillPlan([0.49 * at], 1000, 1000, 1, p)).coarse).toEqual([false]);
    const c = COARSE_FRAGMENTS / (1000 * 1000);
    p = fillPlan([1.01 * c], 1000, 1000, 1);
    expect(p.scale).toBeCloseTo(Math.SQRT1_2);
    expect(fillPlan([0.99 * c], 1000, 1000, 1, p).scale).toBe(p.scale);
  });
  it('a flight of many legs, seen from inside its cones, costs no more than one of a few', () => {
    // Legs that go out past the origin side by side, their sample flights spreading: the camera is inside all of their cones.
    const leg = (k: number, a: number, b: number): FramePath => {
      const n = 200, points = new Float64Array(3 * n), times = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        const x = (100 * i) / (n - 1) - 1;
        points.set([x, 0.01 * (k % 7) + 0.2 * (x + 2) * a, 0.2 * (x + 2) * b], 3 * i);
        times[i] = i;
      }
      return { points, times };
    };
    const cost = (legs: number, turn: number) => {
      // Turned about z, which is up: right (s, -c, 0), up (0, 0, 1), ahead (c, s, 0).
      const c = Math.cos(turn), s = Math.sin(turn);
      const m = [s, 0, -c, c, -c, 0, -s, s, 0, 1, 0, 0, 0, 0, -2 * near, 0];
      const layers = Array.from({ length: legs }, (_, k) => {
        const rails = [-1, 1].flatMap((a) => [-1, 1].flatMap((b) => [leg(k, a, b), leg(k, a / 2, b / 2)]));
        return coneFill(rails, 1, { center: leg(k, 0, 0), rings: legRings(legs, CONE_FILL_RINGS) }).reduce((q, f) => {
          const at = [...m];
          for (let i = 0; i < 4; i++) at[12 + i] += m[i] * f.anchor[0] + m[4 + i] * f.anchor[1] + m[8 + i] * f.anchor[2];
          return q + fillLayers(f.verts, f.index, at);
        }, 0);
      });
      const [sharp, coarse] = drawn(layers, fillPlan(layers, 2560, 1300, 2), 2560, 1300, 2);
      return { asIs: layers.reduce((a, b) => a + b, 0) * 2560 * 1300 * 4, planned: sharp + coarse };
    };
    for (const legs of [2, 5, 40]) for (const turn of [0, 0.3, -0.5]) {
      const { asIs, planned } = cost(legs, turn);
      expect(asIs).toBeGreaterThan(SHARP_FRAGMENTS + COARSE_FRAGMENTS); // it would be too much as it is
      expect(planned).toBeLessThanOrEqual(SHARP_FRAGMENTS + COARSE_FRAGMENTS);
    }
  });
});
