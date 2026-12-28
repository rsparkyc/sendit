/**
 * A test pilot (issue #207): flies a campaign mission step by step, knowing only what a player can know. It starts from a
 * design plan made with no thought of errors (the references of physics model 2: the burns the design needs), advances the
 * clock, fires each burn with a seed drawn then, looks at the best estimate (tracking.ts) and at the correction tool's
 * numbers (planner-core.ts `correction`), and decides when to correct. Burns that shape an orbit it re-tunes on the
 * estimate just before they fire, as a player does with the gizmo and the readouts (a simplex search stands in for the
 * dragging). Seeds come from a fixed generator, so a flight can be flown again; the pilot never reads a seed, nor the
 * true flight: only `score` does, at the end.
 */
import { flyEstimate, Tracker } from '../../src/app/estimate';
import type { CoreEngine } from '../../src/app/core-engine';
import { burnsIgnited, earliestIgnition, ignite, startMet } from '../../src/app/flight';
import { addNode, nodesOf, removeNode, updateNode, type Vec3 } from '../../src/app/nodes';
import { plannerCore } from '../../src/app/planner-core';
import type { FromPlanner } from '../../src/app/protocol';
import { aimPoint, passState } from '../../src/app/pass';
import { sideOf } from '../../src/app/transfer';
import { planningLevels, type Tracked } from '../../src/app/tracking';
import type { Band, CompleteMission, Evaluation } from '../../src/mission/objectives';
import type { MissionPlan } from '../../src/mission/plan';
import { PHYSICS_MODEL, WORLD_FINGERPRINT } from '../../src/mission/world';
import { J2000_BODIES } from '../../src/physics/solar-system';
import { defaultSite, solutionPlan, SOLUTIONS_MODEL2 } from './campaign-solutions';

const HOUR = 3600;
const DAY = 86400;
type Correction = Extract<FromPlanner, { type: 'correction' }>;
const body = (id: string) => J2000_BODIES.findIndex((b) => b.id === id);

/** A pass to aim for: what the design does there, and the altitudes that count. */
export interface Aim { body: string; altitude: number; theta: number | null; min: number; max: number; tArr: number }

export interface Flown {
  /** The flight as it would be submitted. */
  plan: MissionPlan;
  ev: Evaluation;
  goals: boolean;
  success: boolean;
  /** Corrections flown, their delta-v, and what the burns of the design came to against the design. */
  corrections: { t: number; dv: number; what: string }[];
  log: string[];
}

/** Seeds from a fixed generator (xorshift): the same flight every time. */
export function seedStream(n: number): () => string {
  let x = BigInt(n + 1) * 0x9e3779b97f4a7c15n & 0xffffffffffffffffn;
  return () => {
    x ^= (x << 13n) & 0xffffffffffffffffn;
    x ^= x >> 7n;
    x ^= (x << 17n) & 0xffffffffffffffffn;
    return x.toString(16).padStart(16, '0');
  };
}

/** A mission newer than model 2 has only its reference, whose small burns made up for errors the pilot will not have. */
const withoutTrims = (p: MissionPlan): MissionPlan => ({ ...p, burns: p.burns.filter((b) => b.duration > 60 || (b.stage ?? 0) < (p.lowerStages?.length ?? 0)) });

/** A plan by way of a higher apogee, which its last burn brings down at perigee (#252). */
const lowersApogee = (p: MissionPlan): boolean => { const b = p.burns[p.burns.length - 1]; return p.burns.length > 2 && b.frame.kind === 'orbital' && b.direction[0] < -0.5 * Math.hypot(...b.direction); };

/**
 * The design plan of a mission from its default site: no corrections, burns as commanded. `current`: from the reference of
 * today's physics, and not from model 2's.
 */
export function designPlan(m: CompleteMission, site = defaultSite(m), current = false): MissionPlan {
  const now = withoutTrims({ ...solutionPlan(m, site, WORLD_FINGERPRINT), model: PHYSICS_MODEL });
  const p = SOLUTIONS_MODEL2[m.id] && !current && !lowersApogee(now) ? { ...solutionPlan(m, site, WORLD_FINGERPRINT, SOLUTIONS_MODEL2), model: PHYSICS_MODEL } : now;
  // (The time of an escape is the flight's length.)
  if (m.objectives[0].kind === 'escape') return p;
  return { ...p, duration: m.maxDuration > 0 ? Math.min(m.maxDuration, p.duration * 1.1 + 2 * DAY) : p.duration };
}

