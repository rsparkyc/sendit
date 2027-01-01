/**
 * The app's single adapter to src/physics (body data, the ephemeris's chunk
 * evaluation, shared types). Nothing else in src/app imports from the physics
 * modules. Body count and order always come from the data.
 *
 * The physics itself runs in the Rust core (WebAssembly): it builds every
 * ephemeris chunk and flies every trajectory. TypeScript only evaluates chunks
 * the core built (polynomial evaluation, for drawing and for the planner's
 * Lambert grid), which test/ephemeris-golden.test.ts pins to the golden digests.
 */
import { ChebyshevEphemeris, CHUNK_DAYS } from '../physics/chebyshev-ephemeris';
import { assetBoundaries, laterBoundaries } from '../physics/checkpoint-asset';
import { J2000_BODIES, type BodyData } from '../physics/solar-system';
export type { Burn } from '../physics/types';
export { CHECKPOINT_ASSET_URL, LATER_ASSET_URL } from '../physics/checkpoint-asset';

export interface BodyInfo {
  readonly index: number;
  readonly id: string;
  /** Display name from the data (e.g. "Mars", not "Mars system barycenter"). */
  readonly name: string;
  /** Id of the planet a moon belongs to, from the data's `parent` field. */
  readonly parentId: string | null;
  /** m^3/s^2 */
  readonly gm: number;
  /** Mean radius, m: drawing size only. */
  readonly radius: number;
  /** Reference radius, m (BodyData.referenceRadius): what every altitude is measured from, as in the mission layer. */
  readonly refRadius: number;
  /** Barycentric ICRF state at J2000, m and m/s (for deriving parents and periods). */
  readonly state0: readonly number[];
  /** Spin-axis unit vector (ICRF), if the data has one. */
  readonly pole: readonly number[] | null;
  /** Its bulge, where the data has one: J2 and the radius it refers to, m. */
  readonly j2?: number;
  readonly j2Radius?: number;
  /** A small moon on a given path, which moves nothing but a craft (BodyData.onPath). */
  readonly onPath?: boolean;
}

export const BODIES: readonly BodyInfo[] = J2000_BODIES.map((b, index) => ({
  index,
  id: b.id,
  name: b.displayName ?? b.name,
  parentId: b.parent ?? null,
  gm: b.gm,
  radius: b.radius,
  refRadius: b.referenceRadius,
  state0: b.state,
  pole: b.pole ?? null,
  ...(b.j2 && b.j2Radius ? { j2: b.j2, j2Radius: b.j2Radius } : {}),
  ...(b.onPath ? { onPath: true } : {}),
}));

export const BODY_GM: Float64Array = Float64Array.from(BODIES.map((b) => b.gm));

export function bodyIndex(id: string): number {
  return BODIES.findIndex((b) => b.id === id);
}

/**
 * Main-thread ephemeris: holds whatever chunks have been installed (built by
 * the chunk pool or the replay worker, in any order, anywhere in time) and
 * evaluates them. Never builds. Chunks can be evicted to keep memory bounded;
 * an evicted chunk is simply requested again (rebuilt bit-identically).
 */
export class Ephemeris {
  private readonly eph = new ChebyshevEphemeris(J2000_BODIES);
  readonly count = this.eph.count;
  readonly chunkSpan = this.eph.layout.chunkSpan;
  readonly t0 = this.eph.t0;
  /** Float64 elements per chunk; must match on both threads. */
  readonly chunkLength = this.eph.layout.chunkLength;

  chunkIndex(t: number): number {
    return this.eph.chunkIndex(t);
  }

  /** Start time of chunk k. */
  chunkStart(k: number): number {
    return this.t0 + k * this.chunkSpan;
  }

  has(k: number): boolean {
    return this.eph.hasChunk(k);
  }

  /** True if t can be evaluated without building anything. */
  covers(t: number): boolean {
    return this.has(this.chunkIndex(t));
  }

  /** True if every chunk of [ta, tb] is installed. */
  coversRange(ta: number, tb: number): boolean {
    for (let k = this.chunkIndex(ta); k <= this.chunkIndex(tb); k++) if (!this.has(k)) return false;
    return true;
  }

  /** Install a chunk built elsewhere (any order; ignored if already present). Returns true if new. */
  install(k: number, coeffs: Float64Array): boolean {
    if (this.eph.hasChunk(k)) return false;
    this.eph.addChunk(k, coeffs);
    return true;
  }

  /** Drop chunks (memory budget). Returns how many were dropped. */
  evict(ks: Iterable<number>): number {
    return this.eph.evict(ks);
  }

  /** Indices of every installed chunk, ascending. */
  chunks(): number[] {
    return this.eph.builtChunks();
  }

  /** Coefficients of an installed chunk (shared; do not mutate). */
  chunk(k: number): Float64Array | undefined {
    return this.eph.getChunk(k);
  }

  /**
   * Positions (and velocities) of all bodies at t, ICRF barycentric, m and m/s.
   * Returns false, writing nothing, if t is not covered: never builds.
   */
  evaluate(t: number, pos: Float64Array, vel: Float64Array | null): boolean {
    if (!this.covers(t)) return false;
    this.eph.evaluate(t, pos, vel);
    return true;
  }

  /** The same (same bits) for some bodies only: bodies[j] at 3j. Costs only them, and the rest of a moon's or planet's own system. */
  evaluateBodies(t: number, bodies: ArrayLike<number>, pos: Float64Array, vel: Float64Array | null): boolean {
    if (!this.covers(t)) return false;
    this.eph.evaluateBodies(t, bodies, pos, vel);
    return true;
  }

  /** The underlying Chebyshev ephemeris (evaluation only). */
  get physics(): ChebyshevEphemeris {
    return this.eph;
  }
}

/**
 * Chunk indices whose start is covered by the shipped checkpoint assets
 * (1950 to 2500): each of these builds independently from its own checkpoint.
 */
export function assetChunkRange(chunkSpan: number): { lo: number; hi: number } {
  return { lo: assetBoundaries(chunkSpan).first, hi: laterBoundaries(chunkSpan).last - 1 };
}

const LATER_FROM = laterBoundaries(CHUNK_DAYS * 86400).first;
/** Whether chunk k needs the later of the two assets (checkpoints.ts). */
export const needsLater = (k: number): boolean => k >= LATER_FROM;

/** Physics body data, for the mission adapter's world (launch starts need it). Opaque to the rest of the app. */
export const BODY_DATA: readonly BodyData[] = J2000_BODIES;
export type { BodyData };

/**
 * An ephemeris whose missing chunks come from `source` (the planner worker: the
 * Rust core builds them, CoreEngine.ensureChunk). Only evaluates.
 */
export function sourcedEphemeris(source: (k: number) => Float64Array): ChebyshevEphemeris {
  return new ChebyshevEphemeris(J2000_BODIES, { source });
}
