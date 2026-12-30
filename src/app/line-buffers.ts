/**
 * The memory for the lines of a drag. Each is a whole flight (megabytes), one comes in nearly every frame, and all of them are the same up to
 * the burn: so they are written in turns into a few buffers, which have that part already. A line is overwritten SLOTS lines later; `clear`
 * at the end of the drag leaves the last ones to whoever still has them. Pure.
 */
const SLOTS = 4;

export class LineBuffers {
  private slots: { memory: Float64Array; same: number }[] = [];
  private turn = 0;

  /**
   * Room for a line of `length` numbers, of which the first `same` are those of every line so far (that may become fewer, never others).
   * `has`: this many of them are there already; the caller writes all the rest.
   */
  next(length: number, same: number): { out: Float64Array; has: number } {
    const k = this.turn;
    this.turn = (k + 1) % SLOTS;
    let slot = this.slots[k];
    if (!slot || slot.memory.length < length) slot = this.slots[k] = { memory: new Float64Array(Math.ceil(length * 1.1)), same: 0 };
    const has = Math.min(slot.same, same);
    slot.same = same;
    return { out: slot.memory.subarray(0, length), has };
  }

  clear(): void {
    this.slots = [];
    this.turn = 0;
  }
}