export class Pilot {
  now: number | null = null;
  private readonly tracker: Tracker;
  private readonly planner: ReturnType<typeof plannerCore>;
  private out: FromPlanner[] = [];
  readonly log: string[] = [];
  readonly corrections: Flown['corrections'] = [];
  idle = 0;

  constructor(private readonly engine: CoreEngine, readonly m: CompleteMission, public plan: MissionPlan, private readonly seed: () => string) {
    this.tracker = new Tracker(engine);
    this.planner = plannerCore(engine, (x) => this.out.push(x));
  }

  get met(): number { return this.now ?? startMet(this.plan); }
  say(x: string): void { this.log.push(`+${(this.met / DAY).toFixed(2)} d ${x}`); }

  /** The estimate on screen. */
  look(plan = this.plan): { flight: ReturnType<CoreEngine['replayFull']>; tracking: Tracked | null } {
    const known = this.tracker.at(this.plan, this.m.id, this.m, this.now);
    if (plan === this.plan) return flyEstimate(this.engine, plan, this.m.id, this.m, this.now, known, 2);
    this.engine.setTracking(known && known.levels);
    return { flight: this.engine.replayFull(plan, this.m.id, this.m, 2), tracking: known };
  }

  /** On to mission time t; burns on the way fire. */
  advance(t: number): void {
    for (;;) {
      const k = burnsIgnited(this.plan);
      const b = this.plan.burns[k];
      if (b && b.start <= t) {
        this.plan = ignite(this.plan, this.seed);
        this.now = Math.max(b.start, this.met);
      } else break;
    }
    this.now = Math.max(this.met, Math.min(t, this.plan.duration));
  }

  async tool(aim: Aim, at: number | null = null, replace: number | null = null, nextStop: number | null = null): Promise<Correction> {
    const { tracking } = this.look();
    this.planner.setTracking(planningLevels(this.plan, { plan: this.plan, tracking }));
    this.out = [];
    await this.planner.correction({ type: 'correction', id: 1, plan: this.plan, missionId: this.m.id, now: this.met, target: { body: aim.body, altitude: aim.altitude, theta: aim.theta, tArr: aim.tArr }, at, replace, nextStop });
    const r = this.out.at(-1)!;
    if (r.type !== 'correction') throw new Error(`planner: ${JSON.stringify(r)}`);
    return r;
  }

