/**
 * When the map's loop runs (main.ts `tick`), and when it rests.
 *
 * While something changes (a drag, the camera settling, the clock running) the loop runs on every animation frame. Awake
 * but otherwise still, only the optional animations (the orbits' glow, the Sun's prominences) move, and it runs at their
 * pace, every ANIMATION_MS: asking for the frames in between costs the browser a turn of everything for nothing. Every sign
 * of use gets the very next frame all the same. REST_AFTER_MS after the last sign of use (input, a change of the app's state, something come from a worker,
 * the clock running) they slow down and fade over REST_EASE_MS, and then the map is at rest: no animation frames and
 * nothing drawn, only a look every REST_POLL_MS at whether there is something to draw after all. So a change nobody
 * called `wake` for is drawn at most that much later. The next sign of use starts the animations where they stopped.
 *
 * The animations run on this clock (`seconds`), not on wall time: it stands still at rest, so their phase never jumps.
 */

/** Long enough for a whole sweep of the Earth's orbit (5.5 s) after the hand has left the mouse. */
export const REST_AFTER_MS = 8000;
/** How long the animations take to stop, and to start again. */
export const REST_EASE_MS = 1500;
export const WAKE_EASE_MS = 400;
/** Awake, with nothing else changing: a turn, and a frame of the animations, this often (30 a second). */
export const ANIMATION_MS = 1000 / 30;
/**
 * A turn that comes this much early still counts as due. Animation frames come in steps of the screen's (8.3 ms at 120 Hz),
 * and the frame asked for this long before the time is the one at it: every 4th frame at 120 Hz, every 2nd at 60.
 */
export const EARLY_MS = 5;
/** At rest: how often the loop looks whether there is something to draw. */
export const REST_POLL_MS = 250;
/** A full frame is drawn at least this often, whatever the loop knows of: awake, and at rest (a safety net only). */
export const AWAKE_DRAW_MS = 1000;
export const REST_DRAW_MS = 10_000;
/** A longer step of the animations' clock than this (a slow frame, a hidden tab) counts as this, s. */
const MAX_STEP = 0.25;

/** Awake or at rest, and the animations' strength and clock. Times are ms. */
export class MapRest {
  /** The animations' clock, s. */
  seconds = 0;
  private share = 1;
  private last: number;
  constructor(private stirred: number) {
    this.last = stirred;
  }

  /** A sign of use. */
  stir(now: number): void {
    this.stirred = Math.max(this.stirred, now);
  }

  /** Strength of the animations, 0 (at rest) to 1. */
  get level(): number {
    return this.share * this.share * (3 - 2 * this.share);
  }

  atRest(now: number): boolean {
    return this.share === 0 && now - this.stirred >= REST_AFTER_MS;
  }

  /** On to `now`; `steady` false: after a break, which the animations know nothing of. */
  step(now: number, steady = true): void {
    const dt = steady ? Math.min(MAX_STEP, Math.max(0, (now - this.last) / 1000)) : 0;
    this.last = now;
    const by = now - this.stirred < REST_AFTER_MS ? dt / (WAKE_EASE_MS / 1000) : -dt / (REST_EASE_MS / 1000);
    this.share = Math.min(1, Math.max(0, this.share + by));
    this.seconds += dt * this.level;
  }
}

/** What the loop needs of the browser (tests have their own). */
export interface LoopHost {
  now(): number;
  frame(f: (now: number) => void): void;
  later(f: () => void, ms: number): unknown;
  cancel(timer: unknown): void;
  hidden(): boolean;
}
const browser: LoopHost = {
  now: () => performance.now(),
  frame: (f) => void requestAnimationFrame(f),
  later: (f, ms) => setTimeout(f, ms),
  cancel: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
  hidden: () => document.hidden,
};

/**
 * One turn of the loop, and when it needs the next one, in the loop's time: NEXT_FRAME, or a time at which there is a frame of
 * the animations to draw, also at rest (their last one), or NOTHING_DUE. `steady` is false for the first turn after a break and for a look at rest: the time since the last
 * turn means nothing then.
 */
export type Tick = (now: number, steady: boolean) => number;
export const NEXT_FRAME = 0;
export const NOTHING_DUE = Infinity;

export class MapLoop {
  readonly rest: MapRest;
  private tick: Tick | null = null;
  /** An animation frame is on its way. */
  private asked = false;
  /** In the middle of a turn, and whether something in it called for another. */
  private turning = false;
  private woken = false;
  /** The next turn's timer: a look at rest, or the wait for a frame that is due later (`pacing`). */
  private timer: unknown = null;
  private pacing = false;
  private steady = false;

  constructor(private readonly host: LoopHost = browser) {
    this.rest = new MapRest(host.now());
  }

  start(tick: Tick): void {
    this.tick = tick;
    this.wake();
  }

  /** Something was used or has changed. Cheap, and allowed at any time, also before `start`. */
  wake(): void {
    this.rest.stir(this.host.now());
    if (this.turning) this.woken = true;
    else if (this.tick) this.ask(NEXT_FRAME);
  }

  /** A turn on the animation frame at `due`, instead of what was planned. */
  private ask(due: number): void {
    if (this.asked) return;
    if (this.timer !== null) {
      this.host.cancel(this.timer);
      this.timer = null;
      if (!this.pacing) this.steady = false;
    }
    const wait = due - EARLY_MS - this.host.now();
    if (wait > 0) {
      this.pacing = true;
      this.timer = this.host.later(() => { this.timer = null; this.ask(NEXT_FRAME); }, wait);
      return;
    }
    this.asked = true;
    this.host.frame((now) => {
      this.asked = false;
      const { steady } = this;
      this.steady = true;
      this.turn(now, steady);
    });
  }

  private turn(now: number, steady: boolean): void {
    this.rest.step(now, steady);
    this.woken = false;
    this.turning = true;
    let due: number;
    try {
      due = this.tick!(now, steady);
    } finally {
      this.turning = false;
    }
    if (this.woken) due = NEXT_FRAME;
    if (!this.rest.atRest(now)) due = Math.min(due, now + ANIMATION_MS);
    if (due < NOTHING_DUE) this.ask(due);
    else {
      this.pacing = false;
      this.timer = this.host.later(() => this.look(), REST_POLL_MS);
    }
  }

  private look(): void {
    this.timer = null;
    this.steady = false;
    // A hidden page draws nothing: it is woken when it is shown.
    if (!this.host.hidden()) this.turn(this.host.now(), false);
  }
}

/** Call `wake` at every sign of use the browser tells of, but for the map's own zoom (map-input.ts `changed`). */
export function wakeOnUse(wake: () => void, canvas: HTMLCanvasElement): void {
  for (const e of ['pointermove', 'pointerdown', 'pointerup', 'pointercancel', 'click', 'scroll', 'keydown', 'keyup', 'input', 'dragover', 'drop', 'resize', 'focus', 'pageshow'])
    window.addEventListener(e, wake, { capture: true, passive: true });
  document.addEventListener('visibilitychange', wake);
  canvas.addEventListener('webglcontextrestored', wake);
}
