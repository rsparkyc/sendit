/**
 * Sampled spacecraft trajectories (dense output from the propagator) and their
 * evaluation. Pure.
 *
 * Layout: `data` holds n records of SAMPLE_STRIDE float64: t, x, y, z, vx, vy, vz
 * (ICRF barycentric, s, m, m/s), with strictly increasing t.
 */
import { seamBetween } from './seams';

export const SAMPLE_STRIDE = 7;

export interface Trajectory {
  readonly data: Float64Array;
  readonly n: number;
  /** The same samples with their masses (REPLAY_SAMPLE_STRIDE numbers each, the mass last): where it is the same the craft coasts. */
  readonly mass?: Float64Array;
  /** Times where it goes over to another flight (seams.ts). */
  readonly seams?: readonly number[];
}

/** Numbers per sample of Trajectory.mass (mission-layer.ts REPLAY_SAMPLE_STRIDE). */
const MASS_STRIDE = 8;

export function trajectoryFrom(data: Float64Array, mass?: Float64Array, seams?: readonly number[]): Trajectory {
  return { data, n: Math.floor(data.length / SAMPLE_STRIDE), mass, seams };
}

export function startTime(tr: Trajectory): number {
  return tr.data[0];
}

export function endTime(tr: Trajectory): number {
  return tr.data[(tr.n - 1) * SAMPLE_STRIDE];
}

/** Index i of the sample interval [t_i, t_{i+1}] containing t (clamped). */
export function findInterval(tr: Trajectory, t: number): number {
  let lo = 0;
  let hi = tr.n - 1;
  const d = tr.data;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (d[mid * SAMPLE_STRIDE] <= t) lo = mid;
    else hi = mid;
  }
  return lo;
}

/** A neighbor's stretch is used where it is at least this share of the one asked about and at most its inverse: a far shorter one would amplify rounding, a far longer one says little. */
const NEAR = 0.2;

/** Whether samples i and i + 1 are of one coast: no burn (the mass is the same), no stage dropped, not from one flight to another (known, or a jump between them). */
function coasts(tr: Trajectory, i: number): boolean {
  const { mass, seams, data } = tr;
  if (!mass || i < 0 || i + 1 >= tr.n || mass[i * MASS_STRIDE + 7] !== mass[(i + 1) * MASS_STRIDE + 7]) return false;
  const a = i * SAMPLE_STRIDE, b = a + SAMPLE_STRIDE;
  if (seamBetween(seams, data[a], data[b])) return false;
  // The mean velocity is that of the two ends, but for a fraction of its change (the line past a drag's preview is that of earlier edits).
  const h = data[b] - data[a];
  let off = 0, change = 0;
  for (let k = 1; k <= 3; k++) {
    off += ((data[b + k] - data[a + k]) / h - (data[a + 3 + k] + data[b + 3 + k]) / 2) ** 2;
    change += (data[b + 3 + k] - data[a + 3 + k]) ** 2;
  }
  return off <= 0.09 * change + 1e-4;
}

/** The polynomial last used: a line is made smooth by several points in each stretch. `z`: the samples' times from sample i, each twice; `c`: per axis its divided differences. */
const poly = { data: null as Float64Array | null, mass: undefined as Float64Array | undefined, seams: undefined as readonly number[] | undefined, i: -1, n: 0, z: new Float64Array(8), c: new Float64Array(24) };
const q = new Float64Array(8);

/** Make `poly` that of stretch i, `h` long: through the two samples on each side in a coast, else the nearest. */
function fit(tr: Trajectory, i: number, h: number): void {
  const d = tr.data, a = i * SAMPLE_STRIDE, { z, c } = poly;
  // The samples from `from` on, `m` of them.
  let from = i, m = 2;
  if (coasts(tr, i)) {
    const near = (j: number): boolean => {
      const w = (d[(j + 1) * SAMPLE_STRIDE] - d[j * SAMPLE_STRIDE]) / h;
      return w >= NEAR && w <= 1 / NEAR;
    };
    if (coasts(tr, i + 1) && near(i + 1)) m++;
    if (coasts(tr, i - 1) && near(i - 1)) {
      from--;
      m++;
    }
  }
  const n = 2 * m;
  for (let j = 0; j < n; j++) z[j] = d[(from + (j >> 1)) * SAMPLE_STRIDE] - d[a];
  for (let k = 1; k <= 3; k++) {
    const o = 8 * (k - 1);
    for (let j = 0; j < n; j++) q[j] = d[(from + (j >> 1)) * SAMPLE_STRIDE + k] - d[a + k];
    c[o] = q[0];
    for (let l = 1; l < n; l++) {
      for (let j = 0; j < n - l; j++) q[j] = z[j + l] === z[j] ? d[(from + (j >> 1)) * SAMPLE_STRIDE + 3 + k] : (q[j + 1] - q[j]) / (z[j + l] - z[j]);
      c[o + l] = q[0];
    }
  }
  poly.data = d;
  poly.mass = tr.mass;
  poly.seams = tr.seams;
  poly.i = i;
  poly.n = n;
}

/**
 * State at t: the polynomial through the positions and velocities of the samples about it, and its derivative. In a coast those are
 * the two on each side (degree 7), which is within some meters of the path however few samples a low orbit has;
 * in a burn, at its ends, and where the masses are not known, the nearest on each side (the cubic Hermite). Returns false if t is outside
 * the trajectory, or between two flights (seams). out: x y z vx vy vz.
 */
export function stateAt(tr: Trajectory, t: number, out: Float64Array): boolean {
  if (tr.n < 2 || t < startTime(tr) || t > endTime(tr)) return false;
  const i = findInterval(tr, t);
  const d = tr.data;
  const a = i * SAMPLE_STRIDE;
  const b = a + SAMPLE_STRIDE;
  const h = d[b] - d[a];
  if (!(h > 0) || t === d[a] || t === d[b]) {
    const o = t === d[b] ? b : a;
    for (let k = 0; k < 6; k++) out[k] = d[o + 1 + k];
    return true;
  }
  if (tr.seams?.length && seamBetween(tr.seams, d[a], d[b])) return false;
  if (poly.data !== d || poly.i !== i || poly.mass !== tr.mass || poly.seams !== tr.seams) fit(tr, i, h);
  const { n, z, c } = poly, x = t - d[a];
  for (let k = 0; k < 3; k++) {
    const o = 8 * k;
    let p = c[o + n - 1], v = 0;
    for (let j = n - 2; j >= 0; j--) {
      v = v * (x - z[j]) + p;
      p = p * (x - z[j]) + c[o + j];
    }
    out[k] = d[a + 1 + k] + p;
    out[k + 3] = v;
  }
  return true;
}
