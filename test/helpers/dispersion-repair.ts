/**
 * Burn execution errors (issue #165): make a reference plan that succeeds when
 * flown exactly also succeed when flown with its burns' actual (deterministic)
 * errors, the way a player would: by adding small trim burns of the spacecraft
 * after each long coast's first burn and correcting them against the flight
 * actually flown.
 *
 * For each coast of the exact ("nominal") flight that follows a burn and is
 * long enough, two inertial trims of the spacecraft are added, in time order:
 *  - trim A, early in the coast (after any stage separation), aimed so the
 *    craft is where the nominal flight is at the coast's target time T (the
 *    first close approach to another body in the coast, else the next burn's
 *    start, else a point later in the flight);
 *  - trim B, later in the coast (at about 70 % of the way to T), aimed at
 *    the same point: it removes trim A's own execution error (and, with A
 *    matching position at B's time, the velocity error too).
 * Each trim's delta-v is found by Newton steps: the Jacobian from exact
 * flights (smooth), the residual from the actual flight (whose trim error
 * re-rolls with every change: the iteration stops at that noise floor and
 * keeps its best point). Trims shift the indices of later burns, which
 * re-rolls their errors: later coasts are repaired afterwards, in order.
 *
 * Advisory tooling (ordinary Math): what counts is the final plan's actual
 * flight, which the caller scores like any player's plan.
 */
import { coreEngine } from './real-world';
import type { CompleteMission } from '../../src/mission/objectives';
import type { MissionPlan, PlanBurn } from '../../src/mission/plan';
import { validatePlan } from '../../src/mission/plan';
import { coreReplay, fly, scIndex, stackAt, stagesOf } from './campaign-solver';

const engine = coreEngine!;
const HOUR = 3600;
const DAY = 86400;

export function exact<T>(f: () => T): T {
  engine.setExact(true);
  try {
    return f();
  } finally {
    engine.setExact(false);
  }
}

/** exact() for work that may be asynchronous. */
export async function exactly<T>(f: () => T | Promise<T>): Promise<T> {
  engine.setExact(true);
  try {
    return await f();
  } finally {
    engine.setExact(false);
  }
}

/** The opposite, inside exactly(): burns fly with their errors. */
export function asFlown<T>(f: () => T): T {
  engine.setExact(false);
  try {
    return f();
  } finally {
    engine.setExact(true);
  }
}

/** Position (barycentric) at absolute time t: the plan flown up to t, actual errors unless inside exact(). */
export function posAt(p: MissionPlan, t: number): number[] | null {
  const q: MissionPlan = { ...p, duration: t - p.epoch, burns: p.burns.filter((b) => b.start < t - p.epoch), separations: (p.separations ?? []).filter((x) => x.time < t - p.epoch) };
  const r = coreReplay(q).r;
  if (r.outcome !== 'completed') return null;
  return r.finalState.slice(0, 3);
}

const sub = (a: number[], b: number[]) => a.map((v, i) => v - b[i]);
const norm = (a: number[]) => Math.hypot(...a);

function solve3(J: number[][], e: number[]): number[] | null {
  // Cramer's rule on the 3x3 J x = e.
  const det = (m: number[][]) => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
  const d = det(J);
  if (!(Math.abs(d) > 0)) return null;
  return [0, 1, 2].map((c) => det(J.map((row, i) => row.map((v, j) => (j === c ? e[i] : v)))) / d);
}

/** The plan with a spacecraft trim of delta-v vector x (m/s, inertial) starting at absolute t. */
export function withTrim(m: CompleteMission, p: MissionPlan, t: number, x: number[], eng = 0): MissionPlan {
  const sc = scIndex(m);
  const st = stagesOf(m)[sc];
  const e = st.engines[eng];
  const mass = stackAt(m, p, t).mass;
  const dv = norm(x);
  const duration = Math.max(1e-3, (dv * mass) / e.thrust);
  const b: PlanBurn = { start: t - p.epoch, duration, stage: sc, engine: eng, direction: dv > 0 ? [x[0], x[1], x[2]] : [1, 0, 0], frame: { kind: 'inertial' } };
  return { ...p, burns: [...p.burns, b].sort((a, c) => a.start - c.start) };
}