  /** Between burns: corrections toward `aim` until the pass is as good as certain to count. `replace`: the design's own burn for it. */
  async steer(aim: Aim, nextStop: number | null, replace: number | null = null): Promise<void> {
    if (this.idle) this.advance(this.met + this.idle);
    this.idle = 0;
    for (let k = 0; k < 40; k++) {
      const next = replace !== null ? this.plan.burns[replace] : undefined;
      const r = await this.tool(aim, null, replace, nextStop);
      if (!r.ok || !r.before) { this.say(`tool: ${r.message} [${r.log.join('; ')}]`); return; }
      aim.tArr = r.before.t;
      const b = r.before;
      const total = Math.min(...r.options.map((o) => o.dv + (o.later ?? 0)));
      if (b.altitude - b.within > aim.min && b.altitude + b.within < aim.max && !((b.later ?? 0) > total + 1)) {
        this.say(`${aim.body} pass at ${(b.altitude / 1e3).toFixed(0)} ±${(b.within / 1e3).toFixed(0)} km: good enough`);
        if (next) this.plan = removeNode(this.plan, replace!);
        return;
      }
      // Wait as long as that costs less than it saves: what is left to fix later, over the time left to fix it in.
      // What is left is fixed at some later time of the table, at that time's price per kilometer of miss.
      const t0 = r.before.t - this.plan.epoch;
      const price = (o: (typeof r.options)[number]) => (b.off > 1 ? o.dv / b.off : 0.5 / Math.max(600, t0 - o.at));
      const cost = r.options.map((o, i) => o.dv + Math.min((o.later ?? 0) + (o.later === null ? 1.5 * o.within * price(o) : 0), ...r.options.slice(i + 1).map((q) => 0.5 * o.within * price(q) + (q.later ?? 0))));
      let i = cost.indexOf(Math.min(...cost));
      if (i < 0) { this.say(`tool: no option (${r.log.join('; ')})`); return; }
      // Too small for the engine yet: wait until it is worth a burn.
      if (i === 0 && !r.plan) { i = r.options.findIndex((o, j) => j > 0 && o.dv > 3 * r.precision); if (i < 0) i = r.options.length - 1 || -1; }
      // The tool says it would hardly help yet: wait for tracking.
      if (i === 0 && r.verdict === 'wait' && r.options.length > 1) i = 1 + cost.slice(1).indexOf(Math.min(...cost.slice(1)));
      if (i < 0) { this.say('nothing left to do'); return; }
      if (i > 0) {
        // (Waiting past the design's own burn for this pass: it goes, and the correction takes its place.)
        if (next) { this.plan = removeNode(this.plan, replace!); replace = null; }
        this.advance(Math.max(r.options[i].at - 1200, this.met + 0.03 * (t0 - this.met)));
        continue;
      }
      this.plan = r.plan!;
      this.say(`correct toward ${aim.body}: ${r.dv.toFixed(2)} m/s; pass ${(b.altitude / 1e3).toFixed(0)} ±${(b.within / 1e3).toFixed(0)} km → ±${(r.after!.within / 1e3).toFixed(0)} km${b.later !== null ? `, later ${b.later.toFixed(1)} → ${r.after!.later!.toFixed(1)} m/s` : ''}`);
      this.corrections.push({ t: this.plan.burns[r.index].start, dv: r.dv, what: next ? `re-aimed burn toward ${aim.body}` : aim.body });
      const c = this.plan.burns[r.index];
      if (nextStop === null) aim.theta = null; // nothing after it depends on the side: keep the cheaper one
      this.advance(c.start + c.duration + 1);
      replace = null;
    }
    this.say('gave up steering');
  }

  /** Change burn k on the estimate: simplex over (time, prograde, normal, radial) steps `step`, minimizing `cost`. */
  tune(k: number, step: [number, number, number, number], cost: (x: { flight: ReturnType<CoreEngine['replayFull']>; plan: MissionPlan }) => number, horizon: number): void {
    const n0 = nodesOf(this.plan)[k].node;
    const vars = step.flatMap((s, i) => (s ? [i] : []));
    const known = this.tracker.at(this.plan, this.m.id, this.m, this.now);
    const min = earliestIgnition(this) + 5;
    const make = (x: number[]) => {
      let t = n0.t;
      const dv = [...n0.dv] as Vec3;
      vars.forEach((v, j) => { if (v === 0) t += x[j] * step[0]; else dv[v - 1] += x[j] * step[v]; });
      return updateNode(this.plan, k, { t, dv }).plan;
    };
    this.engine.setTracking(known && known.levels);
    const f = (x: number[]) => {
      const p = make(x);
      if (p.burns[k].start < min) return 1e9;
      const b = p.burns[k];
      const cut = { ...p, burns: p.burns.slice(0, k + 1), duration: Math.min(p.duration, b.start + b.duration + horizon) };
      return cost({ flight: this.engine.replayFull(cut, this.m.id, this.m, 1), plan: cut });
    };
    let best = { x: vars.map(() => 0), f: f(vars.map(() => 0)) };
    for (let r = 0; r < 3; r++) {
      const z = simplex(f, best.x, 1 / (r + 1), 120);
      const gain = best.f - z.f;
      if (z.f < best.f) best = z;
      if (gain < 1e-3) break;
    }
    this.plan = make(best.x);
  }

