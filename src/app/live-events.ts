/**
 * The events of a drag preview (issue #223). While a node is dragged only the path after its burn is flown, a slice of samples at a time, and
 * the core finds its events only in the full replay after the drag. Until then they are found here, on the samples as they land, so
 * the markers move with the line. Pure. Display only.
 *
 * The rule is the core's (core/src/mission/events.rs): a periapsis is where r . v relative to a body goes from negative to positive, an apoapsis
 * the reverse, for every body within reach; crossings of the spheres it watches. The samples are the full replay's own, so the same ones are found, but
 * for the refinement: a cubic Hermite between two samples here, the integrator's interpolant there (a few hundred metres apart at most; live-events.test.ts). On a
 * nearly circular orbit there are as many as the core finds, and no apoapsis is made up for an escape.
 *
 * The end of a flight: the preview stops at the end of the step that goes below a surface or the top of an atmosphere, so that is an impact,
 * or an atmosphere entry, to within a step.
 */
import type { EventKind, TrajectoryEvent } from './mission-layer';

/** Numbers per sample: t x y z vx vy vz mass (REPLAY_SAMPLE_STRIDE). */
const S = 8;

export interface LiveBody {
  id: string;
  /** Reference radius, m. */
  refRadius: number;
  /** Top of its atmosphere above that, m; 0: none. */
  atmosphere: number;
}

/** Samples between two looks at which bodies are near enough to matter. */
const BLOCK = 24;
/** Blocks between two looks at every body: in between, those that cannot come within reach that soon, even at FAST times their speed or FAST_SPEED (m/s), are left out. */
const LOOK = 8, FAST = 4, FAST_SPEED = 1e5;
/** Within a block the bodies' places come from cubics between its ends and its middle, if those are about this near, m: asking the ephemeris for every sample is most of the work. */
const CUBIC_OFF = 20;

export class LiveEvents {
  /** What has been found so far, by time. */
  events: TrajectoryEvent[] = [];
  private last: Float64Array | null = null;
  /** The bodies being watched (indices), and the craft relative to each of them at the last sample and this one. */
  private near: number[] = [];
  private reach: readonly number[] = [];
  /** The bodies that may matter up to `clear`, s. */
  private maybe: readonly number[] = [];
  private clear = -Infinity;
  private rel0: Float64Array;
  private rel1: Float64Array;
  private readonly p: Float64Array;
  private readonly v: Float64Array;
  private has0 = false;
  /** The spheres watched in this block, each with the place of its body in `near`. */
  private around: { b: number; radius: number }[] = [];
  /** The bodies' places at the start, the middle and the end of the block (in the order of `near`), its start and half its length; null: asked for at every sample. */
  private readonly knots: { p: Float64Array; v: Float64Array }[];
  private cubic: { t: number; h: number } | null = null;
  private readonly every: readonly number[];

  constructor(
    private readonly bodies: readonly LiveBody[],
    /** Positions and velocities at t of `which` bodies, in that order (ICRF, 3 numbers each); false where they are not known. */
    private readonly evaluate: (t: number, which: readonly number[], pos: Float64Array, vel: Float64Array) => boolean,
  ) {
    const n = bodies.length;
    this.rel0 = new Float64Array(6 * n);
    this.rel1 = new Float64Array(6 * n);
    this.p = new Float64Array(3 * n);
    this.v = new Float64Array(3 * n);
    this.every = bodies.map((_, i) => i);
    this.knots = [0, 1, 2].map(() => ({ p: new Float64Array(3 * n), v: new Float64Array(3 * n) }));
  }

  /**
   * Start over, from the sample the preview goes on from (null: from its first one). `reach`: per body, how near the craft must be for its
   * events to be wanted, m (the list leaves out a distant body's anyway, and evaluating every body at every sample is most of the work).
   */
  begin(sample: Float64Array | null, reach: readonly number[]): void {
    this.events = [];
    this.last = sample && sample.slice(0, S);
    this.reach = reach;
    this.clear = -Infinity;
  }

  /** The next slice. `spheres`: the ones whose crossings are events; `ended`: the flight ended here, before the plan does. */
  add(x: Float64Array, spheres: readonly { body: string; radius: number }[], ended: boolean): void {
    const found: TrajectoryEvent[] = [];
    for (let from = 0; from + S <= x.length; from += BLOCK * S) {
      const to = Math.min(x.length, from + BLOCK * S);
      this.look(this.last ?? x.subarray(0, S), x[to - S], x[Math.min(x.length, from + LOOK * BLOCK * S) - S]);
      if (this.has0) this.span((this.last ?? x)[0], x[to - S]);
      this.around = spheres.flatMap((s) => {
        const b = this.near.findIndex((y) => this.bodies[y].id === s.body);
        return b < 0 ? [] : [{ b, radius: s.radius }];
      });
      for (let o = from; o + S <= to; o += S) {
        const ok = this.relative(x, o, this.rel1);
        if (ok && this.has0 && this.last && x[o] > this.last[0]) this.between(this.last, x.subarray(o, o + S), found);
        this.last = x.subarray(o, o + S);
        this.has0 = ok;
        [this.rel0, this.rel1] = [this.rel1, this.rel0];
      }
    }
    this.last = this.last && this.last.slice();
    found.sort((a, b) => a.t - b.t);
    if (ended && this.last && this.has0) this.end(this.last, found);
    this.events.push(...found);
  }

