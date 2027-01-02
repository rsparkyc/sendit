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
 * In a window without the focus the map saves power (`away`; a setting, ViewSettings.lowPowerUnfocused): the animations stop
 * at once, and what does change, the running clock too, is drawn at most every ANIMATION_MS. Changes there do not start the
 * animations. The pointer or a key used in it (`use`) has every animation frame, until AWAY_AFTER_MS after the last.
 *
 * The animations run on this clock (`seconds`), not on wall time: it stands still at rest, so their phase never jumps.
 */

/** Long enough for a whole sweep of the Earth's orbit (5.5 s) after the hand has left the mouse. */
export const REST_AFTER_MS = 8000;
/** In a window without the focus: this long after input it is back to saving power, and after the last change at rest. */
export const AWAY_AFTER_MS = 1000;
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
  /** The window has not the focus, and the map is to save power then. */
  away = false;
  private share = 1;
  private last: number;
  private used = -Infinity;
  constructor(private stirred: number) {
    this.last = stirred;
  }

  /** Something has changed. */
  stir(now: number): void {
    this.stirred = Math.max(this.stirred, now);
  }

  /** The user's hand is on it. */
  use(now: number): void {
    this.stir(now);
    this.used = Math.max(this.used, now);
  }

  /** Whether frames come at most every ANIMATION_MS, whatever changes. */
  slow(now: number): boolean {
    return this.away && now - this.used >= AWAY_AFTER_MS;
  }

  /** Strength of the animations, 0 (at rest) to 1. */
  get level(): number {
    return this.share * this.share * (3 - 2 * this.share);
  }

  atRest(now: number): boolean {
    return this.share === 0 && now - this.stirred >= (this.away ? AWAY_AFTER_MS : REST_AFTER_MS);
  }

  /** On to `now`; `steady` false: after a break, which the animations know nothing of. */
  step(now: number, steady = true): void {
    const dt = steady ? Math.min(MAX_STEP, Math.max(0, (now - this.last) / 1000)) : 0;
    this.last = now;
    const by = !this.away && now - this.stirred < REST_AFTER_MS ? dt / (WAKE_EASE_MS / 1000) : -dt / (REST_EASE_MS / 1000);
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
  /** The window has the focus (wherever in the page it is). */
  focused(): boolean;
}
const browser: LoopHost = {
  now: () => performance.now(),
  frame: (f) => void requestAnimationFrame(f),
  later: (f, ms) => setTimeout(f, ms),
  cancel: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
  hidden: () => document.hidden,
  focused: () => document.hasFocus(),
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
  /** Whether to save power in a window without the focus. Looked at in every turn: `wake` after a change. */
  savePower = true;
  /** When the last turn was. */
  private turned = -Infinity;
  private tick: Tick | null = null;
  /** An animation frame is on its way. */
  private asked = false;
  /** What time it is for. */
  private due = NEXT_FRAME;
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

  /** Something has changed. Cheap, and allowed at any time, also before `start`. */
  wake(): void {
    const now = this.host.now();
    this.rest.stir(now);
    if (this.turning) this.woken = true;
    else if (this.tick) this.ask(this.rest.slow(now) ? this.turned + ANIMATION_MS : NEXT_FRAME);
  }

  /** The user's hand is on the page. */
  use(): void {
    this.rest.use(this.host.now());
    this.wake();
  }

  /** A turn on the animation frame at `due`, instead of what was planned. */
  private ask(due: number): void {
    if (this.asked) {
      this.due = Math.min(this.due, due);
      return;
    }
    if (this.timer !== null) {
      this.host.cancel(this.timer);
      this.timer = null;
      if (!this.pacing) this.steady = false;
    }
    const wait = due - EARLY_MS - this.host.now();
    if (wait > 0) {
      this.pacing = true;
      this.timer = this.host.later(() => { this.timer = null; this.frame(due); }, wait);
    } else this.frame(due);
  }

  private frame(due: number): void {
    this.asked = true;
    this.due = due;
    this.host.frame((now) => {
      // After a pause Chrome may give a frame at once, with the time of the screen's last refresh: the one at `due` is still to
      // come. (Drawing in this one would save asking, but the animations' frames would come unevenly.)
      if (now < this.due - EARLY_MS) return this.frame(this.due);
      this.asked = false;
      const { steady } = this;
      this.steady = true;
      this.turn(now, steady);
    });
  }

  private turn(now: number, steady: boolean): void {
    this.turned = now;
    this.rest.away = this.savePower && !this.host.focused();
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
    if (this.rest.slow(now)) due = Math.max(due, now + ANIMATION_MS);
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

/** Tell the loop of every sign of use the browser knows of, but for the map's own zoom (map-input.ts `changed`). */
export function wakeOnUse(loop: MapLoop, canvas: HTMLCanvasElement): void {
  const use = () => loop.use(), wake = () => loop.wake();
  for (const e of ['pointermove', 'pointerdown', 'pointerup', 'pointercancel', 'click', 'keydown', 'keyup', 'input', 'dragover', 'drop', 'focus'])
    window.addEventListener(e, use, { capture: true, passive: true });
  for (const e of ['scroll', 'resize', 'pageshow']) window.addEventListener(e, wake, { capture: true, passive: true });
  document.addEventListener('visibilitychange', wake);
  canvas.addEventListener('webglcontextrestored', wake);
}
