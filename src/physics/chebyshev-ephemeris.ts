/**
 * Production ephemeris EVALUATION: piecewise Chebyshev polynomials fitted to
 * the N-body integrator's output (the representation of JPL's DE files and
 * Principia's continuous trajectories). The chunks are built by the Rust core
 * (core/src/chunk.rs, nbody.rs; this file once held the TypeScript builder,
 * retired in #26); this class evaluates them for drawing and the planning aids,
 * with the same operations as core/src/cheb.rs (test/ephemeris-golden.test.ts).
 * A chunk not installed comes from `source` (the core) or throws.
 *
 * REPRESENTATION
 *  - Time is split into CHUNKS of CHUNK_DAYS = 128 days (`chunkSteps`
 *    integrator steps: 4096 at the default 1/32 d step), numbered by a signed
 *    index k: chunk k covers [t0 + k*C, t0 + (k+1)*C). Chunks k >= 0 come from
 *    forward integration from the epoch, chunks k < 0 from backward integration.
 *  - Inside a chunk each body has its own segment length L_b (a power-of-two
 *    number of steps dividing the chunk) and degree n_b. Each segment stores
 *    3*(n_b+1) coefficients of x(t), y(t), z(t) in the Chebyshev basis on
 *    [segStart, segStart + L_b], interleaved as c0x c0y c0z c1x c1y c1z ...
 *    Velocity is the derivative of the position polynomial.
 *  - SATELLITE SYSTEMS are stored the way JPL stores them (DE files hold the
 *    system barycenter, the satellite ephemerides hold the moons relative to
 *    it): the planet's slot holds the SYSTEM BARYCENTER B (smooth: it moves on
 *    the heliocentric orbit, plus cm-level solar-tide wiggles), each moon's
 *    slot holds the moon RELATIVE TO THAT BARYCENTER, r_i = q_i - B (a few
 *    1e8 m instead of 1e12 m). Evaluation rebuilds q_i = B + r_i and the
 *    planet from the barycenter's definition, q_P = B - sum_i (GM_i/GM_P) r_i.
 *    The planet needs no storage of its own (its barycentric motion, ~100 km
 *    wobbles at the moons' 2-17 d periods for Jupiter, would otherwise need
 *    segments as short as the moons'); relative to the barycenter a moon
 *    carries no reflex wobble of the planet caused by the other moons, which
 *    halves the segments needed (measured with the tuner), and a moon's
 *    position relative to its planet (what a flyby sees) carries its own fit
 *    error plus at most GM_moon/GM_P (< 1e-4) times the other moons'.
 *  - A chunk is ONE Float64Array holding every body's segments back to back;
 *    the offsets are a pure function of the layout, so nothing but the numbers
 *    needs storing or transferring (see `ChebyshevLayout`).
 *
 * FIT (the core's; described here because the layout follows from it)
 *  Least squares on the integrator's own grid: at every `stride`-th step inside
 *  the segment (including both ends; stride = segSteps/samples) the fit
 *  matches position, velocity*(L/2) and acceleration*(L/2)^2 (all in meters
 *  after that scaling) with equal weight. The sample abscissae are
 *  x_j = 2j/M - 1, exact rationals, so no cosine is ever needed: Chebyshev
 *  *nodes* are not required for a well-conditioned fit when the problem is
 *  oversampled 3x by derivative data and solved by Householder QR (only
 *  + - * / sqrt). The design matrix depends only on (M, degree), so its
 *  pseudo-inverse is computed once per configuration and every segment fit is
 *  a fixed-order matrix-vector product: cheap and bit-reproducible. Segments
 *  are fitted as soon as the integration has passed them, so a chunk build
 *  keeps only one segment of samples per body in memory.
 *
 * DETERMINISM: only + - * /, Math.sqrt, Math.floor, Math.abs, comparisons.
 * ECMAScript forbids fused multiply-add contraction, so each expression rounds
 * identically in every engine. Coefficients depend only on (bodies, h, t0,
 * layout) and the chunk index, never on build order, because each chunk is fit
 * from the integrator states of its own steps, and those states are always
 * produced by the same unbroken integration from the epoch (resumed, if at all,
 * from a full-precision checkpoint including the Kahan compensation terms).
 *
 * BOUNDARIES: intervals are half-open. A time exactly at a chunk or segment
 * boundary belongs to the later one; the chunk is floor((t - t0)/C) and the
 * segment floor((t - chunkStart)/L), clamped into the chunk.
 */
import type { Ephemeris } from './types';
import { DAY, DEFAULT_STEP, J2000_BODIES, type BodyData } from './solar-system';

/** Per-body fit: segment length in integrator steps, polynomial degree, samples per segment. */
export interface BodyFit {
  readonly segSteps: number;
  readonly degree: number;
  /** Sample intervals per segment; must divide segSteps. Default segSteps (every step). */
  readonly samples?: number;
}

/** Chunk duration, days. */
/**
 * Chunk span. Build cost is linear in the span with no measurable per-chunk
 * overhead (26 bodies, Node: 211 ms per 128 d, 421 per 256 d, 1678 per 1024 d,
 * all 1.67 yr/s), so the span sets time-to-first-view after a jump (one chunk
 * build from a shipped checkpoint) against the checkpoint asset size (1950-2100:
 * 1.07 MB at 128 d, 0.54 MB at 256 d, 0.13 MB at 1024 d). 128 d is the
 * smallest span the planetary segments allow (Uranus's barycenter: 128 d).
 */