  /** Osculating orbit about `id` at the end of a flight (from the engine's latest). */
  orbitAtEnd(id: string, t: number): { rp: number; ra: number; inc: number; vinf: number; period: number } {
    const x = this.engine.relative(body(id), t - 6 * HOUR, t + 1, 4000);
    const o = x.length - 7;
    const r = [x[o + 1], x[o + 2], x[o + 3]], v = [x[o + 4], x[o + 5], x[o + 6]];
    const mu = J2000_BODIES[body(id)].gm;
    const rn = Math.hypot(...r), v2 = v[0] ** 2 + v[1] ** 2 + v[2] ** 2, e = v2 / 2 - mu / rn;
    const h = [r[1] * v[2] - r[2] * v[1], r[2] * v[0] - r[0] * v[2], r[0] * v[1] - r[1] * v[0]];
    const hn = Math.hypot(...h);
    const ecc = Math.sqrt(Math.max(0, 1 + (2 * e * hn * hn) / (mu * mu)));
    const rp = (hn * hn) / mu / (1 + ecc);
    return { rp, ra: ecc < 1 ? (hn * hn) / mu / (1 - ecc) : Infinity, inc: (Math.acos(h[2] / hn) * 180) / Math.PI, vinf: e > 0 ? Math.sqrt(2 * e) : 0, period: e < 0 ? (2 * Math.PI * mu) / (-2 * e) ** 1.5 : Infinity };
  }

  /** The finished flight, judged on its true path as the verifier does. */
  score(): Flown {
    this.advance(this.plan.duration);
    const { now: _n, ...p } = this.plan;
    void _n;
    const plan = { ...p, now: p.duration };
    this.engine.setTracking(null);
    const ev = this.engine.replayFull(plan, this.m.id, this.m, 1).evaluation!;
    const goals = ev.objectives.filter((o) => o.objective.kind !== 'max-delta-v' && o.objective.kind !== 'max-time').every((o) => o.ok);
    return { plan, ev, goals, success: ev.success, corrections: this.corrections, log: this.log };
  }
}

/** Nelder–Mead from x0, steps of `size`. */
function simplex(f: (x: number[]) => number, x0: number[], size: number, evals: number): { x: number[]; f: number } {
  const n = x0.length;
  const s = [x0, ...x0.map((_, i) => x0.map((v, j) => v + (i === j ? size : 0)))].map((x) => ({ x, f: f(x) }));
  for (let k = n + 1; k < evals; ) {
    s.sort((a, b) => a.f - b.f);
    if (s[n].f - s[0].f < 1e-5) break;
    const c = x0.map((_, j) => s.slice(0, n).reduce((q, p) => q + p.x[j], 0) / n);
    const at = (a: number) => { const x = c.map((v, j) => v + a * (s[n].x[j] - v)); k++; return { x, f: f(x) }; };
    const r = at(-1);
    if (r.f < s[0].f) { const e = at(-2); s[n] = e.f < r.f ? e : r; }
    else if (r.f < s[n - 1].f) s[n] = r;
    else {
      const q = at(r.f < s[n].f ? -0.5 : 0.5);
      if (q.f < Math.min(r.f, s[n].f)) s[n] = q;
      else for (let i = 1; i <= n; i++) { const x = s[i].x.map((v, j) => s[0].x[j] + 0.5 * (v - s[0].x[j])); k++; s[i] = { x, f: f(x) }; }
    }
  }
  s.sort((a, b) => a.f - b.f);
  return s[0];
}

type Orbit = { body: string; periapsis: Band; apoapsis: Band; inclination?: Band };
const off = (x: number, b: Band) => Math.max(0, Math.abs(x - (b[0] + b[1]) / 2) / ((b[1] - b[0]) / 2) - 0.4);

/** Fly `m` from its design with seeds from stream `n`. `idle`: a slow player, who looks at the first correction only this long (s) after the burn. */
export async function flyMission(engine: CoreEngine, m: CompleteMission, n: number, design = designPlan(m), idle = 0): Promise<Flown> {
  engine.setExact(false);
  engine.setTracking(null);
  let exact = engine.replayFull(design, m.id, m, 1).result;
  // Finer gravity (physics model 6) moves an old design's passes by thousands of km. A player plans in today's physics and
  // would not aim there: if a pass is outside what the mission counts, start from today's design.
  if (design.start.kind === 'launch' && missesAPass(m, exact)) {
    design = designPlan(m, design.start.site, true);
    exact = engine.replayFull(design, m.id, m, 1).result;
  }
  /** The side the design passes a body on at t: what the planner asked for, and the game remembers. */
  const side = (id: string, t: number): number | null => {
    const mu = J2000_BODIES[body(id)].gm;
    const s = passState(engine.relative(body(id), t - 5 * DAY, t + DAY, 4000), t);
    const a = s && aimPoint(s.r, s.v, mu);
    return a && Number.isFinite(a.bt) ? sideOf(a.bt, a.br) : null;
  };
  const sides = new Map(exact.events.filter((e) => e.kind === 'periapsis' && e.body !== 'sun' && e.distance < 2e9).map((e) => [e.t, side(e.body, e.t)]));
  const p = new Pilot(engine, m, design, seedStream(n));
  p.idle = idle;
  try {
    return await flyWith(p, m, design, exact, (t) => sides.get(t) ?? null);
  } catch (e) {
    throw new Error(`${e instanceof Error ? e.stack : e}\n${p.log.join('\n')}`);
  }
}

