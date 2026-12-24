/**
 * Burn seeds (issues #202, #205; physics model 4). A burn gets a random 64-bit
 * seed when the game clock reaches its ignition; the core draws the burn's
 * execution error from it (core/src/mission/dispersion.rs, scheme 2). The page
 * only makes, stores and discards seeds: it never computes an error.
 *
 * A seed is kept as 16 lower-case hex digits (a JavaScript number can't hold 64 bits).
 */
/** First physics model whose plans store a seed per flown burn. */
export const SEED_MODEL = 4;

/** Where seeds come from: 16 hex digits, uniformly random. Tests pass their own. */
export type SeedSource = () => string;

/** The platform's cryptographic generator. */
export const randomSeed: SeedSource = () => {
  const b = new Uint32Array(2);
  crypto.getRandomValues(b);
  return hex((BigInt(b[0]) << 32n) | BigInt(b[1]));
};

const hex = (x: bigint): string => x.toString(16).padStart(16, '0');