export const CHUNK_DAYS = 128;

/** Integrator steps per chunk at step h (CHUNK_DAYS must be a whole number of steps). */
export function chunkStepsFor(h: number): number {
  const s = (CHUNK_DAYS * DAY) / h;
  if (Math.floor(s) !== s) throw new Error(`step ${h} s does not divide ${CHUNK_DAYS} days`);
  return s;
}

/** Steps per chunk at DEFAULT_STEP (4096). */
export const DEFAULT_CHUNK_STEPS = chunkStepsFor(DEFAULT_STEP);

/**
 * Tuned by test/chebyshev-tune.test.ts (TUNE=1 TUNE_CHUNKS=2: 0.7 years, ~145
 * orbits of Io): among segment lengths of 2^p steps and degrees 5..20, the fit
 * with the fewest coefficients per unit time whose maximum error against the
 * integrator, at held-out mid-step times, is below TUNE_TARGET, in the
 * quantity the slot stores (for a planet with moons the SYSTEM BARYCENTER, for
 * a moon its position RELATIVE TO THAT BARYCENTER; see REPRESENTATION).
 * segSteps are in steps of DEFAULT_STEP (1/32 d); samples = min(segSteps, 32).
 *
 * The degree cap trades storage for speed. Evaluation evaluates one segment per
 * body, so its cost is proportional to sum(degree+1); storage to
 * sum((degree+1)/length). Measured (same tuner): cap 12 -> sum 277, 306 MB per
 * century; cap 14 -> 323, 290 MB; cap 16 -> ~350, 266 MB; cap 20 -> ~370,
 * 245 MB. The moons dominate (Io alone 39 MB): a 1.77 d orbit needs ~1/7 of
 * its period per segment at degree 10 for mm accuracy (Chebyshev coefficients
 * of a circle fall like J_n(omega L/2)), and a looser target barely helps
 * (1 cm: 244 MB, 3 cm: 209 MB at cap 12). Evaluation is the hot path, so cap 12.
 * Comment: segment length, tuned max error. Several are at the float64 floor
 * (~2-3 mm at 5-40 AU).
 */
export const DEFAULT_FITS: Readonly<Record<string, BodyFit>> = {
  sun: { segSteps: 512, degree: 9, samples: 32 }, // 16 d, 2.0 mm
  mercury: { segSteps: 128, degree: 10, samples: 32 }, // 4 d, 0.9 mm
  venus: { segSteps: 512, degree: 10, samples: 32 }, // 16 d, 2.2 mm
  earth: { segSteps: 512, degree: 11, samples: 32 }, // 16 d, 1.8 mm (Earth-Moon barycenter)
  moon: { segSteps: 128, degree: 11, samples: 32 }, // 4 d, 2.3 mm (relative to the Earth-Moon barycenter)
  mars: { segSteps: 1024, degree: 11, samples: 32 }, // 32 d, 1.4 mm
  jupiter: { segSteps: 1024, degree: 12, samples: 32 }, // 32 d, 2.3 mm (system barycenter)
  saturn: { segSteps: 2048, degree: 8, samples: 32 }, // 64 d, 2.2 mm (system barycenter)
  uranus: { segSteps: 4096, degree: 10, samples: 32 }, // 128 d, 3.0 mm (system barycenter)
  neptune: { segSteps: 2048, degree: 5, samples: 32 }, // 64 d, 2.5 mm (system barycenter)
  pluto: { segSteps: 1024, degree: 5, samples: 32 }, // 32 d, 3.0 mm (system barycenter)
  io: { segSteps: 8, degree: 10, samples: 8 }, // 0.25 d, 2.3 mm
  europa: { segSteps: 8, degree: 11, samples: 8 }, // 0.25 d, 0.8 mm
  ganymede: { segSteps: 16, degree: 11, samples: 16 }, // 0.5 d, 1.5 mm
  callisto: { segSteps: 16, degree: 8, samples: 16 }, // 0.5 d, 2.6 mm
  tethys: { segSteps: 8, degree: 9, samples: 8 }, // 0.25 d, 1.3 mm
  dione: { segSteps: 8, degree: 8, samples: 8 }, // 0.25 d, 2.8 mm
  rhea: { segSteps: 16, degree: 10, samples: 16 }, // 0.5 d, 1.7 mm
  titan: { segSteps: 32, degree: 10, samples: 32 }, // 1 d, 1.2 mm
  iapetus: { segSteps: 64, degree: 9, samples: 32 }, // 2 d, 2.3 mm
  ariel: { segSteps: 8, degree: 8, samples: 8 }, // 0.25 d, 2.4 mm (Miranda's 1.4 d perturbation needs the shorter segment)
  umbriel: { segSteps: 16, degree: 11, samples: 16 }, // 0.5 d, 2.7 mm
  titania: { segSteps: 16, degree: 8, samples: 16 }, // 0.5 d, 2.8 mm
  oberon: { segSteps: 32, degree: 11, samples: 32 }, // 1 d, 2.5 mm
  miranda: { segSteps: 8, degree: 11, samples: 8 }, // 0.25 d, 1.6 mm
  // Mimas (0.94 d orbit): at 0.25 d the 9 grid nodes allow degree <= 12 under
  // the 4:3 rule below (best 6.6 mm); 0.125 d, degree 10 on 5 nodes (15
  // pos/vel/acc conditions for 11 coefficients) meets the target. Needed the
  // rule relaxed from 3:2 to 4:3 (no other fit uses the slack).
  mimas: { segSteps: 4, degree: 10, samples: 4 }, // 0.125 d, 2.1 mm
  enceladus: { segSteps: 8, degree: 11, samples: 8 }, // 0.25 d, 2.2 mm
  triton: { segSteps: 64, degree: 12, samples: 32 }, // 2 d, 2.1 mm
  charon: { segSteps: 64, degree: 11, samples: 32 }, // 2 d, 2.9 mm
  // On given paths (core/src/small_moons.rs): the core makes their series from the path itself, with these lengths and
  // degrees (core/data/mars-moons.txt), and appends them to the chunk; samples mean nothing for them.
  phobos: { segSteps: 8, degree: 17, samples: 8 }, // 0.25 d, 2 mm
  deimos: { segSteps: 16, degree: 11, samples: 16 }, // 0.5 d, 0.4 mm
};
/** Conservative fallback for bodies not yet tuned: 1 d segments at the default step. Retune when adding bodies. */
export const FALLBACK_FIT: BodyFit = { segSteps: 32, degree: 12, samples: 16 };