/** Whether a flight passes a planet of the mission's flybys at an altitude that does not count. */
function missesAPass(m: CompleteMission, flight: ReturnType<CoreEngine['replayFull']>['result']): boolean {
  const goal = m.objectives[0];
  let t = -Infinity;
  for (const s of goal.kind === 'sequence' ? goal.steps : [goal]) {
    if (s.kind !== 'flyby') continue;
    const e = closestPass(flight, s.body, t);
    if (!e || e.altitude < (s.minAltitude ?? 0) || e.altitude > (s.maxAltitude ?? Infinity)) return true;
    t = e.t;
  }
  return false;
}

const closestPass = (flight: ReturnType<CoreEngine['replayFull']>['result'], id: string, after: number) =>
  flight.events.filter((e) => e.body === id && e.kind === 'periapsis' && e.t > after).sort((a, b) => a.altitude - b.altitude)[0];

async function flyWith(p: Pilot, m: CompleteMission, design: MissionPlan, exact: ReturnType<CoreEngine['replayFull']>['result'], side: (t: number) => number | null): Promise<Flown> {
  const goal = m.objectives.filter((o) => o.kind !== 'max-delta-v' && o.kind !== 'max-time')[0];
  const steps = goal.kind === 'sequence' ? goal.steps : [goal];
  const passOf = (id: string, after: number) => closestPass(exact, id, after);
  const coasting = () => { const b = p.plan.burns[burnsIgnited(p.plan) - 1]; return b.start + b.duration + 1; };

  if (goal.kind === 'orbit' && goal.body !== 'earth') {
    // Brake at the Moon or Mars: the pass first, then the capture, tuned on the estimate.
    const pass = exact.events.filter((e) => e.body === goal.body && e.kind === 'periapsis').sort((a, b) => a.t - b.t)[0];
    const R = J2000_BODIES[body(goal.body)].referenceRadius;
    while (p.plan.burns.length > 2) p.plan = removeNode(p.plan, 1); // the design's own midcourse burns: the pilot makes its own
    const capture = nodesOf(p.plan)[1].node;
    p.advance(p.plan.burns[0].start + p.plan.burns[0].duration + 1);
    p.plan = removeNode(p.plan, 1);
    const mid = (goal.periapsis[0] + goal.periapsis[1]) / 2 - R, half = (goal.periapsis[1] - goal.periapsis[0]) / 2;
    const aim: Aim = { body: goal.body, theta: side(pass.t), altitude: Math.min(pass.altitude, mid), min: goal.periapsis[0] - R + 0.15 * half, max: goal.periapsis[1] - R - 0.15 * half, tArr: pass.t };
    await p.steer(aim, null);
    p.plan = addNode(p.plan, { ...capture, t: aim.tArr - p.plan.epoch }).plan;
    const k = p.plan.burns.length - 1;
    p.advance(p.plan.burns[k].start - (goal.body === 'moon' ? 0.5 : 3) * HOUR);
    tuneOrbit(p, k, goal, [600, 30, 0, 30]);
    p.advance(p.plan.burns[k].start);
    p.advance(coasting());
    trimOrbit(p, goal);
  } else if (goal.kind === 'orbit' && lowersApogee(design)) {
    // The plane turned and perigee raised at a high apogee, then apogee brought down at perigee: each of the two re-tuned on the estimate before it fires.
    const last = design.burns.length - 1, turn = last - 1, radius = (goal.periapsis[0] + goal.periapsis[1]) / 2;
    for (let k = 0; k < turn; k++) { p.advance(p.plan.burns[k].start); p.advance(coasting()); }
    p.advance(p.plan.burns[turn].start - HOUR);
    p.tune(turn, [600, 10, 10, 10], ({ flight, plan }) => {
      if (flight.result.outcome !== 'completed') return 1e6;
      const o = p.orbitAtEnd(goal.body, flight.result.finalT);
      return Math.abs(o.rp - radius) / 2e3 + 10 * (goal.inclination ? off(o.inc, goal.inclination) : 0) + Math.hypot(...nodesOf(plan)[turn].node.dv) / 20;
    }, 10);
    p.advance(p.plan.burns[turn].start);
    p.advance(coasting());
    p.advance(p.plan.burns[last].start - 2 * HOUR);
    const at = apsisAfter(p, 'periapsis', p.met).t;
    p.plan = { ...p.plan, burns: p.plan.burns.map((b, i) => (i === last ? { ...b, start: at - b.duration / 2 } : b)) };
    p.advance(p.plan.burns[last].start - 900);
    tuneOrbit(p, last, goal, [300, 10, 10, 10]);
    p.advance(p.plan.burns[last].start);
    p.advance(coasting());
    trimOrbit(p, goal);
  } else if (goal.kind === 'orbit') {
    for (let j = 0; j < design.burns.length; j++) {
      const k = burnsIgnited(p.plan);
      const left = design.burns.length - 1 - j;
      if (k > 0 && left > 0) raiseAtApogee(p, k);
      if (k > 0 && left === 0) {
        if (design.burns.length > 2) raiseAtApogee(p, k);
        p.advance(p.plan.burns[k].start - 900);
        tuneOrbit(p, k, goal, [300, 10, 10, 10]);
      }
      p.advance(p.plan.burns[k].start);
      p.advance(coasting());
      if (j > 0 && left > 0) mendApogee(p, (goal.apoapsis[0] + goal.apoapsis[1]) / 2);
    }
    trimOrbit(p, goal);
  } else if (goal.kind === 'escape') {
    for (let k = 0; k < design.burns.length; k++) {
      const last = k === design.burns.length - 1;
      if (k > 0 && goal.body !== 'sun') {
        const x = nodesOf(p.plan)[k].node;
        const lead = (exactPeri: number) => x.t - exactPeri;
        const was = exact.events.filter((e) => e.body === goal.body && e.kind === 'periapsis').map((e) => e.t - design.epoch).sort((a, b) => Math.abs(a - x.t) - Math.abs(b - x.t))[0];
        // Put it at perigee as it is known by then: halfway round, and again an hour before.
        for (const t of [p.met + 0.5 * (p.plan.burns[k].start - p.met), NaN]) {
          p.advance(Number.isFinite(t) ? t : p.plan.burns[k].start - HOUR);
          const bare = { ...p.plan, burns: p.plan.burns.slice(0, k) };
          const peri = p.look(bare).flight.result.events.filter((e) => e.body === goal.body && e.kind === 'periapsis' && e.t - p.plan.epoch > p.met).map((e) => e.t - p.plan.epoch)[0];
          if (Number.isFinite(peri)) p.plan = updateNode(p.plan, k, { t: Math.max(peri + lead(was), p.met + 400) }).plan;
        }
        if (last) p.tune(k, [0, 20, 0, 0], ({ flight }) => Math.abs(p.orbitAtEnd(goal.body, flight.result.finalT).vinf - goal.minSpeed - 6) / 10, 1.2 * DAY);
        p.say(`burn ${k + 1}: ${Math.hypot(...nodesOf(p.plan)[k].node.dv).toFixed(1)} m/s`);
      }
      p.advance(p.plan.burns[k].start);
      p.advance(coasting());
    }
    // An escape by way of a planet: what decides it is the pass, so steer for the design's.
    const by = goal.body === 'sun' ? exact.events.filter((e) => e.kind === 'periapsis' && e.body === 'jupiter').sort((a, b) => a.altitude - b.altitude)[0] : undefined;
    if (by) await p.steer({ body: by.body, theta: side(by.t), altitude: by.altitude, min: 0.75 * by.altitude, max: 1.25 * by.altitude, tArr: by.t }, null);
    // Short of the speed once tracking has a good picture: a little more, until the estimate says it is enough.
    const enough = () => { const o = p.look().flight.evaluation!.objectives[0]; return o.ok; };
    for (let q = 0; q < 2; q++) {
      p.advance(p.met + (goal.body === 'sun' ? DAY : 2 * HOUR));
      if (enough()) break;
      const before = p.plan;
      for (let dv = 2; dv < 300; dv *= 1.6) {
        p.plan = addNode(before, { t: p.met + 900, dv: [dv, 0, 0], frame: { kind: 'orbital', body: goal.body }, engine: 0 }).plan;
        if (!enough()) continue;
        p.plan = addNode(before, { t: p.met + 900, dv: [dv * 1.2, 0, 0], frame: { kind: 'orbital', body: goal.body }, engine: 0 }).plan;
        break;
      }
      const k = p.plan.burns.length - 1;
      const n = nodesOf(p.plan)[k].node;
      p.corrections.push({ t: p.met, dv: Math.hypot(...n.dv), what: 'finish the escape' });
      p.say(`short of the speed: ${Math.hypot(...n.dv).toFixed(1)} m/s more`);
      p.advance(coastingAfter(p, k));
    }
  } else {
    // Flybys in order (and a return to Earth after one).
    const aims: Aim[] = [];
    let t = -Infinity;
    for (const s of steps) {
      if (s.kind === 'flyby') {
        const e = passOf(s.body, t)!;
        const min = s.minAltitude ?? 0, max = s.maxAltitude ?? Infinity;
        // (A design without its trims may pass outside the band: aim for its middle.)
        aims.push({ body: s.body, theta: side(e.t), altitude: e.altitude < min || e.altitude > max ? (min + Math.min(max, 1e8)) / 2 : e.altitude, min, max, tArr: e.t });
        t = e.t;
      } else if (s.kind === 'reentry') aims.push({ body: s.body, theta: null, altitude: 40e3, min: -7000e3, max: 80e3, tArr: exact.finalT });
    }
    // Departure burns: those before the first pass.
    const start = aims[0].tArr - design.epoch;
    p.plan = { ...p.plan };
    const departures = design.burns.filter((b) => b.start < Math.min(start, 30 * DAY)).length;
    for (let k = 0; k < departures; k++) { p.advance(p.plan.burns[k].start); p.advance(coasting()); }
    for (let i = 0; i < aims.length; i++) {
      const k = burnsIgnited(p.plan);
      // The design's burn for this leg, if it has one before the pass.
      const own = p.plan.burns[k] && p.plan.epoch + p.plan.burns[k].start < aims[i].tArr ? k : null;
      if (own !== null && i === 0) { while (p.plan.burns[k] && p.plan.epoch + p.plan.burns[k].start < aims[i].tArr) p.plan = removeNode(p.plan, k); }
      await p.steer(aims[i], aims[i + 1]?.tArr ?? null, i > 0 ? own : null);
      if (i + 1 < aims.length) p.advance(aims[i].tArr - p.plan.epoch + (aims[i].body === 'moon' ? 6 * HOUR : Math.min(2 * DAY, 0.02 * (aims[i + 1].tArr - aims[i].tArr))));
    }
  }
  const fin = p.score();
  return fin;
}