/** Correct one trim at t (on the spacecraft's engine `eng`) so the actual flight is at `target` at time T. Returns the plan with it, or null. */
export function solveTrim(m: CompleteMission, p: MissionPlan, t: number, T: number, target: number[], log: string[], eng = 0): MissionPlan | null {
  const h = 0.05;
  const base = exact(() => withTrim(m, p, t, [h, 0, 0], eng));
  const r0 = exact(() => posAt(base, T));
  if (!r0) return null;
  const J: number[][] = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (let i = 0; i < 3; i++) {
    const x = [h, 0, 0];
    x[i] += h;
    const ri = exact(() => posAt(withTrim(m, p, t, x, eng), T));
    if (!ri) return null;
    for (let k = 0; k < 3; k++) J[k][i] = (ri[k] - r0[k]) / h;
  }
  const before = posAt(p, T);
  if (!before) return null;
  const miss0 = norm(sub(before, target));
  const evalAt = (x: number[]) => {
    const q = withTrim(m, p, t, x, eng);
    if (validatePlan(q).length) return null;
    const r = posAt(q, T);
    return r ? { q, x, e: sub(r, target), err: norm(sub(r, target)) } : null;
  };
  const cap = (x: number[]) => {
    const n = norm(x);
    return n > MAX_TRIM ? x.map((v) => (v * MAX_TRIM) / n) : x;
  };
  let x = solve3(J, sub(target, before));
  if (!x) return null;
  let cur = evalAt(cap(x));
  // Damped Newton: halve the step while it does not improve on the trim before.
  for (let k = 0; k < 6 && (!cur || cur.err > miss0); k++) {
    x = x.map((v) => v / 2);
    cur = evalAt(cap(x));
  }
  if (!cur || cur.err >= miss0) return null;
  let best = cur;
  for (let it = 0; it < 8 && best.err > 1; it++) {
    const dx = solve3(J, best.e);
    if (!dx) break;
    let step = 1;
    let next = null;
    for (let k = 0; k < 5; k++, step /= 2) {
      next = evalAt(cap(sub(best.x, dx.map((v) => v * step))));
      if (next && next.err < best.err) break;
      next = null;
    }
    if (!next) break;
    best = next;
  }
  log.push(`trim at +${((t - p.epoch) / DAY).toFixed(2)} d to +${((T - p.epoch) / DAY).toFixed(2)} d: miss ${(miss0 / 1e3).toFixed(0)} km -> ${(best.err / 1e3).toFixed(1)} km, trim ${norm(best.x).toFixed(2)} m/s`);
  return best.q;
}

/** Largest trim the repair tries, m/s. */
const MAX_TRIM = 300;

export interface RepairOptions {
  /** Shortest coast that gets trims, s. */
  minCoast?: number;
}

