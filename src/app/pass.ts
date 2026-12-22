/**
 * How far off a closest approach can be, in numbers a player can use (issue #207). Pure; shared by the replay worker
 * (the ± on closest approaches), the correction planner (planner-core.ts) and the tests, so both say the same thing.
 *
 * THE ±. The error band's flights put every error of every burn at its bound, 3.46 sigma, which is right for drawing
 * everything that can happen and alarming as a number. The ± shown is the 95 % range: in 19 flights of 20 the pass is no
 * further than that from the number shown ("about 2 sigma").
 *
 * HOW. A pass is described by its angular momentum vector h about the body and its energy e, which follow the burn errors
 * almost linearly even when the altitude does not (a pass aimed near the planet's center can only end up higher). The
 * band's design is orthogonal, so the mean square of h's deviations over its flights, over 3.46^2, is h's covariance
 * (core/src/mission/dispersion.rs sample_draws). The altitude's spread follows from a fixed set of normal points put
 * through the exact h -> periapsis relation.
 */
import { bPlane } from './planning-layer';
import { ECLIPTIC_POLE } from './orbit-elements';

export type Vec3 = [number, number, number];
export type Cov3 = [Vec3, Vec3, Vec3];

/** The band's error bound in sigmas, 2 sqrt(3): each axis of each burn is at plus or minus this in every flight. */
export const BAND_SIGMAS = 2 * Math.sqrt(3);

/** A pass of a body: angular momentum (m^2/s), energy (m^2/s^2) and the time of the closest sample. */
export interface Pass { h: Vec3; e: number; t: number }

export const cross3 = (a: ArrayLike<number>, b: ArrayLike<number>): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** Closest radius of the conic with angular momentum h and energy e, m (0 when h is). */
export function periapsisRadius(h: ArrayLike<number>, e: number, mu: number): number {
  const h2 = h[0] * h[0] + h[1] * h[1] + h[2] * h[2];
  return h2 / (mu + Math.sqrt(Math.max(0, mu * mu + 2 * e * h2)));
}

/**
 * The state at the pass nearest in time to `t` in a flight relative to a body (7 numbers per sample: t, position,
 * velocity): the sample where it stops coming closer (its last one, when it ends in the body); null without one.
 */
export function passState(x: Float64Array, t: number): { t: number; r: Vec3; v: Vec3 } | null {
  const n = x.length / 7;
  const rv = (i: number) => x[7 * i + 1] * x[7 * i + 4] + x[7 * i + 2] * x[7 * i + 5] + x[7 * i + 3] * x[7 * i + 6];
  let best = -1;
  for (let i = 0; i < n; i++) {
    const pass = i + 1 < n ? rv(i) < 0 && rv(i + 1) >= 0 : rv(i) < 0;
    if (pass && (best < 0 || Math.abs(x[7 * i] - t) < Math.abs(x[7 * best] - t))) best = i;
  }
  if (best < 0) return null;
  const o = 7 * best;
  return { t: x[o], r: [x[o + 1], x[o + 2], x[o + 3]], v: [x[o + 4], x[o + 5], x[o + 6]] };
}

/** The same as a Pass. */
export function passAt(x: Float64Array, t: number, mu: number): Pass | null {
  const s = passState(x, t);
  return s && { h: cross3(s.r, s.v), e: (s.v[0] ** 2 + s.v[1] ** 2 + s.v[2] ** 2) / 2 - mu / Math.hypot(...s.r), t: s.t };
}

export const zeroCov = (): Cov3 => [[0, 0, 0], [0, 0, 0], [0, 0, 0]];

/** Covariance of the passes' angular momentum from the band's flights (all of one design's runs), about their mean. */
export function passCovariance(hs: readonly Vec3[]): Cov3 {
  const c = zeroCov();
  if (!hs.length) return c;
  const m = [0, 1, 2].map((k) => hs.reduce((s, h) => s + h[k], 0) / hs.length);
  for (const h of hs) for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) c[i][j] += ((h[i] - m[i]) * (h[j] - m[j])) / (hs.length * BAND_SIGMAS * BAND_SIGMAS);
  return c;
}

export const addCov = (a: Cov3, b: Cov3, kb = 1): Cov3 => a.map((r, i) => r.map((v, j) => v + kb * b[i][j])) as Cov3;

/** Inverse of the normal distribution (Acklam's rational approximation, good to 1e-9 relative). */
function probit(p: number): number {
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
  if (p > 0.5) return -probit(1 - p);
  if (p < 0.02425) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  const q = p - 0.5, r = q * q;
  return ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}