function coastingAfter(p: Pilot, k: number): number {
  return p.plan.burns[k].start + p.plan.burns[k].duration + 1;
}

/** The first `kind` of the Earth orbit after mission time t, on the estimate, with no burns after those flown. */
function apsisAfter(p: Pilot, kind: 'apoapsis' | 'periapsis', t: number, plan: MissionPlan = p.plan): { t: number; distance: number } {
  const bare = { ...plan, burns: plan.burns.filter((b) => b.start <= t) };
  const e = p.look(bare).flight.result.events.find((x) => x.body === 'earth' && x.kind === kind && x.t - plan.epoch > t);
  if (!e) throw new Error(`no ${kind} after +${(t / DAY).toFixed(2)} d`);
  return { t: e.t - plan.epoch, distance: e.distance };
}

/** One of several burns at apogee: an hour before, centered on apogee as tracking has it by then. */
function raiseAtApogee(p: Pilot, k: number): void {
  const b = p.plan.burns[k];
  p.advance(Math.max(p.met, Math.min(b.start, apsisAfter(p, 'apoapsis', p.met).t - b.duration / 2) - HOUR));
  const at = apsisAfter(p, 'apoapsis', p.met).t;
  const start = Math.max(earliestIgnition(p) + 5, at - b.duration / 2);
  p.plan = { ...p.plan, burns: p.plan.burns.map((x, i) => (i === k ? { ...x, start } : x)) };
  p.say(`burn ${k + 1} centered on apogee: moved ${((start - b.start) / 60).toFixed(1)} min`);
}

