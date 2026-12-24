/**
 * Finding the drawn path's sample nearest the pointer without projecting every sample: a parking orbit flown for
 * years has millions, and the map looks on every pointer move. Pure.
 *
 * The samples are taken in blocks, each inside a sphere, and the blocks in groups. One whose sphere cannot reach
 * within the search radius of the pointer is skipped; the samples left are looked at one by one, in order, so the
 * answer is the one a search of every sample gives.
 */
const BLOCK = 4;
const GROUP = 8 * BLOCK;

/** Spheres (center x, y, z and radius, m) around each GROUP and each BLOCK samples. */
export interface PathBlocks {
  readonly groups: Float64Array;
  readonly blocks: Float64Array;
}
export const pathBlocks = (points: Float64Array): PathBlocks => ({ groups: spheres(points, GROUP), blocks: spheres(points, BLOCK) });

function spheres(points: Float64Array, size: number): Float64Array {
  const n = points.length / 3;
  const out = new Float64Array(4 * Math.ceil(n / size));
  for (let b = 0, i = 0; i < n; b += 4, i += size) {
    const end = 3 * Math.min(n, i + size);
    let r2 = 0;
    for (let k = 0; k < 3; k++) {
      let lo = Infinity, hi = -Infinity;
      for (let j = 3 * i + k; j < end; j += 3) {
        if (points[j] < lo) lo = points[j];
        if (points[j] > hi) hi = points[j];
      }
      out[b + k] = lo + (hi - lo) / 2;
      r2 += ((hi - lo) / 2) ** 2;
    }
    out[b + 3] = Math.sqrt(r2);
  }
  return out;
}

/** How the map projects: the camera's position (m), view and projection matrices (column-major, as three.js) and the canvas's size, px. */
export interface PickView {
  readonly cam: ArrayLike<number>;
  readonly view: ArrayLike<number>;
  readonly proj: ArrayLike<number>;
  readonly width: number;
  readonly height: number;
}

/**
 * Whether a sphere (m) may hold a point drawn within `radius` px of (px, py). Never false when it does.
 * In view space (z toward the camera) a point within the radius across the screen has |a x + c z| <= w * -z, with
 * a, c, w from the projection and the pointer; the two sides differ by at most `reach` times the distance between points.
 */
export function mayReach(v: PickView, c: ArrayLike<number>, o: number, r: number, px: number, py: number, radius: number): boolean {
  const m = v.view, p = v.proj;
  const dx = c[o] - v.cam[0], dy = c[o + 1] - v.cam[1], dz = c[o + 2] - v.cam[2];
  const x = m[0] * dx + m[4] * dy + m[8] * dz, y = m[1] * dx + m[5] * dy + m[9] * dz, z = m[2] * dx + m[6] * dy + m[10] * dz;
  // Generous against rounding.
  const R = r * (1 + 1e-6) + 1e-6 * (Math.abs(dx) + Math.abs(dy) + Math.abs(dz));
  if (z > R) return false; // all behind the camera
  const wx = (2 * radius) / v.width, cx = p[8] + (2 * px) / v.width - 1;
  if (Math.abs(p[0] * x + cx * z) + wx * z > R * (Math.hypot(p[0], cx) + wx)) return false;
  const wy = (2 * radius) / v.height, cy = p[9] + 1 - (2 * py) / v.height;
  return !(Math.abs(p[5] * y + cy * z) + wy * z > R * (Math.hypot(p[5], cy) + wy));
}

/**
 * The sample drawn nearest (px, py) within `radius` px, or -1. `project` gives a sample's place on the screen (false:
 * off camera) in `at`; `hidden` says whether a sample is behind a body, which is not a hit.
 */
export function nearestSample({ groups, blocks }: PathBlocks, count: number, view: PickView, px: number, py: number, radius: number, at: { x: number; y: number }, project: (i: number) => boolean, hidden: (i: number) => boolean): number {
  let best = radius * radius;
  let found = -1;
  const skip = (s: Float64Array, o: number) => !mayReach(view, s, o, s[o + 3], px, py, Math.sqrt(best));
  for (let i = 0; i < count;) {
    if (i % GROUP === 0 && skip(groups, (4 * i) / GROUP)) {
      i += GROUP;
      continue;
    }
    const end = Math.min(count, i + BLOCK);
    if (skip(blocks, (4 * i) / BLOCK)) {
      i = end;
      continue;
    }
    for (; i < end; i++) {
      if (!project(i)) continue;
      const d2 = (at.x - px) ** 2 + (at.y - py) ** 2;
      if (d2 < best && !hidden(i)) {
        best = d2;
        found = i;
      }
    }
  }
  return found;
}
