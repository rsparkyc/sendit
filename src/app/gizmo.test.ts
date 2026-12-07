import { describe, expect, it } from 'vitest';
import { burnAxes, GIZMO_MIN_RADIUS, GIZMO_RADIUS, GIZMO_SEPARATION, layoutHandles, pullRate, type HandleSpot, type ScreenAxis } from './gizmo';

describe('pullRate', () => {
  it('is zero in the dead zone, signed, and grows faster than the pull', () => {
    expect(pullRate(0)).toBe(0);
    expect(pullRate(3)).toBe(0);
    expect(pullRate(-3)).toBe(0);
    expect(pullRate(40)).toBeGreaterThan(0);
    expect(pullRate(-40)).toBe(-pullRate(40));
    expect(pullRate(120) / pullRate(40)).toBeGreaterThan(3);
    expect(pullRate(19)).toBeCloseTo(1, 6);
  });
});

describe('burnAxes', () => {
  it('inertial: ICRF x, y, z', () => {
    expect(burnAxes(true)).toEqual([[1, 0, 0], [0, 1, 0], [0, 0, 1]]);
  });
  it('orbital: prograde along v, normal along r x v, radial out along r on a circular orbit (relative to the body)', () => {
    const body = [1e9, 2e9, 3e9, 100, 200, 300];
    const sc = [body[0] + 7e6, body[1], body[2], body[3], body[4] + 7500, body[5]];
    const [p, n, o] = burnAxes(false, sc, body)!;
    const close = (a: number[], b: number[]) => a.forEach((x, i) => expect(x).toBeCloseTo(b[i], 9));
    close(p, [0, 1, 0]);
    close(n, [0, 0, 1]);
    close(o, [1, 0, 0]);
  });
  it('orbital: null when the frame is undefined', () => {
    expect(burnAxes(false, [1, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0])).toBeNull();
    expect(burnAxes(false, [1, 0, 0, 5, 0, 0], [0, 0, 0, 0, 0, 0])).toBeNull();
    expect(burnAxes(false)).toBeNull();
  });
});

const ang = (q: HandleSpot) => Math.atan2(q.y, q.x);
const len = (q: HandleSpot) => Math.hypot(q.x, q.y);
function wellSpaced(s: HandleSpot[]): void {
  expect(s).toHaveLength(6);
  for (const q of s) expect(len(q)).toBeGreaterThanOrEqual(GIZMO_MIN_RADIUS - 1e-6);
  for (let i = 0; i < 6; i++) for (let j = i + 1; j < 6; j++) expect(Math.hypot(s[i].x - s[j].x, s[i].y - s[j].y), `handles ${i} and ${j}`).toBeGreaterThanOrEqual(GIZMO_SEPARATION - 0.5);
  // Each pair is symmetric about the node.
  for (let a = 0; a < 3; a++) {
    expect(s[2 * a + 1].x).toBeCloseTo(-s[2 * a].x, 9);
    expect(s[2 * a + 1].y).toBeCloseTo(-s[2 * a].y, 9);
  }
}
/** A unit view-space axis from screen angle (deg, y down) and tilt toward the camera (deg). */
function axis(deg: number, tiltDeg: number): ScreenAxis {
  const a = (deg * Math.PI) / 180, t = (tiltDeg * Math.PI) / 180;
  return { x: Math.cos(t) * Math.cos(a), y: Math.cos(t) * Math.sin(a), z: Math.sin(t) };
}

describe('layoutHandles', () => {
  it('places each pair along +- its projected direction, full radius when flat on screen', () => {
    const s = layoutHandles([axis(-90, 0), axis(10, 0), axis(135, 0)]);
    wellSpaced(s);
    expect(ang(s[0])).toBeCloseTo(-Math.PI / 2, 6);
    expect(len(s[0])).toBeCloseTo(GIZMO_RADIUS, 6);
    expect(ang(s[2])).toBeCloseTo((10 * Math.PI) / 180, 6);
    expect(ang(s[4])).toBeCloseTo((135 * Math.PI) / 180, 6);
    expect(s[0].facing).toBe(0);
  });

  it('follows the camera: rotating the axes on screen rotates the handles', () => {
    const a = layoutHandles([axis(-90, 0), axis(0, 30), axis(90, -40)]);
    const b = layoutHandles([axis(-60, 0), axis(30, 30), axis(120, -40)]);
    for (const i of [0, 2]) expect(ang(b[i]) - ang(a[i])).toBeCloseTo(Math.PI / 6, 6);
  });

  it('shortens a tilted axis but never below the minimum, and tells the near end from the far end', () => {
    const s = layoutHandles([axis(-90, 60), axis(30, 0), axis(150, 0)]);
    wellSpaced(s);
    expect(len(s[0])).toBeLessThan(GIZMO_RADIUS);
    expect(len(s[0])).toBeGreaterThan(GIZMO_MIN_RADIUS);
    expect(s[0].facing).toBeCloseTo(Math.sin(Math.PI / 3), 9);
    expect(s[1].facing).toBeCloseTo(-Math.sin(Math.PI / 3), 9);
  });

  it('end-on axis: minimum length, a stable fallback direction, still clear of the others', () => {
    const exact = layoutHandles([{ x: 0, y: 0, z: 1 }, axis(0, 0), axis(90, 0)]);
    wellSpaced(exact);
    expect(exact[0].facing).toBe(1);
    expect(exact[1].facing).toBe(-1);
    // A hair off end-on in any direction lands in the same place as exactly end-on: no spinning on tiny camera moves.
    for (const d of [0, 77, 200]) {
      const near = layoutHandles([axis(d, 89.9), axis(0, 0), axis(90, 0)]);
      expect(Math.hypot(near[0].x - exact[0].x, near[0].y - exact[0].y)).toBeLessThan(2);
    }
  });

  it('pushes apart axes that project onto each other (including all three on one line, or all end-on)', () => {
    for (const axes of [
      [axis(0, 0), axis(0, 0), axis(0, 0)],
      [axis(0, 0), axis(180, 0), axis(2, 5)],
      [{ x: 0, y: 0, z: 1 }, { x: 0, y: 0, z: -1 }, { x: 0, y: 0, z: 1 }],
      [axis(45, 80), axis(-30, 85), axis(200, 89)],
    ]) wellSpaced(layoutHandles(axes));
  });

  it('a random sweep of camera angles always gives well-spaced handles', () => {
    let seed = 12345;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    for (let k = 0; k < 300; k++) {
      // A random orthonormal triad seen by the camera.
      const q = [rnd() - 0.5, rnd() - 0.5, rnd() - 0.5, rnd() - 0.5];
      const l = Math.hypot(...q);
      const [w, x, y, z] = q.map((v) => v / l);
      const m = [
        [1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)],
        [2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)],
        [2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)],
      ];
      wellSpaced(layoutHandles([0, 1, 2].map((c) => ({ x: m[0][c], y: m[1][c], z: m[2][c] }))));
    }
  });

  it('without axes, falls back to fixed angles', () => {
    wellSpaced(layoutHandles(null));
  });
});
