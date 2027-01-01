/**
 * The shipped checkpoint assets: full-precision integrator states at every chunk
 * boundary, so the Rust core builds any chunk from its own checkpoint
 * (core/src/chunk.rs reads, and core/tests/parity.rs checks, the format). Here
 * only their URLs and ranges.
 *
 *  - src/data/checkpoints-1950-2100.bin, 1.2 MB: every engine starts with it.
 *    The leaderboard's verifier has no other.
 *  - src/data/checkpoints-2100-2500.bin, 3.1 MB: goes on from the last one of
 *    the first, bit for bit (core/tests/later.rs). Loaded the first time
 *    something past 2100 is wanted (src/app/checkpoints.ts).
 *
 * Both are made by core/scripts/gen-checkpoints.sh. How good the positions are
 * that far out: docs/long-missions.md.
 */

/** Range of the first asset: boundaries covering 1950-01-01 .. 2100-01-01 (TDB days from J2000). */
export const ASSET_FIRST_DAY = -18262.5;
export const ASSET_LAST_DAY = 36525;
/** Where the later asset ends: 2500-01-01, the last date the app knows positions for (plan.ts LIMITS.latest). */
export const LATER_LAST_DAY = 182_621.5;

/** URLs of the assets (resolved by Vite at build time). */
export const CHECKPOINT_ASSET_URL: string = new URL('../data/checkpoints-1950-2100.bin', import.meta.url).href;
export const LATER_ASSET_URL: string = new URL('../data/checkpoints-2100-2500.bin', import.meta.url).href;

/** Boundary range of the first asset for a chunk span C (seconds). */
export function assetBoundaries(chunkSpan: number): { first: number; last: number } {
  return { first: Math.floor((ASSET_FIRST_DAY * 86400) / chunkSpan), last: Math.ceil((ASSET_LAST_DAY * 86400) / chunkSpan) };
}

/** Of the later one: it begins with the boundary the first ends with. */
export function laterBoundaries(chunkSpan: number): { first: number; last: number } {
  return { first: assetBoundaries(chunkSpan).last, last: Math.ceil((LATER_LAST_DAY * 86400) / chunkSpan) };
}