/** Error goal for tuning; the tests accept 1 cm. */
export const TUNE_TARGET = 3e-3;

/** Number of grid intervals the fit samples in a segment (default: every step). */
export function sampleIntervals(fit: BodyFit): number {
  return fit.samples ?? fit.segSteps;
}

// ---------------------------------------------------------------------------
// Fit basis: pseudo-inverse of the (pos, vel, acc) Chebyshev design matrix.

/** pinv is (degree+1) x rows, row-major; rows = 3*(M+1). */
export class ChebyshevLayout {
  readonly count: number;
  readonly h: number;
  readonly chunkSteps: number;
  /** Chunk duration, s. */
  readonly chunkSpan: number;
  readonly fits: readonly BodyFit[];
  /** Per body: segment length s, segments per chunk, start offset in chunk, 3*(degree+1). */
  readonly segLen: Float64Array;
  readonly twoOverLen: Float64Array;
  readonly segCount: Int32Array;
  readonly offset: Int32Array;
  readonly stride3: Int32Array;
  readonly degree: Int32Array;
  /** Per body: sample intervals per segment, and steps between samples. */
  readonly samples: Int32Array;
  readonly sampleStride: Int32Array;
  /**
   * Per body: the planet of a moon, or -1. A planet that is some moon's center
   * is stored as its system barycenter, and its moons relative to that
   * barycenter (see REPRESENTATION).
   */
  readonly center: Int32Array;
  /** Per moon: GM_moon / GM_planet (0 for bodies that are not moons). */
  readonly weight: Float64Array;
  /** Satellite systems: planet index, and its moons sysMoons[sysStart[s] .. sysStart[s+1]-1]. */
  readonly sysPlanet: Int32Array;
  readonly sysStart: Int32Array;
  readonly sysMoons: Int32Array;
  /** Per body: index of its satellite system, or -1. */
  readonly systemOf: Int32Array;
  /** Float64 elements per chunk. */
  readonly chunkLength: number;