/** One flight of the band at an encounter: its pass (null: none) and its closest altitude, m. */
export interface BandPass { pass: Pass | null; altitude: number }

/**
 * How far off the closest approach shown at `altitude` can be, from the band's flights. Passes on a long approach go by
 * their angular momentum (header); on a nearly round orbit, where the energy counts as much, the altitudes themselves are
 * about normal.
 */
export function bandOdds(flights: readonly BandPass[], altitude: number, mu: number, radius: number): Odds {
  const ps = flights.flatMap((f) => (f.pass ? [f.pass] : []));
  if (ps.length === flights.length && ps.length) {
    const h = [0, 1, 2].map((k) => ps.reduce((s, p) => s + p.h[k], 0) / ps.length) as Vec3;
    const e = ps.reduce((s, p) => s + p.e, 0) / ps.length;
    const h2 = h[0] ** 2 + h[1] ** 2 + h[2] ** 2;
    if (1 + (2 * e * h2) / (mu * mu) > 0.8 ** 2) {
      // (A flight that ends in the body is shown at its surface; its pass is the one it would have made.)
      const at = altitude > 1000 ? altitude : periapsisRadius(h, e, mu) - radius;
      return passOdds({ h, e, altitude: at }, passCovariance(ps.map((p) => p.h)), mu, radius, altitude);
    }
  }
  const sigma = Math.sqrt(flights.reduce((s, f) => s + (f.altitude - altitude) ** 2, 0) / Math.max(1, flights.length)) / BAND_SIGMAS;
  const z = sigma > 0 ? Math.max(0, altitude) / sigma : altitude > 0 ? Infinity : 0;
  return { within: 1.96 * sigma, hit: z === Infinity ? 0 : 0.5 * Math.exp(-0.717 * z - 0.416 * z * z) };
}

const POINTS = 2048;
let points: Float64Array | null = null;
/** A fixed, evenly spread set of normal points in three dimensions (Halton sequence): nothing here is random. */
function normalPoints(): Float64Array {
  if (points) return points;
  const halton = (i: number, b: number) => { let f = 1, r = 0; for (let k = i; k > 0; k = Math.floor(k / b)) { f /= b; r += f * (k % b); } return r; };
  points = new Float64Array(3 * POINTS);
  for (let i = 0; i < POINTS; i++) [2, 3, 5].forEach((b, k) => { points![3 * i + k] = probit(halton(i + 1, b)); });
  return points;
}

/** Lower triangular root of a covariance that may be flat in some directions. */
function root(c: Cov3): Cov3 {
  const l = zeroCov();
  const eps = 1e-12 * Math.max(c[0][0], c[1][1], c[2][2]);
  for (let j = 0; j < 3; j++) {
    const d = c[j][j] - l[j].slice(0, j).reduce((s, v) => s + v * v, 0);
    if (!(d > eps)) continue;
    l[j][j] = Math.sqrt(d);
    for (let i = j + 1; i < 3; i++) l[i][j] = (c[i][j] - l[i].slice(0, j).reduce((s, v, k) => s + v * l[j][k], 0)) / l[j][j];
  }
  return l;
}

export interface Odds {
  /** In 95 % of flights the closest altitude is within this of the asked one, m. */
  within: number;
  /** Share of flights that hit the body. */
  hit: number;
}

/**
 * Where a pass ends up that is expected with angular momentum h and altitude `altitude`, when h has covariance `cov`:
 * the 95 % distance from `asked` (default: the altitude expected) and the chance to hit. `radius`: the body's.
 */
export function passOdds(pass: { h: Vec3; e: number; altitude: number }, cov: Cov3, mu: number, radius: number, asked = pass.altitude): Odds {
  const l = root(cov);
  const z = normalPoints();
  const r0 = periapsisRadius(pass.h, pass.e, mu);
  const off = new Float64Array(POINTS);
  let hits = 0;
  for (let i = 0; i < POINTS; i++) {
    const a = z[3 * i], b = z[3 * i + 1], c = z[3 * i + 2];
    const h = [pass.h[0] + l[0][0] * a, pass.h[1] + l[1][0] * a + l[1][1] * b, pass.h[2] + l[2][0] * a + l[2][1] * b + l[2][2] * c];
    // (The conic at the pass and the flight's own lowest point differ by a hair; only the difference is taken from it.)
    const alt = Math.max(-radius, pass.altitude + periapsisRadius(h, pass.e, mu) - r0);
    off[i] = Math.abs(alt - asked);
    if (alt <= 0) hits++;
  }
  off.sort();
  return { within: off[Math.ceil(0.95 * POINTS) - 1], hit: hits / POINTS };
}

