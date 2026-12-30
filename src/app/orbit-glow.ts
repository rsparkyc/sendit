/**
 * The optional glow that travels along the drawn orbit lines ("Animate orbits", Map window). Display only.
 *
 * Each line gets one sweep of a soft comet in the direction of motion, then a pause, then the next sweep. The
 * sweep lasts the real orbital period, compressed: LEO 1.5 s, the Moon 3.7 s, Earth 5.5 s, Neptune 12 s, so
 * farther orbits are always slower and none is imperceptible. Within a sweep the glow moves evenly in orbital
 * TIME (quick through periapsis, slow at apoapsis), so it follows the samples' times along the line and never
 * assumes that the line closes, which it does not in most plotting frames.
 *
 * Every vertex carries (phase in laps, sweep seconds, weight), computed in float64 and handed to the GPU once
 * per path build; a frame of the animation only changes a uniform. The clock is wall time: warp, scrubbing and
 * path rebuilds do not move the glow. Pure apart from patching a material's shader.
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
/** Seconds without any glow between one sweep's tail fading out and the next head appearing. */
export const GLOW_PAUSE = 3;
/** Length of the tail, as a share of the lap. */
export const GLOW_TAIL = 0.18;
/** Length of the soft front of the head, as a share of the lap. */
export const GLOW_HEAD = 0.03;
/** The glow eases in and out over this share of the lap at a sweep's two ends. */
export const GLOW_EDGE = 0.06;
/** At the head: the line's opacity rises by this factor (to 1 at most) and its color moves this far to white. */
export const GLOW_OPACITY_GAIN = 0.9;
export const GLOW_WHITEN = 0.35;
/** Sweeps shorter than this (s) are drawn at about 60 fps, longer ones at about 30. */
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

/** Seconds from the head appearing to the tail having faded out. */
export function litSeconds(sweep: number): number {
  return sweep * (1 + GLOW_HEAD + GLOW_TAIL);
}

/** Seconds from one head appearing to the next. */
export function cycleSeconds(sweep: number): number {
  return litSeconds(sweep) + GLOW_PAUSE;
}

const smooth = (x: number): number => {
  const c = Math.min(1, Math.max(0, x));
  return c * c * (3 - 2 * c);
};

/** Brightness 0..1 at lap phase u (0 start, 1 end), `elapsed` seconds into the cycle. The shader below is the same formula. */
export function glowAt(u: number, elapsed: number, sweep: number): number {
  const d = elapsed / sweep - GLOW_HEAD - u; // how far the head is past this point, laps
  const body = d < 0 ? smooth(1 + d / GLOW_HEAD) : Math.max(0, 1 - d / GLOW_TAIL) ** 2;
  return body * smooth(u / GLOW_EDGE) * smooth((1 - u) / GLOW_EDGE);
}

/** One drawn line's glow: 3 numbers per sample (phase in laps, sweep seconds, weight 0..1) and how to run it. */
export interface LineGlow {
  readonly data: Float32Array;
  /** The longest sweep on the line, s: it sets the line's cycle. */
  readonly sweep: number;
  /** Phase counts modulo one lap (closed orbits, many revolutions); else the glow shows in laps 0..1 only. */
  readonly wrap: boolean;
  /** Where a sweep starts: the body's position at the time cursor, the line's first sample, or phase 0 as given. */
  readonly from: 'cursor' | 'start' | 'zero';
  /** Time of phase 0 and length of a lap, s: the sweep's start time becomes a phase with these. */
  readonly t0: number;
  readonly lap: number;
}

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
 *  - They don't, over less than 1.5 periods: one sweep from the line's start to its end.
 *  - They don't, over more: a sweep per period, all in step, like the trajectory's.
 */
export function bodyGlow(p: FramePath, period: number): LineGlow | null {
  const ts = p.times, n = ts.length;
  if (n < 2 || !(period > 0) || !Number.isFinite(period)) return null;
  const t0 = ts[0], window = ts[n - 1] - t0;
  if (!(window > 0)) return null;
  const closed = pathCloses(p, Math.min(period, window));
  const wrap = closed || window >= 1.5 * period;
  const lap = wrap ? Math.min(period, window) : window;
  const sweep = sweepSeconds(period);
  const data = new Float32Array(3 * n);
  const end = window / lap;
  for (let i = 0; i < n; i++) {
    const a = (ts[i] - t0) / lap;
    data[3 * i] = a;
    data[3 * i + 1] = sweep;
    data[3 * i + 2] = closed ? 1 : smooth(a / GLOW_EDGE) * smooth((end - a) / GLOW_EDGE);
  }
  return { data, sweep, wrap, from: closed ? 'cursor' : 'start', t0, lap };
}

/** The craft's orbit at some of its sample times: period (NaN when unbound) about the dominant body. */
export interface OrbitSamples {
  readonly t: ArrayLike<number>;
  readonly period: ArrayLike<number>;
  readonly body: ArrayLike<number>;
}

/** A stretch of the flight that pulses once per `period`, starting at t0; the last revolution may be cut short at t1. */
export interface GlowPart {
  readonly t0: number;
  readonly t1: number;
  readonly period: number;
}