  /**
   * @param centers per body, the index of its planet or -1 (default: none).
   * @param gm      per body GM; required when any center is given (barycenter weights).
   * @param onPath  per body, whether it is a small moon on a given path about its planet: it does not move the planet.
   */
  constructor(fits: readonly BodyFit[], h: number = DEFAULT_STEP, chunkSteps = chunkStepsFor(h), centers?: readonly number[], gm?: ArrayLike<number>, onPath: readonly boolean[] = []) {
    const n = fits.length;
    this.count = n;
    this.h = h;
    this.chunkSteps = chunkSteps;
    this.chunkSpan = chunkSteps * h;
    this.fits = fits.map((f) => ({ ...f }));
    this.segLen = new Float64Array(n);
    this.twoOverLen = new Float64Array(n);
    this.segCount = new Int32Array(n);
    this.offset = new Int32Array(n);
    this.stride3 = new Int32Array(n);
    this.degree = new Int32Array(n);
    this.samples = new Int32Array(n);
    this.sampleStride = new Int32Array(n);
    this.center = new Int32Array(n).fill(-1);
    this.weight = new Float64Array(n);
    this.systemOf = new Int32Array(n).fill(-1);
    const planets: number[] = [];
    const moonsOf: number[][] = [];
    if (centers !== undefined) {
      if (centers.length !== n) throw new Error('centers must have one entry per body');
      for (let i = 0; i < n; i++) {
        const c = centers[i];
        if (c < 0) continue;
        if (c >= i || centers[c] >= 0) throw new Error(`body ${i}: its center must precede it and not be a moon`);
        this.center[i] = c;
        let s = planets.indexOf(c);
        if (s < 0) {
          s = planets.length;
          planets.push(c);
          moonsOf.push([]);
        }
        moonsOf[s].push(i);
      }
      if (planets.length > 0 && gm === undefined) throw new Error('gm is required with centers');
    }
    const start: number[] = [0];
    const moons: number[] = [];
    planets.forEach((p, s) => {
      // Such a moon's path is about the planet, the others' about the system's barycenter: with both, the planet is not where the path starts.
      if (moonsOf[s].some((m) => onPath[m]) && !moonsOf[s].every((m) => onPath[m])) throw new Error(`body ${p}: moons of both kinds`);
      for (const m of moonsOf[s]) {
        this.weight[m] = onPath[m] ? 0 : gm![m] / gm![p];
        this.systemOf[m] = s;
        moons.push(m);
      }
      this.systemOf[p] = s;
      start.push(moons.length);
    });
    this.sysPlanet = Int32Array.from(planets);
    this.sysStart = Int32Array.from(start);
    this.sysMoons = Int32Array.from(moons);
    let off = 0;
    for (let i = 0; i < n; i++) {
      const f = fits[i];
      const M = sampleIntervals(f);
      if (!(f.segSteps >= 1) || chunkSteps % f.segSteps !== 0) throw new Error(`body ${i}: segSteps must divide chunkSteps`);
      if (!(M >= 1) || f.segSteps % M !== 0) throw new Error(`body ${i}: samples must divide segSteps`);
      if (9 * (M + 1) < 4 * (f.degree + 1)) throw new Error(`body ${i}: degree too high for segment (need 4 conditions per 3 coefficients)`);
      this.segLen[i] = f.segSteps * h;
      this.twoOverLen[i] = 2 / (f.segSteps * h);
      this.segCount[i] = chunkSteps / f.segSteps;
      this.degree[i] = f.degree;
      this.samples[i] = M;
      this.sampleStride[i] = f.segSteps / M;
      this.stride3[i] = 3 * (f.degree + 1);
      this.offset[i] = off;
      off += this.segCount[i] * this.stride3[i];
    }
    this.chunkLength = off;
  }

  static forBodies(bodies: readonly BodyData[], h: number = DEFAULT_STEP, chunkSteps = chunkStepsFor(h)): ChebyshevLayout {
    // DEFAULT_FITS are in steps of DEFAULT_STEP; rescale for other steps,
    // keeping the number of samples unless the segment has fewer steps.
    const r = DEFAULT_STEP / h;
    const fits = bodies.map((b): BodyFit => {
      const f = DEFAULT_FITS[b.id] ?? FALLBACK_FIT;
      const segSteps = Math.max(1, Math.round(f.segSteps * r));
      const samples = Math.min(sampleIntervals(f), segSteps);
      return { segSteps, degree: f.degree, samples };
    });
    return new ChebyshevLayout(fits, h, chunkSteps, centersOf(bodies), bodies.map((b) => b.gm), bodies.map((b) => b.onPath === true));
  }

  /** Bytes per Julian century. */
  bytesPerCentury(): { total: number; perBody: number[] } {
    const century = 36525 * 86400;
    const perBody: number[] = [];
    let total = 0;
    for (let i = 0; i < this.count; i++) {
      const b = (century / this.segLen[i]) * this.stride3[i] * 8;
      perBody.push(b);
      total += b;
    }
    return { total, perBody };
  }
}

/** Index of each body's parent (the body it is fitted relative to), or -1. */
export function centersOf(bodies: readonly BodyData[]): number[] {
  return bodies.map((b) => {
    if (b.parent === undefined) return -1;
    const c = bodies.findIndex((x) => x.id === b.parent);
    if (c < 0) throw new Error(`${b.id}: parent ${b.parent} not in the body list`);
    return c;
  });
}

/**
 * Turn raw evaluated entries (system barycenter B in each planet's slot, each
 * moon relative to B) into barycentric positions (and velocities) of every
 * body, in place: q_i = B + r_i, q_P = B - sum_i (GM_i/GM_P) r_i.
 * `only` restricts it to one system.
 */
function reconstruct(L: ChebyshevLayout, pos: Float64Array, vel: Float64Array | null, only = -1): void {
  const { sysPlanet, sysStart, sysMoons, weight } = L;
  const s0 = only >= 0 ? only : 0;
  const s1 = only >= 0 ? only + 1 : sysPlanet.length;
  // The three components are independent; each sees exactly the operations
  // of the per-component form x -= w_k * r_k (k ascending), r_k += B.
  for (let s = s0; s < s1; s++) {
    const p = 3 * sysPlanet[s];
    const a = sysStart[s];
    const b = sysStart[s + 1];
    const Bx = pos[p];
    const By = pos[p + 1];
    const Bz = pos[p + 2];
    let x = Bx;
    let y = By;
    let z = Bz;
    for (let k = a; k < b; k++) {
      const m = sysMoons[k];
      const w = weight[m];
      const i = 3 * m;
      const rx = pos[i];
      const ry = pos[i + 1];
      const rz = pos[i + 2];
      x -= w * rx;
      y -= w * ry;
      z -= w * rz;
      pos[i] = rx + Bx;
      pos[i + 1] = ry + By;
      pos[i + 2] = rz + Bz;
    }
    pos[p] = x;
    pos[p + 1] = y;
    pos[p + 2] = z;
    if (vel !== null) {
      const Vx = vel[p];
      const Vy = vel[p + 1];
      const Vz = vel[p + 2];
      let u = Vx;
      let v = Vy;
      let w3 = Vz;
      for (let k = a; k < b; k++) {
        const m = sysMoons[k];
        const w = weight[m];
        const i = 3 * m;
        const rx = vel[i];
        const ry = vel[i + 1];
        const rz = vel[i + 2];
        u -= w * rx;
        v -= w * ry;
        w3 -= w * rz;
        vel[i] = rx + Vx;
        vel[i + 1] = ry + Vy;
        vel[i + 2] = rz + Vz;
      }
      vel[p] = u;
      vel[p + 1] = v;
      vel[p + 2] = w3;
    }
  }
}

