/**
 * The shipped checkpoint asset (src/data/checkpoints-1950-2100.bin): full-precision
 * integrator states at every chunk boundary from 1950 to 2100, so the Rust core
 * builds any chunk in that range from its own checkpoint (core/src/chunk.rs reads,
 * and core/tests/parity.rs checks, the format). Here only its URL and range.
 */

/** Range of the shipped asset: boundaries covering 1950-01-01 .. 2100-01-01 (TDB days from J2000). */
export const ASSET_FIRST_DAY = -18262.5;
export const ASSET_LAST_DAY = 36525;

/** URL of the shipped asset (resolved by Vite at build time). */
export const CHECKPOINT_ASSET_URL: string = new URL('../data/checkpoints-1950-2100.bin', import.meta.url).href;

/** Boundary range of the shipped asset for a chunk span C (seconds). */
export function assetBoundaries(chunkSpan: number): { first: number; last: number } {
  return { first: Math.floor((ASSET_FIRST_DAY * 86400) / chunkSpan), last: Math.ceil((ASSET_LAST_DAY * 86400) / chunkSpan) };
}
