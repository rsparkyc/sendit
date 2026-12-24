import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { nearestSample, pathBlocks, type PickView } from './path-pick';

const UNIT = 1000;
const W = 1440, H = 900;

/** Reproducible numbers in [0, 1). */
function random(seed: number): () => number {
  let s = seed;
  return () => ((s = (s * 48271) % 2147483647) - 1) / 2147483646;
}

/** A camera at `cam` looking at `target`, as scene.ts has it: the camera at the origin, the world moved. */
function viewFrom(cam: number[], target: number[]) {
  const c = new THREE.PerspectiveCamera(45, W / H, 1e-3, 1e12);
  c.up.set(0, 0, 1);
  c.lookAt((target[0] - cam[0]) / UNIT, (target[1] - cam[1]) / UNIT, (target[2] - cam[2]) / UNIT);
  c.updateMatrixWorld();
  const view: PickView = { cam, view: c.matrixWorldInverse.elements, proj: c.projectionMatrix.elements, width: W, height: H };
  const v = new THREE.Vector3();
  const project = (p: ArrayLike<number>, o: number, out: { x: number; y: number }): boolean => {
    v.set((p[o] - cam[0]) / UNIT, (p[o + 1] - cam[1]) / UNIT, (p[o + 2] - cam[2]) / UNIT).applyMatrix4(c.matrixWorldInverse);
    if (v.z >= 0) return false;
    v.applyMatrix4(c.projectionMatrix);
    out.x = (v.x * 0.5 + 0.5) * W;
    out.y = (-v.y * 0.5 + 0.5) * H;
    return true;
  };
  return { view, project };
}

describe('nearestSample', () => {
  it('finds the sample a search of every one finds, near and far, inside the path and out, and looks at few', () => {
    // Forty revolutions of a slowly turning low orbit.
    const n = 40 * 240 + 7;
    const pts = new Float64Array(3 * n);
    for (let i = 0; i < n; i++) {
      const a = (2 * Math.PI * i) / 240, node = i * 2e-5, r = 6.58e6 + 2e4 * Math.sin(3 * a);
      const x = r * Math.cos(a), y = r * Math.sin(a) * Math.cos(0.5);
      pts.set([x * Math.cos(node) - y * Math.sin(node), x * Math.sin(node) + y * Math.cos(node), r * Math.sin(a) * Math.sin(0.5)], 3 * i);
    }
    const blocks = pathBlocks(pts);
    const rnd = random(7);
    let hits = 0, looked = 0, tries = 0;
    for (let k = 0; k < 400; k++) {
      const d = 6e6 * 10 ** (rnd() * 2.5), az = 6.28 * rnd(), el = 3 * (rnd() - 0.5);
      const cam = [d * Math.cos(az) * Math.cos(el), d * Math.sin(az) * Math.cos(el), d * Math.sin(el)];
      const j = 3 * Math.floor(rnd() * n);
      const { view, project } = viewFrom(cam, k % 3 ? [0, 0, 0] : [pts[j], pts[j + 1], pts[j + 2]]);
      const at = { x: 0, y: 0 };
      // Half the time beside a sample, else anywhere.
      const on = k % 2 && project(pts, 3 * Math.floor(rnd() * n), at);
      const px = on ? at.x + 20 * (rnd() - 0.5) : W * rnd(), py = on ? at.y + 20 * (rnd() - 0.5) : H * rnd();
      const radius = k % 5 ? 14 : 80;
      const hidden = (i: number) => k % 4 === 0 && pts[3 * i] < 0;
      let best = radius * radius, want = -1;
      for (let i = 0; i < n; i++) {
        if (!project(pts, 3 * i, at)) continue;
        const d2 = (at.x - px) ** 2 + (at.y - py) ** 2;
        if (d2 < best && !hidden(i)) { best = d2; want = i; }
      }
      const got = nearestSample(blocks, n, view, px, py, radius, at, (i) => { looked++; return project(pts, 3 * i, at); }, hidden);
      expect(got).toBe(want);
      tries += n;
      if (want >= 0) hits++;
    }
    expect(hits).toBeGreaterThan(100);
    expect(hits).toBeLessThan(400);
    expect(looked).toBeLessThan(0.2 * tries);
  });

  it('has no blocks for an empty path', () => {
    expect(pathBlocks(new Float64Array(0)).blocks.length).toBe(0);
  });
});