/**
 * Evaluation plan: bodies of equal segment length share the segment index,
 * the normalised argument x and so the whole sequence T_k(x), T_k'(x) at any
 * time. Pairs (a, b) of such bodies are evaluated in one loop that runs the
 * recurrence once and keeps both bodies' sums in registers; b has the lower
 * (or equal) degree, -1 if a is alone. Each body's own sums see exactly the
 * operations, in the order, of evalBody.
 */
function pairPlan(L: ChebyshevLayout): { a: Int32Array; b: Int32Array } {
  const n = L.count;
  const used = new Uint8Array(n);
  const A: number[] = [];
  const B: number[] = [];
  for (let i = 0; i < n; i++) {
    if (used[i]) continue;
    used[i] = 1;
    let j = -1;
    for (let k = i + 1; k < n; k++) {
      if (!used[k] && L.segLen[k] === L.segLen[i] && L.segCount[k] === L.segCount[i] && L.twoOverLen[k] === L.twoOverLen[i]) {
        j = k;
        break;
      }
    }
    if (j >= 0) used[j] = 1;
    if (j >= 0 && L.degree[j] > L.degree[i]) {
      A.push(j);
      B.push(i);
    } else {
      A.push(i);
      B.push(j);
    }
  }
  return { a: Int32Array.from(A), b: Int32Array.from(B) };
}

// ---------------------------------------------------------------------------
// Evaluation

function evalBody(
  layout: ChebyshevLayout,
  coeffs: Float64Array,
  b: number,
  local: number,
  pos: Float64Array,
  po: number,
  vel: Float64Array | null,
  vo: number,
): void {
  const L = layout.segLen[b];
  let s = Math.floor(local / L);
  const nseg = layout.segCount[b];
  if (s < 0) s = 0;
  else if (s >= nseg) s = nseg - 1;
  const x = (local - s * L) * layout.twoOverLen[b] - 1;
  const deg = layout.degree[b];
  let o = layout.offset[b] + s * layout.stride3[b];
  // k = 0, 1
  let px = coeffs[o] + x * coeffs[o + 3];
  let py = coeffs[o + 1] + x * coeffs[o + 4];
  let pz = coeffs[o + 2] + x * coeffs[o + 5];
  const x2 = 2 * x;
  let tPrev = 1;
  let t = x;
  if (vel === null) {
    for (let k = 2; k <= deg; k++) {
      const tn = x2 * t - tPrev;
      tPrev = t;
      t = tn;
      o += 3;
      px += tn * coeffs[o + 3];
      py += tn * coeffs[o + 4];
      pz += tn * coeffs[o + 5];
    }
  } else {
    let vx = coeffs[o + 3];
    let vy = coeffs[o + 4];
    let vz = coeffs[o + 5];
    let dPrev = 0;
    let d = 1;
    for (let k = 2; k <= deg; k++) {
      const tn = x2 * t - tPrev;
      const dn = 2 * t + x2 * d - dPrev;
      tPrev = t;
      t = tn;
      dPrev = d;
      d = dn;
      o += 3;
      const cx = coeffs[o + 3];
      const cy = coeffs[o + 4];
      const cz = coeffs[o + 5];
      px += tn * cx;
      py += tn * cy;
      pz += tn * cz;
      vx += dn * cx;
      vy += dn * cy;
      vz += dn * cz;
    }
    const sc = layout.twoOverLen[b];
    vel[vo] = vx * sc;
    vel[vo + 1] = vy * sc;
    vel[vo + 2] = vz * sc;
  }
  pos[po] = px;
  pos[po + 1] = py;
  pos[po + 2] = pz;
}

export interface ChebyshevEphemerisOptions {
  h?: number;
  t0?: number;
  /** Steps per chunk. Default: CHUNK_DAYS of steps. */
  chunkSteps?: number;
  /** Override the per-body fits (same order as bodies). */
  fits?: readonly BodyFit[];
  /** With `fits`: override the fit centers (default: each body's parent; -1 for barycentric fits). */
  centers?: readonly number[];
  /**
   * Called for a chunk that is not installed (the Rust core builds it: CoreEngine.ensureChunk);
   * without it, evaluating outside the installed chunks throws.
   */
  source?: (k: number) => Float64Array;
}