/** After a burn at apogee: if apogee itself is off, a small burn at the next perigee puts it back, planned an hour before. */
function mendApogee(p: Pilot, radius: number): void {
  p.advance(apsisAfter(p, 'periapsis', p.met).t - HOUR);
  const tp = apsisAfter(p, 'periapsis', p.met).t;
  const miss = (plan: MissionPlan, t: number) => apsisAfter(p, 'apoapsis', t, plan).distance - radius;
  const m0 = miss(p.plan, p.met);
  if (Math.abs(m0) < 30e3) return;
  const later = p.plan.burns.slice(burnsIgnited(p.plan));
  const cut = { ...p.plan, burns: p.plan.burns.slice(0, burnsIgnited(p.plan)) };
  const at = (dv: number) => addNode(cut, { t: tp, dv: [dv, 0, 0], frame: { kind: 'orbital', body: 'earth' }, engine: 0 }).plan;
  // Secant on the apogee the estimate shows.
  let [x0, f0, x1] = [0, m0, -Math.sign(m0) * 2];
  for (let i = 0; i < 8; i++) {
    const f1 = miss(at(x1), tp + 900);
    if (Math.abs(f1) < 1e3) break;
    [x0, f0, x1] = [x1, f1, x1 - (f1 * (x1 - x0)) / (f1 - f0)];
  }
  p.plan = { ...at(x1), burns: [...at(x1).burns, ...later] };
  p.say(`apogee off by ${(m0 / 1e3).toFixed(0)} km: ${x1.toFixed(1)} m/s at perigee`);
  p.corrections.push({ t: tp, dv: Math.abs(x1), what: 'mend apogee at perigee' });
  const b = p.plan.burns[cut.burns.length];
  p.advance(b.start + b.duration + 1);
}

