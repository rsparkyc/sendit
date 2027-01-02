/**
 * The optional glow that travels along the drawn orbit lines ("Animate orbits", Settings window). Display only.
 *
 * A head with a crisp front runs along each line in the direction of motion, and what it has passed fades slowly.
 *  - A body's orbit: one sweep from the body around, the tail a quarter of a lap, then a pause. A sweep lasts the real
 *    orbital period, compressed: LEO 1.5 s, the Moon 3.7 s, Earth 5.5 s, Neptune 12 s, so farther orbits are always slower.
 *  - The trajectory: one head runs the whole flight, 0.3 s per low orbit, with a tail over the 10 orbits behind it, so
 *    that the lit bundle moves with the precession; a transfer is swept at a body orbit's pace. On a flight longer than
 *    100 low orbits' time (30 s) another head follows at that distance, so a pass never takes longer than that.
 * Within an orbit the glow moves evenly in orbital TIME (quick through periapsis, slow at apoapsis): it follows the
 * samples' times along the line and never assumes that the line closes, which it does not in most plotting frames.
 *
 * Every vertex carries (arrival: s into the pass at which the head gets there, pace: s per orbit, tail: s it takes to
 * fade), computed in float64 and handed to the GPU once per path build; a frame of the animation only changes a uniform.
 * A vertex's numbers depend on its own part of the flight and those before, never on later ones. The clock is wall time: warp,
 * scrubbing and path rebuilds do not move the glow. While it runs the trajectory is drawn dimmer (GLOW_DIM), or a lit
 * orbit would be lost among its neighbors. Pure apart from patching a material's shader.
 */
import type { LineBasicMaterial } from 'three';
import type { FramePath } from './paths';

// ---- Tuning ----------------------------------------------------------------
/** Seconds one sweep takes on an orbit of GLOW_REF_PERIOD. */
export const GLOW_BASE_SWEEP = 1.5;
/** The orbital period that GLOW_BASE_SWEEP belongs to, s (90 min: low Earth orbit). */
export const GLOW_REF_PERIOD = 90 * 60;
/** How strongly the period shows in the sweep time: 0 all alike, 1 true proportions. */
export const GLOW_EXPONENT = 0.15;
/** Seconds the head takes for one of the trajectory's orbits of GLOW_REF_PERIOD (others by the same exponent). */
export const GLOW_ORBIT = 0.3;
/** Length of the trajectory's tail, in orbits. */
export const GLOW_SPAN = 10;
/** Heads on one line are this many low orbits' time apart: the longest a pass takes. */
export const GLOW_REPEAT = 100;
/** Seconds without any glow between one pass's tail fading out and the next head appearing. */
export const GLOW_PAUSE = 3;
/** Length of the tail on a body's orbit, as a share of the lap. */
export const GLOW_TAIL = 0.25;
/** Length of the soft front, as a share of the lap. */
export const GLOW_HEAD = 0.039;
/** The glow eases in and out over this share of the lap where a pass starts and ends. */
export const GLOW_EDGE = 0.06;
/** At the head: the line's opacity rises by this factor (to 1 at most) and its color moves this far to white. */
export const GLOW_OPACITY_GAIN = 0.9;
export const GLOW_WHITEN = 0.8;
/** The trajectory's opacity is multiplied by this while the animation is on (its 0.9 becomes 0.4). */
export const GLOW_DIM = 0.4 / 0.9;
/** Opacity of the glow at its head on the faint revolutions, which it is drawn over (scene.ts). */
export const GLOW_FAINT = 0.5;
/** While a head moves faster than this (s per orbit), frames are drawn at about 60 fps, else at about 30. */
export const GLOW_QUICK = 2.5;
// ----------------------------------------------------------------------------

/** A body path counts as closed when its ends meet within this share of its extent. */
export const CLOSED_TOLERANCE = 0.05;
/** A period change beyond this factor ends a stretch of revolutions (a burn, not a perturbation). */
const PERIOD_CHANGE = 1.5;

/** Seconds one sweep takes on an orbit with this period (s). */
export function sweepSeconds(period: number): number {
  return GLOW_BASE_SWEEP * (period / GLOW_REF_PERIOD) ** GLOW_EXPONENT;
}

/** Seconds the trajectory's head takes for one orbit with this period (s). */
export function orbitSeconds(period: number): number {
  return GLOW_ORBIT * (period / GLOW_REF_PERIOD) ** GLOW_EXPONENT;
}
const REPEAT_SECONDS = GLOW_REPEAT * GLOW_ORBIT;