/**
 * Ephemeris backed by Chebyshev chunks built by the Rust core (core/src/chunk.rs)
 * and installed here: this class only evaluates them (positions, velocities, the
 * barycentric reconstruction of satellite systems). A missing chunk comes from
 * `source` if given, else evaluating it throws.
 */
export class ChebyshevEphemeris implements Ephemeris {
  readonly count: number;
  readonly gm: Float64Array;
  readonly t0: number;
  readonly layout: ChebyshevLayout;
  /** Built chunks by signed index. */
  private readonly chunks = new Map<number, Float64Array>();
  private readonly source: ((k: number) => Float64Array) | null;
  private readonly tmpP: Float64Array;
  private readonly tmpV: Float64Array;

  constructor(bodies: readonly BodyData[] = J2000_BODIES, opts: ChebyshevEphemerisOptions = {}) {
    const h = opts.h ?? DEFAULT_STEP;
    const chunkSteps = opts.chunkSteps ?? chunkStepsFor(h);
    this.count = bodies.length;
    this.gm = Float64Array.from(bodies.map((b) => b.gm));
    this.t0 = opts.t0 ?? 0;
    this.source = opts.source ?? null;
    this.layout = opts.fits
      ? new ChebyshevLayout(opts.fits, h, chunkSteps, opts.centers ?? centersOf(bodies), this.gm, bodies.map((b) => b.onPath === true))
      : ChebyshevLayout.forBodies(bodies, h, chunkSteps);
    this.tmpP = new Float64Array(3 * this.count);
    this.tmpV = new Float64Array(3 * this.count);
    this.need = new Uint8Array(this.count);
    this.sysNeed = new Uint8Array(this.layout.sysPlanet.length);
    const plan = pairPlan(this.layout);
    this.pairA = plan.a;
    this.pairB = plan.b;
  }

  /** Chunk index containing t. */
  chunkIndex(t: number): number {
    return Math.floor((t - this.t0) / this.layout.chunkSpan);
  }

  hasChunk(k: number): boolean {
    return this.chunks.has(k);
  }

  /** Coefficients of chunk k, if built. The array is shared; do not mutate. */
  getChunk(k: number): Float64Array | undefined {
    return this.chunks.get(k);
  }

  /** Indices of all built chunks, ascending. */
  builtChunks(): number[] {
    return [...this.chunks.keys()].sort((x, y) => x - y);
  }

  /**
   * The contiguous time range [tStart, tEnd) covered by built chunks around
   * time t (default: the epoch), or null if the chunk containing t is not built.
   */
  coveredRange(t: number = this.t0): { tStart: number; tEnd: number } | null {
    const k = this.chunkIndex(t);
    if (!this.chunks.has(k)) return null;
    let lo = k;
    let hi = k;
    while (this.chunks.has(lo - 1)) lo--;
    while (this.chunks.has(hi + 1)) hi++;
    const C = this.layout.chunkSpan;
    return { tStart: this.t0 + lo * C, tEnd: this.t0 + (hi + 1) * C };
  }

  /** Install a chunk (built by the core), in any order. */
  addChunk(k: number, coeffs: Float64Array): void {
    if (coeffs.length !== this.layout.chunkLength) throw new Error('chunk size does not match layout');
    this.chunks.set(k, coeffs);
    this.lastCoeffs = null;
  }

  /** Drop installed chunks to free memory (about 1.6 MB each). Returns how many were dropped. */
  evict(chunks: Iterable<number>): number {
    let n = 0;
    for (const k of chunks) if (this.chunks.delete(k)) n++;
    this.lastCoeffs = null;
    return n;
  }

  /** Make every chunk of [ta, tb] present (from `source`). */
  ensure(ta: number, tb: number): void {
    const ka = this.chunkIndex(ta);
    const kb = this.chunkIndex(tb);
    for (let k = Math.min(ka, kb); k <= Math.max(ka, kb); k++) this.chunk(k);
  }

  /** Coefficients of chunk k (from `source` if not installed). */
  private chunk(k: number): Float64Array {
    // Successive evaluations nearly always fall in the same chunk.
    if (k === this.lastK && this.lastCoeffs !== null) return this.lastCoeffs;
    let c = this.chunks.get(k);
    if (c === undefined) {
      if (!this.source) throw new Error(`ephemeris: chunk ${k} is not installed`);
      c = this.source(k);
      this.addChunk(k, c);
    }
    this.lastK = k;
    this.lastCoeffs = c;
    return c;
  }
  /** One-entry cache of chunk(k); cleared whenever a chunk is replaced or evicted. */
  private lastK = 0;
  private lastCoeffs: Float64Array | null = null;

  /**
   * Like evaluate, but never builds: returns false (leaving pos/vel untouched)
   * if the chunk containing t is not built.
   */
  tryEvaluate(t: number, pos: Float64Array, vel: Float64Array | null): boolean {
    if (!this.chunks.has(this.chunkIndex(t))) return false;
    this.evaluate(t, pos, vel);
    return true;
  }

