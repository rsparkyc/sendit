/**
 * What the map works out along the flight (the plane crossings, the event list and its markers, how much of the line is
 * drawn) reads the ephemeris, and does without where a chunk is not there: not arrived yet, or dropped for the memory
 * budget while the player looks at another date. Each keeps the chunks it had to do without here, and is worked out again
 * once one of them has come, not for every chunk that comes (#128).
 */
export class EphemerisGaps {
  private readonly lacked = new Set<number>();
  private last = NaN;

  constructor(private readonly eph: { chunkIndex(t: number): number; has(k: number): boolean }) {}

  /** Something is worked out for time t: remember its chunk if that is not there. */
  look(t: number): void {
    const k = this.eph.chunkIndex(t);
    if (k === this.last) return;
    this.last = k;
    if (!this.eph.has(k)) this.lacked.add(k);
  }

  /** Whether a part had to be left out. */
  get any(): boolean {
    return this.lacked.size > 0;
  }

  /** Whether some of what was lacking is there now. */
  filled(): boolean {
    for (const k of this.lacked) if (this.eph.has(k)) return true;
    return false;
  }
}
