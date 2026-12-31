/**
 * The surfaces of Phobos and Deimos, which are nowhere near spheres: radii on a grid of latitude and east longitude, made by
 * scripts/make-moon-shapes.py from shape models in NASA's Planetary Data System (Gaskell's of Phobos, Thomas's of Deimos). For
 * drawing only: a flight passes, and hits, a sphere of the mean radius (docs/mars-moons.md says how far apart the two are).
 */
import SHAPES from '../data/moon-shapes.json';
import { BODIES } from './physics';

export interface MoonShape {
  /** Rows of latitude, both poles included, and columns of longitude, once round. */
  readonly rows: number;
  readonly columns: number;
  /** How far out the surface is there, in the radii the body is drawn at (BODIES radius). Angles in rad. */
  radius(lat: number, lon: number): number;
  /** The farthest it goes. */
  readonly most: number;
  /** Directions out of the ground at the vertices of a sphere of so many segments (bodyFixedSphere's order). */
  normals(lonSegs: number, latSegs: number): number[];
}

const made = new Map<string, MoonShape | null>();

/** The shape of a body; null: it is drawn as a sphere. */
export function moonShape(id: string): MoonShape | null {
  let s = made.get(id);
  if (s === undefined) made.set(id, (s = id in SHAPES ? shapeOf(SHAPES[id as keyof typeof SHAPES], BODIES.find((b) => b.id === id)!.radius) : null));
  return s;
}

function shapeOf(d: { rows: number; columns: number; from: number; step: number; radii: string }, mean: number): MoonShape {
  const { rows, columns } = d, r = Float64Array.from(atob(d.radii), (c) => (d.from + d.step * c.charCodeAt(0)) / mean);
  const at = (i: number, j: number) => r[i * columns + (((j % columns) + columns) % columns)];
  /** Between the grid's points: linear both ways. */
  const radius = (lat: number, lon: number): number => {
    const y = Math.min(rows - 1, Math.max(0, (lat / Math.PI + 0.5) * (rows - 1))), x = (lon / (2 * Math.PI)) * columns;
    const i = Math.min(rows - 2, Math.floor(y)), j = Math.floor(x), v = y - i, u = x - j;
    return (1 - v) * ((1 - u) * at(i, j) + u * at(i, j + 1)) + v * ((1 - u) * at(i + 1, j) + u * at(i + 1, j + 1));
  };
  const normals = (lonSegs: number, latSegs: number): number[] => {
    const out: number[] = [], e = Math.PI / (rows - 1);
    for (let k = 0; k <= latSegs; k++) for (let l = 0; l <= lonSegs; l++) {
      // (At a pole there is no east: the mean of the ground around it.)
      const lat = Math.min(Math.PI / 2 - e / 2, Math.max(-Math.PI / 2 + e / 2, (k / latSegs - 0.5) * Math.PI)), pole = k === 0 || k === latSegs;
      const n = [0, 0, 0];
      for (let m = 0; m < (pole ? 12 : 1); m++) {
        const lon = pole ? (m / 12) * 2 * Math.PI : (l / lonSegs) * 2 * Math.PI, c = Math.cos(lat), s = Math.sin(lat), cl = Math.cos(lon), sl = Math.sin(lon);
        const q = radius(lat, lon), north = (radius(lat + e / 2, lon) - radius(lat - e / 2, lon)) / e / q, east = (radius(lat, lon + e / 2) - radius(lat, lon - e / 2)) / e / (q * c);
        n[0] += c * cl + north * s * cl + east * sl;
        n[1] += c * sl + north * s * sl - east * cl;
        n[2] += s - north * c;
      }
      const h = Math.hypot(...n);
      out.push(n[0] / h, n[1] / h, n[2] / h);
    }
    return out;
  };
  return { rows, columns, radius, normals, most: r.reduce((a, b) => Math.max(a, b), 0) };
}