/** The plan with trims added so its actual flight follows its exact one; throws when a trim cannot be solved. */
export function repair(m: CompleteMission, plan: MissionPlan, log: string[] = [], o: RepairOptions = {}): MissionPlan {
  const minCoast = o.minCoast ?? 6 * HOUR;
  const nominal = exact(() => coreReplay(plan, m, 1).r);
  const end = plan.epoch + plan.duration;
  const seps = (plan.separations ?? []).map((x) => plan.epoch + x.time);
  const starts = plan.burns.map((b) => plan.epoch + b.start);
  const ends = plan.burns.map((b) => plan.epoch + b.start + b.duration);
  const central = new Set(['earth', 'sun']);
  const targets = [...new Set(JSON.stringify(m.objectives).match(/"body":"[a-z0-9-]+"/g)?.map((x) => x.slice(8, -1)) ?? [])].filter((x) => !central.has(x));
  // Each coast, from a burn's end to the next burn's start (or the end of the flight): trims (time, aim time).
  const trims: { t: number; T: number }[][] = [];
  for (let i = 0; i < plan.burns.length; i++) {
    const c0 = ends[i];
    const c1 = i + 1 < plan.burns.length ? starts[i + 1] : Math.min(end, nominal.finalT);
    if (c1 - c0 < minCoast) continue;
    const sepIn = seps.filter((s) => s > c0 && s < c1);
    const free = Math.max(c0, ...sepIn.map((s) => s + 60));
    if (stackAt(m, plan, free).stage !== scIndex(m)) continue;
    // The encounter: the closest approach to a body the objectives name, the earliest such body's.
    let enc: { t: number } | null = null;
    for (const body of targets) {
      let best: { t: number; distance: number } | null = null;
      for (const e of nominal.events) if (e.body === body && e.kind === 'periapsis' && e.t > free + HOUR && e.t < c1 && (!best || e.distance < best.distance)) best = e;
      if (best && (!enc || best.t < enc.t)) enc = best;
    }
    const last = i + 1 >= plan.burns.length;
    const T = enc ? enc.t : last ? free + Math.min(c1 - free, 2 * DAY) : c1 - 60;
    const span = T - free;
    if (span < 2 * HOUR) continue;
    const tA = free + Math.min(0.05 * span, 0.5 * DAY, Math.max(600, 0.02 * span));
    if (!last) {
      // Aim at a point before the target first (an encounter's close pass maps strongly nonlinearly), then at it.
      const tS = free + 0.9 * span;
      trims.push([{ t: tA, T: free + 0.7 * span }, { t: free + 0.7 * span, T: tS }, { t: tS, T }]);
    } else if (enc) {
      // Aim away from the encounter first (the map to the close pass is strongly nonlinear), then at it.
      const tS = free + 0.9 * span;
      trims.push([{ t: tA, T: free + 0.7 * span }, { t: free + 0.7 * span, T: tS }, { t: tS, T }]);
    } else if (last) {
      // The final coast (an orbit to hold): trim early, so the revolutions after the trims are undisturbed.
      trims.push([{ t: free + 600, T: free + 0.1 * span }, { t: free + 0.1 * span, T: free + 0.2 * span }]);
    } else trims.push([{ t: tA, T: free + 0.6 * span }, { t: free + 0.6 * span, T }]);
  }
  let p = plan;
  for (const coast of trims) {
    for (const x of coast) {
      const target = exact(() => posAt(plan, x.T));
      if (!target) throw new Error(`repair: no nominal state at ${x.T}`);
      const q = solveTrim(m, p, x.t, x.T, target, log);
      if (q) p = q;
      else log.push(`trim at +${((x.t - p.epoch) / DAY).toFixed(2)} d: not solved, left out`);
    }
  }
  return p;
}

/** Goals met (the limits aside: they are re-derived from the references). */
export function goalsMet(m: CompleteMission, p: MissionPlan): boolean {
  const x = fly(m, p);
  return x.ev.objectives.filter((o) => o.objective.kind !== 'max-delta-v' && o.objective.kind !== 'max-time').every((o) => o.ok) && (x.ev.ruleViolations ?? []).length === 0;
}

/**
 * repair(), and when the result does not meet the goals, what a player would try next, in order: re-roll
 * every error with an equal-cost nudge (each burn's duration times 1 + r e-12, r = 1..4), then lengthen the
 * last burn a little (0.05 %, 0.2 %: a reference flown with no margin, as minimum-delta-v references are).
 * Returns the first plan that meets the goals, or the last one tried; `tries` counts the variants flown.
 */
export function repairUntilOk(m: CompleteMission, plan: MissionPlan, log: string[] = []): { plan: MissionPlan; tries: number } {
  const n = plan.burns.length;
  const variants: ((p: MissionPlan) => MissionPlan)[] = [(p) => p];
  for (let r = 1; r <= 4; r++) variants.push((p) => ({ ...p, burns: p.burns.map((b) => ({ ...b, duration: b.duration * (1 + r * 1e-12) })) }));
  for (const f of [5e-4, 2e-3]) variants.push((p) => ({ ...p, burns: p.burns.map((b, i) => (i === n - 1 ? { ...b, duration: b.duration * (1 + f) } : b)) }));
  let last: MissionPlan = plan;
  let tries = 0;
  for (const v of variants) {
    tries++;
    const l: string[] = [];
    try {
      last = repair(m, v(plan), l);
      if (goalsMet(m, last)) {
        log.push(...l, `goals met on try ${tries}`);
        return { plan: last, tries };
      }
      log.push(...l, `try ${tries}: goals not met`);
    } catch (e) {
      log.push(...l, `try ${tries}: ${(e as Error).message}`);
    }
  }
  return { plan: last, tries };
}