  /**
   * Positions (and optionally velocities) of a subset of bodies: body
   * `bodies[j]` goes to pos[3j..3j+2] (vel likewise). Same bits as evaluate for
   * those bodies; costs only the bodies asked for (plus, for a planet or moon,
   * the rest of its satellite system, once per system). Builds the chunk if needed.
   */
  evaluateBodies(t: number, bodies: ArrayLike<number>, pos: Float64Array, vel: Float64Array | null): void {
    const L = this.layout;
    const rel = t - this.t0;
    const k = Math.floor(rel / L.chunkSpan);
    const coeffs = this.chunk(k);
    const local = rel - k * L.chunkSpan;
    const p = this.tmpP;
    const v = vel === null ? null : this.tmpV;
    const need = this.need;
    const sysNeed = this.sysNeed;
    need.fill(0);
    sysNeed.fill(0);
    for (let j = 0; j < bodies.length; j++) {
      const b = bodies[j];
      const s = L.systemOf[b];
      if (s < 0) need[b] = 1;
      else sysNeed[s] = 1;
    }
    for (let s = 0; s < sysNeed.length; s++) {
      if (sysNeed[s] === 0) continue;
      need[L.sysPlanet[s]] = 1;
      for (let i = L.sysStart[s]; i < L.sysStart[s + 1]; i++) need[L.sysMoons[i]] = 1;
    }
    // A body's evaluated value depends only on its own coefficients (a
    // position never on whether its velocity is computed), and a system's
    // reconstruction only on that system's values: evaluating each body and
    // reconstructing each system once gives the bits bodyState gives.
    for (let b = 0; b < this.count; b++) if (need[b] !== 0) evalBody(L, coeffs, b, local, p, 3 * b, v, 3 * b);
    for (let s = 0; s < sysNeed.length; s++) if (sysNeed[s] !== 0) reconstruct(L, p, v, s);
    for (let j = 0; j < bodies.length; j++) {
      const b = 3 * bodies[j];
      pos[3 * j] = p[b];
      pos[3 * j + 1] = p[b + 1];
      pos[3 * j + 2] = p[b + 2];
      if (v !== null) {
        vel![3 * j] = v[b];
        vel![3 * j + 1] = v[b + 1];
        vel![3 * j + 2] = v[b + 2];
      }
    }
  }
  private readonly need: Uint8Array;
  private readonly sysNeed: Uint8Array;
  /** See pairPlan. */
  private readonly pairA: Int32Array;
  private readonly pairB: Int32Array;

  /** Positions (and optionally velocities) of all bodies at t. No allocation once the chunk exists. */
  evaluate(t: number, pos: Float64Array, vel: Float64Array | null): void {
    if (vel === null) {
      // Same arithmetic as evalBody(..., null) for every body, then reconstruct.
      this.positions(t, pos);
      return;
    }
    const L = this.layout;
    const rel = t - this.t0;
    const k = Math.floor(rel / L.chunkSpan);
    const coeffs = this.chunk(k);
    const local = rel - k * L.chunkSpan;
    // Same arithmetic as evalBody(..., vel), two bodies of one segment length at a time (see pairPlan).
    const segLen = L.segLen;
    const segCount = L.segCount;
    const twoOverLen = L.twoOverLen;
    const offset = L.offset;
    const stride3 = L.stride3;
    const degree = L.degree;
    const PA = this.pairA;
    const PB = this.pairB;
    const np = PA.length;
    for (let q = 0; q < np; q++) {
      const a = PA[q];
      const b = PB[q];
      const len = segLen[a];
      let s = Math.floor(local / len);
      const nseg = segCount[a];
      if (s < 0) s = 0;
      else if (s >= nseg) s = nseg - 1;
      const x = (local - s * len) * twoOverLen[a] - 1;
      let o = offset[a] + s * stride3[a];
      let px = coeffs[o] + x * coeffs[o + 3];
      let py = coeffs[o + 1] + x * coeffs[o + 4];
      let pz = coeffs[o + 2] + x * coeffs[o + 5];
      let vx = coeffs[o + 3];
      let vy = coeffs[o + 4];
      let vz = coeffs[o + 5];
      const x2 = 2 * x;
      let tPrev = 1;
      let tc = x;
      let dPrev = 0;
      let d = 1;
      const end = o + 3 * degree[a];
      o += 6;
      if (b >= 0) {
        let ob = offset[b] + s * stride3[b];
        let qx = coeffs[ob] + x * coeffs[ob + 3];
        let qy = coeffs[ob + 1] + x * coeffs[ob + 4];
        let qz = coeffs[ob + 2] + x * coeffs[ob + 5];
        let wx = coeffs[ob + 3];
        let wy = coeffs[ob + 4];
        let wz = coeffs[ob + 5];
        const endB = ob + 3 * degree[b];
        for (ob += 6; ob <= endB; ob += 3, o += 3) {
          const tn = x2 * tc - tPrev;
          const dn = 2 * tc + x2 * d - dPrev;
          tPrev = tc;
          tc = tn;
          dPrev = d;
          d = dn;
          const cx = coeffs[o];
          const cy = coeffs[o + 1];
          const cz = coeffs[o + 2];
          px += tn * cx;
          py += tn * cy;
          pz += tn * cz;
          vx += dn * cx;
          vy += dn * cy;
          vz += dn * cz;
          const ex = coeffs[ob];
          const ey = coeffs[ob + 1];
          const ez = coeffs[ob + 2];
          qx += tn * ex;
          qy += tn * ey;
          qz += tn * ez;
          wx += dn * ex;
          wy += dn * ey;
          wz += dn * ez;
        }
        const sb = twoOverLen[b];
        vel[3 * b] = wx * sb;
        vel[3 * b + 1] = wy * sb;
        vel[3 * b + 2] = wz * sb;
        pos[3 * b] = qx;
        pos[3 * b + 1] = qy;
        pos[3 * b + 2] = qz;
      }
      for (; o <= end; o += 3) {
        const tn = x2 * tc - tPrev;
        const dn = 2 * tc + x2 * d - dPrev;
        tPrev = tc;
        tc = tn;
        dPrev = d;
        d = dn;
        const cx = coeffs[o];
        const cy = coeffs[o + 1];
        const cz = coeffs[o + 2];
        px += tn * cx;
        py += tn * cy;
        pz += tn * cz;
        vx += dn * cx;
        vy += dn * cy;
        vz += dn * cz;
      }
      const sa = twoOverLen[a];
      vel[3 * a] = vx * sa;
      vel[3 * a + 1] = vy * sa;
      vel[3 * a + 2] = vz * sa;
      pos[3 * a] = px;
      pos[3 * a + 1] = py;
      pos[3 * a + 2] = pz;
    }
    reconstruct(L, pos, vel);
  }