const smooth = (x: number): number => {
  const c = Math.min(1, Math.max(0, x));
  return c * c * (3 - 2 * c);
};

/** Where a line's pass stands (the shader's uniform): s since it began, the arrival it began from, s between heads, and whether arrivals count modulo that. */
export interface GlowClock { readonly elapsed: number; readonly start: number; readonly repeat: number; readonly wrap: boolean }

/** Brightness 0..1 of a vertex's (arrival, pace, tail). The shader below is the same formula. */
export function glowAt(arrival: number, pace: number, tail: number, c: GlowClock): number {
  let a = arrival - c.start;
  if (c.wrap) a -= c.repeat * Math.floor(a / c.repeat);
  const front = GLOW_HEAD * pace, edge = GLOW_EDGE * pace;
  const x = c.elapsed - a; // s since the front got here
  const body = x < front ? smooth(x / front) : Math.max(0, 1 - (x - front) / tail) ** 2;
  return body * smooth(a / edge) * smooth((c.repeat - a) / edge);
}

/** One drawn line's glow: 3 numbers per sample (arrival, pace, tail, all s) and how to run it. */
export interface LineGlow {
  readonly data: Float32Array;
  /** Seconds the head runs: a lap, the whole line, or the distance between heads on a longer one. */
  readonly repeat: number;
  /** Arrivals count modulo `repeat` (closed orbits, several heads); else what lies outside 0..repeat stays dark. */
  readonly wrap: boolean;
  /** The line's quickest pace, s per orbit, and its longest front and tail together, s. */
  readonly pace: number;
  readonly fade: number;
  /** Where a pass starts: the body's position at the time cursor, the line's first sample, or arrival 0 as given. */
  readonly from: 'cursor' | 'start' | 'zero';
  /** Time of arrival 0 (s), and s of the pass per s of time there: a start time becomes an arrival with these. */
  readonly t0: number;
  readonly rate: number;
}

/** Seconds from the head appearing to the tail having faded out. */
export function litSeconds(g: Pick<LineGlow, 'repeat' | 'fade'>): number {
  return g.repeat + g.fade;
}

/** Seconds from one pass's start to the next one's. */
export function cycleSeconds(g: Pick<LineGlow, 'repeat' | 'fade'>): number {
  return litSeconds(g) + GLOW_PAUSE;
}

/** A line of `total` s from end to end: one head, or several where that would take too long. */
const passOf = (total: number): { repeat: number; wrap: boolean } => ({ repeat: Math.min(total, REPEAT_SECONDS), wrap: total > REPEAT_SECONDS });

/** Whether the path is back where it started one `lap` after its first sample, relative to its own extent. */
export function pathCloses(p: FramePath, lap: number): boolean {
  const { points: q, times: ts } = p;
  const n = ts.length;
  if (n < 3) return false;
  const t = Math.min(ts[0] + lap, ts[n - 1]);
  let i = 0;
  while (i < n - 2 && ts[i + 1] < t) i++;
  const f = (t - ts[i]) / (ts[i + 1] - ts[i]);
  let gap = 0, extent = 0;
  for (let k = 0; k < 3; k++) {
    gap += (q[3 * i + k] + f * (q[3 * i + 3 + k] - q[3 * i + k]) - q[k]) ** 2;
    let lo = Infinity, hi = -Infinity;
    for (let j = 0; j < n; j++) { lo = Math.min(lo, q[3 * j + k]); hi = Math.max(hi, q[3 * j + k]); }
    extent += (hi - lo) ** 2;
  }
  return Math.sqrt(gap) <= CLOSED_TOLERANCE * Math.sqrt(extent);
}

/**
 * The glow of a body's path. `period` is the body's true orbital period: it sets the pace in every frame. A lap
 * is one period, or the whole drawn window when that is shorter (a surface frame draws one rotation).
 *  - Ends meet: from the body at the time cursor once around and back to it.
 *  - They don't: one head from the line's start to its end, a sweep per period (or for all of it, if that is less than 1.5).
 */