  /** Watch the bodies that can come within reach from sample `a` until time t; every one is looked at only when the last look at them all does not hold until then, and that look is to hold until `ahead`. */
  private look(a: Float64Array, t: number, ahead: number): void {
    const all = !(t <= this.clear);
    this.near = (all ? this.every : this.maybe) as number[];
    this.cubic = null;
    this.has0 = this.relative(a, 0, this.rel0);
    if (!this.has0) return;
    const r = this.rel0, of = this.near;
    const within = (i: number, way: (speed: number) => number) => Math.hypot(r[6 * i], r[6 * i + 1], r[6 * i + 2]) - way(Math.hypot(r[6 * i + 3], r[6 * i + 4], r[6 * i + 5])) < this.reach[of[i]];
    if (all) {
      this.maybe = of.filter((_, i) => within(i, (v) => (ahead - a[0]) * Math.max(FAST * v, FAST_SPEED)));
      this.clear = ahead;
    }
    const at = of.flatMap((_, i) => (within(i, (v) => 1.5 * (t - a[0]) * v) ? [i] : []));
    this.near = at.map((i) => of[i]);
    at.forEach((i, k) => r.copyWithin(6 * k, 6 * i, 6 * i + 6));
  }

  /** From t0 to t1 the bodies' places may be read from cubics, if that is good enough. */
  private span(t0: number, t1: number): void {
    const h = (t1 - t0) / 2, [a, m, z] = this.knots;
    if (!(h > 0) || !this.evaluate(t0, this.near, a.p, a.v) || !this.evaluate(t0 + h, this.near, m.p, m.v) || !this.evaluate(t1, this.near, z.p, z.v)) return;
    // How far one cubic over the whole block is off in the middle: each of the two is off by a sixteenth of that.
    for (let k = 0; k < 3 * this.near.length; k++) if (!(Math.abs((a.p[k] + z.p[k]) / 2 + (h / 4) * (a.v[k] - z.v[k]) - m.p[k]) < 16 * CUBIC_OFF)) return;
    this.cubic = { t: t0, h };
  }

  /** The bodies near at time t, into p and v. */
  private bodiesAt(t: number): boolean {
    if (!this.cubic) return this.evaluate(t, this.near, this.p, this.v);
    const { h } = this.cubic, w = (t - this.cubic.t) / h, i = w < 1 ? 0 : 1, a = this.knots[i], z = this.knots[i + 1], u = w - i, u2 = u * u, u3 = u2 * u;
    const p1 = 3 * u2 - 2 * u3, m0 = (u3 - 2 * u2 + u) * h, m1 = (u3 - u2) * h, d = (6 * u - 6 * u2) / h, n0 = 3 * u2 - 4 * u + 1, n1 = 3 * u2 - 2 * u;
    for (let k = 0; k < 3 * this.near.length; k++) {
      // (From the first end on, so that a place so far from the origin keeps its last digits.)
      const D = z.p[k] - a.p[k];
      this.p[k] = a.p[k] + p1 * D + m0 * a.v[k] + m1 * z.v[k];
      this.v[k] = d * D + n0 * a.v[k] + n1 * z.v[k];
    }
    return true;
  }

  private relative(x: Float64Array, o: number, out: Float64Array): boolean {
    if (!this.bodiesAt(x[o])) return false;
    for (let b = 0; b < this.near.length; b++) for (let k = 0; k < 3; k++) {
      out[6 * b + k] = x[o + 1 + k] - this.p[3 * b + k];
      out[6 * b + 3 + k] = x[o + 4 + k] - this.v[3 * b + k];
    }
    return true;
  }