/**
 * Split a flight (up to `end`) into stretches of revolutions and the arcs between them.
 *  - Where the craft completes at least one revolution about one body with a steady period, that stretch pulses
 *    once per revolution.
 *  - Everything between (transfers, escapes, flybys, burns) is one arc swept once, with its own duration as the
 *    period. An arc shorter than a quarter of the following period (an ascent, a burn) joins that stretch.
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
        else out.push({ t0: s.t[arc], t1: t0, period: t0 - s.t[arc] });
        arc = -1;
      }
      out.push({ t0, t1, period });
      i = j;
    } else {
      if (arc < 0) arc = i;
      i++;
    }
  }
  if (arc >= 0 && stop > s.t[arc]) out.push({ t0: s.t[arc], t1: stop, period: stop - s.t[arc] });
  return out;
}

/**
 * The glow of the spacecraft's trajectory: a pulse per revolution, all starting together, each at its own
 * stretch's pace. Phase counts laps along the whole flight; each stretch starts on a whole lap. A revolution
 * cut short (a burn, the end of the flight) fades out at the cut. `head`: the numbers of the first vertices, when they are there already.
 */
export function trajectoryGlow(times: ArrayLike<number>, parts: readonly GlowPart[], head?: Float32Array): LineGlow | null {
  if (!parts.length || times.length < 2) return null;
  const n = times.length;
  const data = new Float32Array(3 * n);
  const sweeps = parts.map((p) => sweepSeconds(p.period));
  const last = parts[parts.length - 1];
  let k = 0, base = 0;
  if (head) data.set(head);
  for (let i = head ? head.length / 3 : 0; i < n; i++) {
    const t = times[i];
    const k0 = k;
    while (k < parts.length - 1 && t >= parts[k].t1) {
      base += Math.ceil((parts[k].t1 - parts[k].t0) / parts[k].period - 1e-6);
      k++;
    }
    const p = parts[k];
    const len = (p.t1 - p.t0) / p.period;
    const a = Math.min(len, Math.max(0, (t - p.t0) / p.period));
    data[3 * i] = base + a;
    data[3 * i + 1] = sweeps[k];
    // At a whole number of laps the formula itself fades out; only a cut lap needs the weight.
    const whole = Math.abs(len - Math.round(len)) < 1e-6;
    data[3 * i + 2] = t > last.t1 ? 0 : whole ? 1 : smooth((len - a) / GLOW_EDGE);
    // The segment across a boundary would squeeze the rest of a cut lap into itself: keep it dark.
    if (k !== k0) data[3 * i + 2] = data[3 * i - 1] = 0;
  }
  return { data, sweep: Math.max(...sweeps), wrap: true, from: 'zero', t0: parts[0].t0, lap: 1 };
}

/** elapsed s into the cycle, start phase (laps), wrap (1 / 0). */
export interface GlowUniform { value: { x: number; y: number; z: number } }
export const glowUniform = (): GlowUniform => ({ value: { x: 1e9, y: 0, z: 0 } });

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

  /** Advance to wall time `now` (s) with the time cursor at `t`; the shortest sweep now showing, or 0 if none is. */
  update(now: number, t: number): number {
    let fastest = 0;
    this.lines.forEach((l, i) => {
      const g = l?.glow;
      if (!l || !g) return;
      const cycle = cycleSeconds(g.sweep);
      if (!(now >= l.start && now < l.start + cycle)) {
        // The next cycle follows on the last one, or starts now after a break (hidden tab, newly drawn line).
        l.start = now >= l.start && now < l.start + 2 * cycle ? l.start + cycle : now;
        l.cursor = t;
        l.first = g.t0;
      }
      const elapsed = now - l.start;
      const v = this.uniforms[i].value;
      v.x = elapsed;
      v.y = g.from === 'zero' ? 0 : ((g.from === 'cursor' ? l.cursor : l.first) - g.t0) / g.lap;
      v.z = g.wrap ? 1 : 0;
      if (elapsed < litSeconds(g.sweep) && (!fastest || g.sweep < fastest)) fastest = g.sweep;
    });
    return fastest;
  }
}

const f = (x: number) => x.toFixed(6);
const VERTEX_DECL = 'attribute vec3 glow;\nvarying vec3 vGlow;\n';
const FRAGMENT_DECL = 'uniform vec3 uGlow;\nvarying vec3 vGlow;\n';
// glowAt, per pixel: phase is continuous along the line, so a lap's wrap never falls between two vertices.
const FRAGMENT = `
{
  float u = vGlow.x - uGlow.y;
  if (uGlow.z > 0.5) u = fract(u);
  float d = uGlow.x / max(vGlow.y, 1e-3) - ${f(GLOW_HEAD)} - u;
  float tail = max(0.0, 1.0 - d / ${f(GLOW_TAIL)});
  float g = d < 0.0 ? smoothstep(0.0, 1.0, 1.0 + d / ${f(GLOW_HEAD)}) : tail * tail;
  g *= smoothstep(0.0, ${f(GLOW_EDGE)}, u) * smoothstep(0.0, ${f(GLOW_EDGE)}, 1.0 - u) * vGlow.z;
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(1.0), ${f(GLOW_WHITEN)} * g);
  diffuseColor.a = min(1.0, diffuseColor.a * (1.0 + ${f(GLOW_OPACITY_GAIN)} * g));
}
`;

/** Add the glow to a line material's shader, or give it back three.js's own shader. */
export function patchGlow(m: LineBasicMaterial, u: GlowUniform | null): void {
  m.customProgramCacheKey = () => (u ? 'orbit-glow' : '');
  m.onBeforeCompile = u
    ? (s) => {
        s.uniforms.uGlow = u;
        s.vertexShader = VERTEX_DECL + s.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n  vGlow = glow;');
        s.fragmentShader = FRAGMENT_DECL + s.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>${FRAGMENT}`);
      }
    : () => {};
  m.needsUpdate = true;
}
