/** So long after what asked for it, ms, that it is not in the same frame. */
const APART = 40;

/**
 * What must follow the flight, but not in every frame: while a burn is dragged on the map a new flight comes with each, and a list or the
 * timeline drawn anew every time would take the time that the line needs. Runs at once when not `busy`, and while it
 * is always in a task of its own, not in the one the new flight comes in.
 */
export class Paced {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private ran = -Infinity;
  constructor(private readonly run: () => void, private readonly busy: () => boolean, private readonly every = 250) {}

  /** Run it now, or, while busy, once this long after the last time (with what holds then). */
  ask(): void {
    if (!this.busy()) return this.go();
    this.timer ??= setTimeout(() => this.go(), Math.max(APART, this.ran + this.every - performance.now()));
  }

  private go(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.ran = performance.now();
    this.run();
  }
}