export function bodyGlow(p: FramePath, period: number): LineGlow | null {
  const ts = p.times, n = ts.length;
  if (n < 2 || !(period > 0) || !Number.isFinite(period)) return null;
  const t0 = ts[0], window = ts[n - 1] - t0;
  if (!(window > 0)) return null;
  const closed = pathCloses(p, Math.min(period, window));
  const lap = closed || window >= 1.5 * period ? Math.min(period, window) : window;
  const pace = sweepSeconds(period), tail = GLOW_TAIL * pace, rate = pace / lap;
  const data = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) {
    data[3 * i] = (ts[i] - t0) * rate;
    data[3 * i + 1] = pace;
    data[3 * i + 2] = tail;
  }
  return { data, ...(closed ? { repeat: pace, wrap: true } : passOf(window * rate)), pace, fade: GLOW_HEAD * pace + tail, from: closed ? 'cursor' : 'start', t0, rate };
}

/** The craft's orbit at some of its sample times: period (NaN when unbound) about the dominant body. */
export interface OrbitSamples {
  readonly t: ArrayLike<number>;
  readonly period: ArrayLike<number>;
  readonly body: ArrayLike<number>;
}

/**
 * A stretch of the flight from t0: revolutions of `period`, the last one cut short at t1, or one arc that lasts `period`
 * (less if cut at t1). The head takes `pace` s per period, and what it has passed fades in `tail` s.
 */
export interface GlowPart {
  readonly t0: number;
  readonly t1: number;
  readonly period: number;
  readonly pace: number;
  readonly tail: number;
  /** Kept from another line (keepParts): the arrival at t0 and the tail there, whatever the parts before it take. */
  readonly at?: { readonly arrival: number; readonly tail: number };
}

/**
 * Orbits go by GLOW_ORBIT, with GLOW_SPAN of them in the tail. An arc, or a stretch of so few orbits that it would flash
 * by, takes a body's sweep in all, and fades as low orbits do.
 */
function part(t0: number, t1: number, period: number): GlowPart {
  const orbit = orbitSeconds(period), slow = sweepSeconds(period) / Math.max(1, (t1 - t0) / period);
  return slow > orbit ? { t0, t1, period, pace: slow, tail: GLOW_SPAN * GLOW_ORBIT } : { t0, t1, period, pace: orbit, tail: GLOW_SPAN * orbit };
}

/**
 * Split a flight (up to `end`) into stretches of revolutions and the arcs between them.
 *  - Where the craft completes at least one revolution about one body with a steady period, that is a stretch
 *    of orbits.
 *  - Everything between (transfers, escapes, flybys, burns) is one arc, with its own duration as the period. An arc shorter than a quarter of the following period (an ascent, a burn) joins that stretch.
 */
export function glowParts(s: OrbitSamples, end: number): GlowPart[] {
  let n = s.t.length;
  while (n > 0 && s.t[n - 1] > end) n--;
  if (n < 2) return [];
  const stop = n < s.t.length ? end : s.t[n - 1];
  const out: GlowPart[] = [];
  let arc = -1; // start time index of the open arc
  for (let i = 0; i < n; ) {
    const P = s.period[i];
    let j = i + 1;
    if (P > 0) while (j < n && s.body[j] === s.body[i] && s.period[j] < P * PERIOD_CHANGE && s.period[j] > P / PERIOD_CHANGE) j++;
    const t1 = j < n ? s.t[j] : stop;
    // The stretch's period, from its middle: its first sample can still be inside the burn that led to it.
    const period = s.period[(i + j - 1) >> 1];
    // A little slack: "1 revolution" draws exactly one, from a burn's end that need not be a sample.
    if (P > 0 && t1 - s.t[i] >= 0.95 * period) {
      let t0 = s.t[i];
      if (arc >= 0) {
        if (t0 - s.t[arc] < 0.25 * period) t0 = s.t[arc];
        else out.push(part(s.t[arc], t0, t0 - s.t[arc]));
        arc = -1;
      }
      out.push(part(t0, t1, period));
      i = j;
    } else {
      if (arc < 0) arc = i;
      i++;
    }
  }
  if (arc >= 0 && stop > s.t[arc]) out.push(part(s.t[arc], stop, stop - s.t[arc]));
  return out;
}