  positions(t: number, out: Float64Array): void {
    const L = this.layout;
    const rel = t - this.t0;
    const k = Math.floor(rel / L.chunkSpan);
    const coeffs = this.chunk(k);
    const local = rel - k * L.chunkSpan;
    // Same arithmetic as evalBody(..., null), inlined, two bodies of one
    // segment length at a time (see pairPlan): this is the hot path.
    const segLen = L.segLen;
    const segCount = L.segCount;
    const twoOverLen = L.twoOverLen;
    const offset = L.offset;
    const stride3 = L.stride3;
    const degree = L.degree;
    const PA = this.pairA;
    const PB = this.pairB;
    const np = PA.length;
    for (let q = 0; q < np; q++) {
      const a = PA[q];
      const b = PB[q];
      const len = segLen[a];
      let s = Math.floor(local / len);
      const nseg = segCount[a];
      if (s < 0) s = 0;
      else if (s >= nseg) s = nseg - 1;
      const x = (local - s * len) * twoOverLen[a] - 1;
      let o = offset[a] + s * stride3[a];
      let px = coeffs[o] + x * coeffs[o + 3];
      let py = coeffs[o + 1] + x * coeffs[o + 4];
      let pz = coeffs[o + 2] + x * coeffs[o + 5];
      const x2 = 2 * x;
      let tPrev = 1;
      let tc = x;
      const end = o + 3 * degree[a];
      o += 6;
      if (b >= 0) {
        let ob = offset[b] + s * stride3[b];
        let qx = coeffs[ob] + x * coeffs[ob + 3];
        let qy = coeffs[ob + 1] + x * coeffs[ob + 4];
        let qz = coeffs[ob + 2] + x * coeffs[ob + 5];
        const endB = ob + 3 * degree[b];
        for (ob += 6; ob <= endB; ob += 3, o += 3) {
          const tn = x2 * tc - tPrev;
          tPrev = tc;
          tc = tn;
          px += tn * coeffs[o];
          py += tn * coeffs[o + 1];
          pz += tn * coeffs[o + 2];
          qx += tn * coeffs[ob];
          qy += tn * coeffs[ob + 1];
          qz += tn * coeffs[ob + 2];
        }
        out[3 * b] = qx;
        out[3 * b + 1] = qy;
        out[3 * b + 2] = qz;
      }
      for (; o <= end; o += 3) {
        const tn = x2 * tc - tPrev;
        tPrev = tc;
        tc = tn;
        px += tn * coeffs[o];
        py += tn * coeffs[o + 1];
        pz += tn * coeffs[o + 2];
      }
      out[3 * a] = px;
      out[3 * a + 1] = py;
      out[3 * a + 2] = pz;
    }
    if (L.sysPlanet.length > 0) reconstruct(L, out, null);
  }

  bodyState(body: number, t: number, out: Float64Array): void {
    const L = this.layout;
    const rel = t - this.t0;
    const k = Math.floor(rel / L.chunkSpan);
    const coeffs = this.chunk(k);
    const local = rel - k * L.chunkSpan;
    const p = this.tmpP;
    const v = this.tmpV;
    const s = L.systemOf[body];
    if (s < 0) {
      evalBody(L, coeffs, body, local, p, 3 * body, v, 3 * body);
    } else {
      // A planet or moon needs its whole system (same arithmetic as evaluate).
      evalBody(L, coeffs, L.sysPlanet[s], local, p, 3 * L.sysPlanet[s], v, 3 * L.sysPlanet[s]);
      for (let i = L.sysStart[s]; i < L.sysStart[s + 1]; i++) {
        const m = L.sysMoons[i];
        evalBody(L, coeffs, m, local, p, 3 * m, v, 3 * m);
      }
      reconstruct(L, p, v, s);
    }
    for (let i = 0; i < 3; i++) {
      out[i] = p[3 * body + i];
      out[3 + i] = v[3 * body + i];
    }
  }
}
