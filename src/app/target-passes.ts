/**
 * The flight's passes of a target the replay's events know nothing of (the virtual craft; a vessel later): where the
 * distance between the two is least, found on the flown path. A long flight has millions of samples, so it is done in
 * slices between frames, once per flight and orbit; until it is through there is no answer yet.
 */
import { SLICE_SAMPLES, type SlicedJob } from './paths';
import type { Approach, BodyStates, TrackedTarget } from './target';
import { SAMPLE_STRIDE, type Trajectory } from './trajectory';

export interface Passes { list: Approach[]; gaps: boolean }

/** The target less the craft at t, into out: 'far' where a pass would say nothing, 'gap' where the ephemeris is missing. */
export type Between = (t: number, out: Float64Array) => 'ok' | 'far' | 'gap';

/**
 * Every pass between the times of `n` samples. The path is looked at every `step` s or more often (the target may go
 * round many times between two samples of a craft far out), and a pass is where the distance stops shrinking.
 * A flight that ends while it still shrinks passes nearest there.
 */
export function passesJob(n: number, timeAt: (i: number) => number, between: Between, step: number): SlicedJob<Passes> {
  const list: Approach[] = [];
  const d = new Float64Array(6);
  let gaps = false;
  /** Half the rate the squared distance grows at; NaN: no telling. */
  const rate = (t: number): number => {
    const x = between(t, d);
    if (x === 'gap') gaps = true;
    return x === 'ok' ? d[0] * d[3] + d[1] * d[4] + d[2] * d[5] : NaN;
  };
  const add = (t: number) => { if (between(t, d) === 'ok') list.push({ t, distance: Math.hypot(d[0], d[1], d[2]) }); };
  let i = 0, k = 1;
  let ta = NaN, ga = NaN;
  return {
    step(deadline) {
      if (n < 2) return { list, gaps };
      for (;;) {
        for (let left = SLICE_SAMPLES; left > 0; left--) {
          if (i === 0) { ta = timeAt(0); ga = rate(ta); i = 1; }
          const from = timeAt(i - 1), to = timeAt(i), m = Math.max(1, Math.ceil((to - from) / step));
          const tb = k >= m ? to : from + ((to - from) * k) / m, gb = rate(tb);
          if (ga < 0 && gb >= 0) {
            let lo = ta, hi = tb;
            for (let q = 0; q < 40 && hi - lo > 1e-6; q++) {
              const mid = (lo + hi) / 2;
              if (rate(mid) < 0) lo = mid;
              else hi = mid;
            }
            add((lo + hi) / 2);
          }
          ta = tb;
          ga = gb;
          if (++k > m) { k = 1; i++; }
          if (i >= n) {
            if (ga < 0) add(ta);
            return { list, gaps };
          }
        }
        if (performance.now() >= deadline) return null;
      }
    },
  };
}

export interface PassWorld {
  flight(): Trajectory | null;
  craft(t: number, out: Float64Array): boolean;
  bodies: BodyStates;
  /** How far from body `id` the craft may be for its passes to count, m. */
  reach(id: string): number;
  /** Goes up as ephemeris arrives. */
  coverage(): number;
  /** The answer is there: ask again. */
  found(): void;
}

/** Longest a slice takes, ms. */
const SLICE_MS = 4;

/** Keeps the passes of one target on the flight shown, and looks for them again when either is another one. */
export class PassFinder {
  private of: { flight: Trajectory; key: string; coverage: number } | null = null;
  private job: SlicedJob<Passes> | null = null;
  private got: Passes | null = null;
  private raf = 0;
  /** Slices worked so far, and the longest one, ms (tests). */
  readonly stats = { slices: 0, longest: 0 };

  constructor(private readonly world: PassWorld) {}

  /** The passes; null: still being looked for (`found` tells when they are there). */
  read(target: TrackedTarget): Passes | null {
    const flight = this.world.flight(), coverage = this.world.coverage();
    if (!flight || flight.n < 2 || !target.center) return { list: [], gaps: false };
    const { of } = this;
    const stale = of?.flight !== flight || of.key !== target.key || (!!this.got?.gaps && of.coverage !== coverage);
    if (stale) {
      this.of = { flight, key: target.key, coverage };
      this.got = null;
      this.job = this.start(target, flight, this.world.reach(target.center.id));
      this.slice();
    }
    return this.got;
  }

  private start(target: TrackedTarget, flight: Trajectory, reach: number): SlicedJob<Passes> {
    const sc = new Float64Array(6);
    // Often enough for a target that goes round quickly.
    const step = target.period / 24;
    return passesJob(flight.n, (i) => flight.data[i * SAMPLE_STRIDE], (t, out) => {
      const s = target.states(t, this.world.bodies);
      if (!s?.center) return 'gap';
      if (!this.world.craft(t, sc) || Math.hypot(sc[0] - s.center[0], sc[1] - s.center[1], sc[2] - s.center[2]) > reach) return 'far';
      for (let k = 0; k < 6; k++) out[k] = s.it[k] - sc[k];
      return 'ok';
    }, step);
  }

  private slice(): void {
    if (!this.job) return;
    const t0 = performance.now();
    this.got = this.job.step(t0 + SLICE_MS);
    this.stats.slices++;
    this.stats.longest = Math.max(this.stats.longest, performance.now() - t0);
    if (this.got) this.job = null;
    else if (!this.raf) this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      this.slice();
      if (this.got) this.world.found();
    });
  }
}