/** Per part: arrival at its start, pace, and its tail there and once settled; `total`: the arrival at the end of the last. */
function runsOf(parts: readonly GlowPart[]): { runs: { base: number; pace: number; from: number; own: number }[]; total: number; longest: number } {
  let total = 0, tail = 0, longest = 0;
  const runs = parts.map((p, i) => {
    const { pace, tail: own } = p;
    const run = { base: p.at?.arrival ?? total, pace, from: p.at?.tail ?? (i ? tail : own), own };
    const laps = (p.t1 - p.t0) / p.period;
    total = run.base + laps * pace;
    tail = run.from + (own - run.from) * smooth(laps);
    longest = Math.max(longest, GLOW_HEAD * pace + Math.max(run.from, own));
    return run;
  });
  return { runs, total, longest };
}

/** The parts of a line up to time t, the last one ending there. (Each starts where the one before it ends: a kept one's t0 may be earlier.) */
export function partsUntil(parts: readonly GlowPart[], t: number): GlowPart[] {
  return parts.filter((p, i) => (i ? parts[i - 1].t1 : p.t0) < t).map((p) => (p.t1 > t ? { ...p, t1: t } : p));
}

/**
 * The parts of a line from time t on, for another one that is the same from there: they give its vertices the numbers they have, so that
 * these need not be sent to the graphics card again. The glow may skip at t, where the line has a gap (seams.ts).
 */
export function keepParts(parts: readonly GlowPart[], t: number): GlowPart[] {
  const { runs } = runsOf(parts);
  return parts.map((p, i): GlowPart => ({ ...p, at: { arrival: runs[i].base, tail: runs[i].from } })).filter((p) => p.t1 > t);
}

/**
 * The glow of the spacecraft's trajectory: one head through all its parts in order, each at its own pace. A part's tail
 * goes over to its own length from the part before's within the first lap, so that it has no step where two meet. `head`: the numbers of the first vertices,
 * when they are there already (they stay true: `parts` has their paces as they were); `end`: likewise of the last ones (keepParts).
 */
export function trajectoryGlow(times: ArrayLike<number>, parts: readonly GlowPart[], head?: Float32Array, end?: Float32Array): LineGlow | null {
  if (!parts.length || times.length < 2) return null;
  const n = times.length;
  const data = new Float32Array(3 * n);
  const { runs, total, longest } = runsOf(parts);
  if (!(total > 0)) return null;
  if (head) data.set(head);
  if (end) data.set(end, data.length - end.length);
  let k = 0;
  for (let i = head ? head.length / 3 : 0, z = n - (end ? end.length / 3 : 0); i < z; i++) {
    const t = times[i];
    while (k < parts.length - 1 && t >= parts[k].t1) k++;
    const p = parts[k], r = runs[k];
    const laps = Math.max(0, (Math.min(t, p.t1) - p.t0) / p.period);
    data[3 * i] = r.base + laps * r.pace;
    data[3 * i + 1] = r.pace;
    data[3 * i + 2] = r.from + (r.own - r.from) * smooth(laps);
  }
  return { data, ...passOf(total), pace: Math.min(...runs.map((r) => r.pace)), fade: longest, from: 'zero', t0: parts[0].t0, rate: 1 };
}

/** GlowClock for the shader: elapsed, start, repeat (s), wrap (1 / 0). */
export interface GlowUniform { value: { x: number; y: number; z: number; w: number } }
export const glowUniform = (): GlowUniform => ({ value: { x: 1e9, y: 0, z: 1, w: 0 } });

/** The running sweeps of all drawn lines, by line index. Times are wall-clock seconds given by the caller. */
export class OrbitGlow {
  private readonly lines: ({ glow: LineGlow | null; start: number; cursor: number; first: number } | undefined)[] = [];
  constructor(private readonly uniforms: readonly GlowUniform[]) {}

  /** The line was rebuilt (null: not drawn, or no glow). Its clock and latched start point carry on. */
  set(i: number, glow: LineGlow | null): void {
    const l = this.lines[i];
    if (l) l.glow = glow;
    else if (glow) this.lines[i] = { glow, start: -Infinity, cursor: 0, first: 0 };
  }

  clear(): void {
    this.lines.length = 0;
    for (const u of this.uniforms) u.value.x = 1e9;
  }