  private between(a: Float64Array, z: Float64Array, found: TrajectoryEvent[]): void {
    const { rel0: p, rel1: q } = this;
    const h = z[0] - a[0];
    for (let b = 0; b < this.near.length; b++) {
      const o = 6 * b;
      const g0 = p[o] * p[o + 3] + p[o + 1] * p[o + 4] + p[o + 2] * p[o + 5];
      const g1 = q[o] * q[o + 3] + q[o + 1] * q[o + 4] + q[o + 2] * q[o + 5];
      const min = g0 < 0 && g1 >= 0;
      if (min || (g0 > 0 && g1 <= 0)) this.push(min ? 'periapsis' : 'apoapsis', b, a, z, h, this.root(o, h, (s) => (s[0] * s[3] + s[1] * s[4] + s[2] * s[5]) * (min ? 1 : -1)), found);
    }
    for (const x of this.around) {
      const { b } = x, o = 6 * b, R2 = x.radius * x.radius;
      const d0 = p[o] * p[o] + p[o + 1] * p[o + 1] + p[o + 2] * p[o + 2] - R2, d1 = q[o] * q[o] + q[o + 1] * q[o + 1] + q[o + 2] * q[o + 2] - R2;
      const into = d0 > 0 && d1 <= 0;
      if (into || (d0 <= 0 && d1 > 0)) this.push(into ? 'enter' : 'exit', b, a, z, h, this.root(o, h, (s) => (s[0] ** 2 + s[1] ** 2 + s[2] ** 2 - x.radius ** 2) * (into ? -1 : 1)), found, x.radius);
    }
  }

  private readonly s = new Float64Array(6);
  /** The craft relative to body o / 6, u of the way between the two samples. */
  private at(o: number, h: number, u: number): Float64Array {
    const { rel0: p, rel1: q, s } = this;
    const u2 = u * u, u3 = u2 * u;
    for (let k = 0; k < 3; k++) {
      const a = p[o + k], b = q[o + k], c = p[o + 3 + k], d = q[o + 3 + k];
      s[k] = (2 * u3 - 3 * u2 + 1) * a + (u3 - 2 * u2 + u) * h * c + (-2 * u3 + 3 * u2) * b + (u3 - u2) * h * d;
      s[k + 3] = ((6 * u2 - 6 * u) * (a - b)) / h + (3 * u2 - 4 * u + 1) * c + (3 * u2 - 2 * u) * d;
    }
    return s;
  }

  /** Where f, negative at the first sample, is no longer. */
  private root(o: number, h: number, f: (s: Float64Array) => number): number {
    let lo = 0, hi = 1;
    for (let k = 0; k < 40; k++) {
      const m = 0.5 * (lo + hi);
      if (f(this.at(o, h, m)) < 0) lo = m;
      else hi = m;
    }
    return hi;
  }

  private push(kind: EventKind, b: number, a: Float64Array, z: Float64Array, h: number, u: number, found: TrajectoryEvent[], sphere?: number): void {
    found.push(this.event(kind, b, a[0] + u * h, this.at(6 * b, h, u), a[7] + u * (z[7] - a[7]), sphere));
  }

  private event(kind: EventKind, i: number, t: number, s: Float64Array, mass: number, sphere?: number): TrajectoryEvent {
    const b = this.near[i];
    const distance = Math.hypot(s[0], s[1], s[2]);
    return { kind, t, body: this.bodies[b].id, distance, altitude: distance - this.bodies[b].refRadius, speed: Math.hypot(s[3], s[4], s[5]), rel: Array.from(s.subarray(0, 6)), mass, ...(sphere === undefined ? {} : { sphere }) };
  }

  private end(x: Float64Array, found: TrajectoryEvent[]): void {
    const over = (b: number) => Math.hypot(this.rel0[6 * b], this.rel0[6 * b + 1], this.rel0[6 * b + 2]) - this.bodies[this.near[b]].refRadius - this.bodies[this.near[b]].atmosphere;
    let b = 0;
    for (let i = 1; i < this.near.length; i++) if (over(i) < over(b)) b = i;
    found.push(this.event(this.bodies[this.near[b]].atmosphere > 0 ? 'atmosphere-entry' : 'impact', b, x[0], this.rel0.subarray(6 * b, 6 * b + 6), x[7]));
  }
}

/** The flight's events up to t. The same ones are asked for all through a drag, of what may be tens of thousands. */
let cutOff: { base: readonly TrajectoryEvent[]; t: number; events: TrajectoryEvent[] } | null = null;
function upTo(base: readonly TrajectoryEvent[], t: number): TrajectoryEvent[] {
  if (cutOff?.base !== base || cutOff.t !== t) cutOff = { base, t, events: base.filter((e) => e.t <= t) };
  return cutOff.events;
}

/**
 * The events to show during a preview: the flight's own up to where the preview goes on from, the ones found on it, and
 * beyond its end the ones of the line still drawn there, an edit older (`tail`; they are drawn faded).
 */
export function previewEvents(base: readonly TrajectoryEvent[], from: number, live: readonly TrajectoryEvent[], end: number, tail: readonly TrajectoryEvent[]): TrajectoryEvent[] {
  return upTo(base, from).concat(live, end === Infinity ? [] : tail.filter((e) => e.t > end));
}