/** Re-tune burn k so the orbit after it is well inside the mission's, for little delta-v. */
function tuneOrbit(p: Pilot, k: number, goal: Orbit, step: [number, number, number, number]): void {
  const dv = () => Math.hypot(...nodesOf(p.plan)[k].node.dv);
  const was = dv();
  p.tune(k, step, ({ flight, plan }) => {
    if (flight.result.outcome !== 'completed') return 1e6;
    const o = p.orbitAtEnd(goal.body, flight.result.finalT);
    const n = nodesOf(plan)[k].node.dv;
    const ra = Number.isFinite(o.ra) ? o.ra : 1e12;
    return 10 * (off(o.rp, goal.periapsis) + off(ra, goal.apoapsis) + (goal.inclination ? off(o.inc, goal.inclination) : 0)) + Math.hypot(...n) / 20;
  }, 10);
  p.say(`burn ${k + 1} re-tuned: ${was.toFixed(1)} → ${dv().toFixed(1)} m/s`);
}

/** The orbit missed: wait for tracking, then a small burn at the next apsis that mends it (twice at most). */
function trimOrbit(p: Pilot, goal: Orbit): void {
  const held = () => p.look().flight.evaluation!.objectives[0].ok;
  for (let q = 0; q < 3; q++) {
    p.look();
    const end = p.met + p.plan.epoch;
    const bits = p.orbitAtEnd(goal.body, end);
    p.advance(p.met + Math.min(4 * HOUR, 0.3 * bits.period));
    if (held()) return;
    const o = p.orbitAtEnd(goal.body, p.met + p.plan.epoch);
    const period = Number.isFinite(o.period) ? o.period : DAY;
    const t = p.met + (Number.isFinite(o.period) ? Math.max(1200, 0.25 * period) : 600);
    const a = addNode(p.plan, { t, dv: [1, 0, 0], frame: { kind: 'orbital', body: goal.body }, engine: 0 });
    p.plan = a.plan;
    tuneOrbit(p, a.index, goal, [Number.isFinite(o.period) ? 0.15 * period : 0, 10, goal.inclination ? 10 : 0, 10]);
    p.corrections.push({ t, dv: Math.hypot(...nodesOf(p.plan)[a.index].node.dv), what: 'trim the orbit' });
    p.advance(coastingAfter(p, a.index));
  }
}