  /**
   * Advance to wall time `now` (s) with the time cursor at `t`; the quickest pace now showing (s per orbit), or 0 if nothing is lit.
   * Tails that only fade, their heads gone, count as GLOW_QUICK: slow.
   */
  update(now: number, t: number): number {
    let fastest = 0;
    this.lines.forEach((l, i) => {
      const g = l?.glow;
      if (!l || !g) return;
      const cycle = cycleSeconds(g);
      if (!(now >= l.start && now < l.start + cycle)) {
        // The next cycle follows on the last one, or starts now after a break (hidden tab, newly drawn line).
        l.start = now >= l.start && now < l.start + 2 * cycle ? l.start + cycle : now;
        l.cursor = t;
        l.first = g.t0;
      }
      const elapsed = now - l.start;
      const v = this.uniforms[i].value;
      v.x = elapsed;
      v.y = g.from === 'zero' ? 0 : ((g.from === 'cursor' ? l.cursor : l.first) - g.t0) * g.rate;
      v.z = g.repeat;
      v.w = g.wrap ? 1 : 0;
      const pace = elapsed < g.repeat + GLOW_HEAD * g.pace ? g.pace : GLOW_QUICK;
      if (elapsed < litSeconds(g) && (!fastest || pace < fastest)) fastest = pace;
    });
    return fastest;
  }
}

/** What a piece of a line needs for `mayShine`: its first and last arrival and its longest front and tail together, s. */
export interface GlowSpan { readonly from: number; readonly to: number; readonly fade: number }
export function glowSpan(data: Float32Array): GlowSpan {
  let fade = 0;
  for (let i = 0; i < data.length; i += 3) fade = Math.max(fade, GLOW_HEAD * data[i + 1] + data[i + 2]);
  return { from: data[0], to: data[data.length - 3], fade };
}
/** Whether any of a piece can be lit now: the rest need not be drawn where only the glow is. */
export function mayShine(s: GlowSpan, { x: elapsed, y: start, z: repeat, w: wrap }: GlowUniform['value']): boolean {
  const lo = Math.max(0, elapsed - s.fade), hi = Math.min(elapsed, repeat);
  if (hi < lo) return false;
  const a = s.from - start - hi, b = s.to - start - lo;
  return wrap ? Math.floor(b / repeat) >= Math.ceil(a / repeat) : a <= 0 && b >= 0;
}

const f = (x: number) => x.toFixed(6);
const VERTEX_DECL = 'attribute vec3 glow;\nvarying vec3 vGlow;\n';
const FRAGMENT_DECL = 'uniform vec4 uGlow;\nuniform float uLevel;\nvarying vec3 vGlow;\n';
// glowAt, per pixel: arrivals are continuous along the line, so where they wrap never falls between two vertices.
const BRIGHTNESS = `
  float a = vGlow.x - uGlow.y;
  if (uGlow.w > 0.5) a -= uGlow.z * floor(a / uGlow.z);
  float pace = max(vGlow.y, 1e-3);
  float front = ${f(GLOW_HEAD)} * pace, edge = ${f(GLOW_EDGE)} * pace;
  float x = uGlow.x - a;
  float tail = max(0.0, 1.0 - (x - front) / max(vGlow.z, 1e-3));
  float g = x < front ? smoothstep(0.0, 1.0, x / front) : tail * tail;
  g *= smoothstep(0.0, 1.0, a / edge) * smoothstep(0.0, 1.0, (uGlow.z - a) / edge) * uLevel;
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(1.0), ${f(GLOW_WHITEN)} * g);`;
/** The line itself with the glow on it, or only the glow, to be drawn over a faint line. */
const FRAGMENT = {
  line: `\n{${BRIGHTNESS}\n  diffuseColor.a = min(1.0, diffuseColor.a * (1.0 + ${f(GLOW_OPACITY_GAIN)} * g));\n}\n`,
  over: `\n{${BRIGHTNESS}\n  if (g < 0.004) discard;\n  diffuseColor.a *= g;\n}\n`,
};

/** Add the glow to a line material's shader (`over`: draw nothing but the glow), its strength times `level`, or give it back three.js's own shader. */
export function patchGlow(m: LineBasicMaterial, u: GlowUniform | null, kind: keyof typeof FRAGMENT = 'line', level: { value: number } = { value: 1 }): void {
  m.customProgramCacheKey = () => (u ? `orbit-glow-${kind}` : '');
  m.onBeforeCompile = u
    ? (s) => {
        s.uniforms.uGlow = u;
        s.uniforms.uLevel = level;
        s.vertexShader = VERTEX_DECL + s.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n  vGlow = glow;');
        s.fragmentShader = FRAGMENT_DECL + s.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>${FRAGMENT[kind]}`);
      }
    : () => {};
  m.needsUpdate = true;
}