/** Scale speed of an aim point on a bound approach, m/s (an unbound one uses its excess speed, which makes it the B-plane's). */
const BOUND_SPEED = 1000;

/** Where an approach is aimed, in the plane across its incoming direction. */
export interface AimPoint {
  /** Coordinates (ecliptic reference), m. */
  bt: number;
  br: number;
  /** Scale speed: |h| = w |(bt, br)|. The excess speed of a hyperbola. */
  w: number;
  /** Energy, m^2/s^2. */
  e: number;
  /** Time to periapsis, s (negative past it). */
  dtPeri: number;
}

/**
 * The aim point of a state relative to a body: its B-plane point when unbound; for a long ellipse (a return from the Moon)
 * the same thing across the direction from its apoapsis, where an arrival nearly falls in. NaN when neither applies.
 */
export function aimPoint(r: Vec3, v: Vec3, mu: number): AimPoint {
  const rn = Math.hypot(...r);
  const v2 = v[0] * v[0] + v[1] * v[1] + v[2] * v[2];
  const en = v2 / 2 - mu / rn;
  if (en > 0) {
    const b = bPlane(r, v, mu);
    return { bt: b.bt, br: b.br, w: b.vinf, e: en, dtPeri: b.dtPeri };
  }
  const rv = r[0] * v[0] + r[1] * v[1] + r[2] * v[2];
  const ev = [0, 1, 2].map((k) => r[k] * (v2 / mu - 1 / rn) - (v[k] * rv) / mu) as Vec3;
  const e = Math.hypot(...ev);
  if (!(e > 0.8) || !(en < 0)) return { bt: NaN, br: NaN, w: NaN, e: en, dtPeri: NaN };
  const a = -mu / (2 * en);
  const E = Math.sign(rv) * Math.acos(Math.max(-1, Math.min(1, (1 - rn / a) / e)));
  const S = ev.map((x) => x / e) as Vec3;
  const t = cross3(S, ECLIPTIC_POLE);
  const tn = Math.hypot(...t);
  const T = t.map((x) => x / tn) as Vec3;
  const R = cross3(S, T);
  const B = cross3(S, cross3(r, v)).map((x) => x / BOUND_SPEED);
  const d = (x: ArrayLike<number>) => B[0] * x[0] + B[1] * x[1] + B[2] * x[2];
  return { bt: d(T), br: d(R), w: BOUND_SPEED, e: en, dtPeri: -(E - e * Math.sin(E)) / Math.sqrt(mu / (a * a * a)) };
}

/** Distance of the aim point from the center for a pass at radius rp. */
export const aimDistance = (rp: number, p: Pick<AimPoint, 'w' | 'e'>, mu: number): number => Math.sqrt(Math.max(0, 2 * rp * (p.e * rp + mu))) / p.w;

/** Velocity a flyby through an aim point leaves with, m/s, in the axes (incoming, T, R). */
function leaving(bt: number, br: number, w: number, mu: number): Vec3 {
  const b = Math.max(1, Math.hypot(bt, br));
  const turn = 2 * Math.atan(mu / (b * w * w));
  return [w * Math.cos(turn), (-w * Math.sin(turn) * bt) / b, (-w * Math.sin(turn) * br) / b];
}

/**
 * What missing a flyby's aim costs after it: the typical (rms) difference between the velocity it leaves with and the one
 * the aim point gives, m/s, about what a burn soon after it has to make up to still reach the next stop.
 */
export function makeUp(p: Pick<AimPoint, 'bt' | 'br' | 'w' | 'e'>, aim: { bt: number; br: number }, cov: readonly (readonly number[])[], mu: number): number {
  if (!(p.e > 0)) return 0;
  const want = leaving(aim.bt, aim.br, p.w, mu);
  const a = Math.sqrt(Math.max(0, cov[0][0]));
  const b = a > 0 ? cov[1][0] / a : 0;
  const c = Math.sqrt(Math.max(0, cov[1][1] - b * b));
  const z = normalPoints();
  const n = 256;
  let s = 0;
  for (let i = 0; i < n; i++) {
    const v = leaving(p.bt + a * z[3 * i], p.br + b * z[3 * i] + c * z[3 * i + 1], p.w, mu);
    s += (v[0] - want[0]) ** 2 + (v[1] - want[1]) ** 2 + (v[2] - want[2]) ** 2;
  }
  return Math.sqrt(s / n);
}
