/**
 * The planner's jobs for a capture with the help of moons (moon-types.ts): the search (planning/moon-capture.ts), and a tour
 * flown as burns in the plan (moon-flight.ts) up to the goal: the burn into orbit about the last moon, or the burns that
 * make the orbit about the planet. What it says it reached is what the scoring replay has, and flown on for a year: an orbit
 * high over a moon can be pulled into the ground by the planet within days.
 * No DOM. The central body and its moons come from the body data.
 */
import type { Ephemeris } from '../physics/types';
import { G0, addNode, dvMagnitude, nodesOf } from './nodes';
import { vehicleStages, type MissionPlan } from './mission-layer';
import type { Altitudes, MoonAsk, MoonFlyAnswer, MoonSearchAnswer, MoonStop, MoonTotals, MoonTour } from './moon-types';
import { flyMoons, type MoonFlight, type StateBefore } from './moon-flight';
import { BODIES, BODY_DATA } from './physics';
import { EFFORTS, conicOf, hillRadius, hyperbola, meanAt, moonSystem, realCoaster, searchMoonCapture, type MoonCapture, type MoonCaptureInput, type MoonGoal, type MoonSystem } from './planning-layer';
import type { FromPlanner, ToPlanner } from './protocol';
import { DAY } from './time';

/** How long the last orbit is flown on, days. */
export const LASTING = 365;
/** Orbits tried where the one asked for does not last: their highest point, as a share of the altitude asked for. */
const LOWER = [1, 0.7, 0.5, 0.35, 0.25, 0.15, 0.1];
/** An orbit whose lowest point comes this near the ground does not count as lasting, m. */
const CLEAR = 20e3;

type Result = { outcome: string; reason: string; finalState: ArrayLike<number>; finalT: number; events: readonly { kind: string; t: number; body?: string; altitude?: number }[] };
type CaptureJob = Extract<ToPlanner, { type: 'capture' }>;

export interface MoonHost {
  stateBefore: StateBefore;
  replay(plan: MissionPlan, missionId: string): Result;
  capture(job: Omit<CaptureJob, 'id'>): Promise<Extract<FromPlanner, { type: 'capture' }>>;
  post(m: FromPlanner): void;
  /** Lets messages in; rejects once canceled. */
  pause(): Promise<void>;
  now(): number;
}

const index = (id: string) => BODY_DATA.findIndex((b) => b.id === id);
const radius = (id: string) => BODY_DATA[index(id)].referenceRadius;
const name = (id: string) => BODIES.find((b) => b.id === id)?.name ?? id;

export function moonJobs(ephem: Ephemeris, host: MoonHost) {
  const about = (y: ArrayLike<number>, t: number, body: number) => {
    const b = new Float64Array(6);
    ephem.bodyState(body, t, b);
    const at = (k: number) => y[k] - b[k];
    return { r: [at(0), at(1), at(2)] as [number, number, number], v: [at(3), at(4), at(5)] as [number, number, number] };
  };
  const goalOf = (ask: MoonAsk): MoonGoal => {
    const { goal } = ask;
    if (goal.kind === 'capture') return goal;
    const R = radius(goal.kind === 'moon' ? goal.moon : ask.body);
    return goal.kind === 'moon' ? { kind: 'moon', moon: goal.moon, rp: R + goal.periapsis, ra: R + goal.apoapsis } : { kind: 'planet', rp: goal.periapsis === null ? null : R + goal.periapsis, ra: R + goal.apoapsis };
  };
  const inputOf = (ask: MoonAsk): MoonCaptureInput => ({
    body: ask.body, t: ask.t, vInf: ask.vInf, goal: goalOf(ask), longest: ask.longest * DAY, effort: ask.effort ?? 1,
    ...(ask.altitude === null ? {} : { rp: radius(ask.body) + ask.altitude }), ...(ask.price === undefined ? {} : { price: ask.price }),
  });
  const alt = (body: string, o: { rp: number; ra: number }): Altitudes => ({ periapsis: o.rp - radius(body), apoapsis: o.ra - radius(body) });
  const tourOf = (s: MoonSystem, ask: MoonAsk, c: MoonCapture): MoonTour => {
    const { legs } = c.tour;
    const stops: MoonStop[] = [{ kind: 'capture', body: s.id, t: c.t, altitude: c.rp - radius(s.id), vInf: Math.hypot(...ask.vInf), after: alt(s.id, c.start.back), burns: [{ kind: 'capture', index: null, t: c.t, dv: c.start.dv, planned: c.start.dv }] }];
    const speed = (moon: number, t: number, v: ArrayLike<number>) => {
      const [m, p] = [new Float64Array(6), new Float64Array(6)];
      ephem.bodyState(s.moons[moon].index, t, m);
      ephem.bodyState(s.central, t, p);
      return Math.hypot(...[3, 4, 5].map((k) => v[k - 3] - (m[k] - p[k])));
    };
    const at = [c.start.at, ...legs.map((l) => ({ moon: l.to, t: l.t1, v: l.v1 }))];
    const moonGoal = ask.goal.kind === 'moon' ? ask.goal : null;
    at.forEach((a, i) => {
      const m = s.moons[a.moon];
      const out = legs[i];
      const end = !out;
      const { last } = c.tour;
      const rp = out ? out.rp : last ? last.rp : NaN;
      const into = i ? legs[i - 1] : null;
      stops.push({
        kind: end && moonGoal ? 'goal' : 'pass', body: m.id, t: a.t, vInf: speed(a.moon, a.t, a.v),
        altitude: end && moonGoal ? moonGoal.periapsis : rp - radius(m.id),
        after: out ? alt(s.id, out.orbit) : last && Number.isFinite(last.rp) ? alt(s.id, last.orbit) : null,
        burns: [...(into?.burn ? [{ kind: 'correction' as const, index: null, t: into.tBurn, dv: Math.abs(into.burn), planned: Math.abs(into.burn) }] : []),
          ...(end && c.tour.goalDv ? [{ kind: 'goal' as const, index: null, t: a.t, dv: c.tour.goalDv, planned: c.tour.goalDv }] : [])],
      });
    });
    return { stops, dv: c.dv, days: c.time / DAY, capture: c };
  };

  async function search(m: Extract<ToPlanner, { type: 'moon-search' }>): Promise<void> {
    const t0 = host.now();
    const bi = index(m.ask.body);
    let { ask } = m;
    const done = (a: Partial<MoonSearchAnswer> & { message: string }) => host.post({ type: 'moon-search', id: m.id, ms: host.now() - t0, ok: false, ask, tours: [], alone: null, ...a });
    if (m.plan) {
      // As the flight comes in: read a few days out, inside which the planet's pull is nearly all.
      const { y, t } = host.stateBefore(m.plan, m.plan.burns.length, ask.t - m.plan.epoch - 5 * DAY);
      const q = about(y, t, bi);
      const h = hyperbola(q.r, q.v, ephem.gm[bi]);
      if (!h) return done({ message: `the flight does not come to ${name(ask.body)} from far out` });
      ask = { ...ask, t: t + h.dt, vInf: [h.before[0], h.before[1], h.before[2]] };
    }
    const input = inputOf(ask);
    const s = moonSystem(ephem, BODY_DATA, ask.body, ask.t, ask.goal.kind === 'moon' ? ask.goal.moon : undefined);
    if (!s.moons.length) return done({ message: `${name(ask.body)} has no moon large enough to turn a flight` });
    const by = realCoaster(ephem, s);
    let found: MoonCapture[] = [];
    let alone: MoonSearchAnswer['alone'] = null;
    // (Narrow to wide, with a pause between for a cancel.)
    for (let k = 1; k <= (input.effort ?? 1); k++) {
      host.post({ type: 'progress', id: m.id, done: k - 1, total: input.effort ?? 1, label: `tours of ${name(ask.body)}'s moons` });
      await host.pause();
      const r = searchMoonCapture(ephem, BODY_DATA, { ...input, effort: k, from: k }, by, found);
      ({ found } = r);
      alone = r.alone && { dv: r.alone.dv, days: r.alone.time / DAY };
    }
    done({ ok: found.length > 0, message: found.length ? '' : `no tour of ${name(ask.body)}'s moons reaches that within ${ask.longest} days`, ask, tours: found.map((c) => tourOf(s, ask, c)), alone });
  }

  const stopsOf = (s: MoonSystem, f: MoonFlight): MoonStop[] => {
    const out: MoonStop[] = [];
    const nodes = nodesOf(f.plan);
    const burn = (kind: MoonStop['burns'][number]['kind'], b: NonNullable<MoonFlight['rows'][number]['burn']>) => ({ kind, index: b.index, t: f.plan.epoch + nodes[b.index].node.t, dv: b.dv, planned: b.planned });
    for (const r of f.rows) {
      const burns = r.burn ? [burn(r.kind, r.burn)] : [];
      const last = out.at(-1);
      if (r.kind === 'capture' && last) { last.burns.push(...burns); last.t = r.t; last.after = r.after && alt(s.id, r.after); continue; }
      out.push({ kind: r.kind === 'correction' ? 'pass' : 'capture', body: r.body, t: r.t, altitude: r.rp - radius(r.body), vInf: r.w, after: r.after && alt(s.id, r.after), burns });
    }
    return out;
  };

  async function fly(m: Extract<ToPlanner, { type: 'moon-fly' }>): Promise<void> {
    const t0 = host.now();
    const { ask } = m;
    const input = inputOf(ask);
    const { goal } = input;
    const s = moonSystem(ephem, BODY_DATA, ask.body, ask.t, goal.kind === 'moon' ? goal.moon : undefined);
    const settings = { goal, price: input.price ?? 0.2, each: input.each ?? 3, latest: ask.t + input.longest, highest: 0.4 * hillRadius(s, ask.t), beam: EFFORTS[0] };
    const sum = (stops: MoonStop[]) => stops.reduce((q, z) => q + z.burns.reduce((p, b) => p + b.dv, 0), 0);
    const guess = m.capture.tour.legs.length + 2;
    const f = await flyMoons(ephem, { plan: m.plan, capture: m.capture, system: s, settings }, host.stateBefore, (q) => {
      const stops = stopsOf(s, q);
      const z = stops[stops.length - 1];
      const days = (z.t - ask.t) / DAY;
      host.post({ type: 'progress', id: m.id, done: Math.min(stops.length, guess - 1), total: guess, label: `${stops.length > 1 ? `pass ${stops.length - 1}: ` : ''}${name(z.body)}`, moons: { stops, days, dv: sum(stops) } });
    }, host.pause);
    const stops = stopsOf(s, f);
    let { plan } = f;
    const totals = (): MoonTotals => {
      const of = (k: string, g: (b: MoonStop['burns'][number]) => number) => stops.reduce((q, z) => q + z.burns.reduce((p, b) => p + (b.kind === k ? g(b) : 0), 0), 0);
      const nodes = nodesOf(plan);
      const x = nodes[nodes.length - 1];
      const stage = vehicleStages(plan)[x.stage];
      const planned = of('correction', (b) => Math.min(b.dv, b.planned));
      return { aim: of('aim', (b) => b.dv), capture: of('capture', (b) => b.dv), planned, corrections: of('correction', (b) => b.dv) - planned, goal: of('goal', (b) => b.dv), all: sum(stops), left: stage.engines[0].isp * G0 * Math.log(x.m1 / stage.dryMass) };
    };
    const done = (a: Partial<MoonFlyAnswer> & { message: string }) => host.post({ type: 'moon-fly', id: m.id, ms: host.now() - t0, ok: false, plan, stops, totals: totals(), days: (stops[stops.length - 1].t - ask.t) / DAY, orbit: null, instead: null, lasts: null, ...a });
    if (!f.ok || !f.last) return done({ message: f.why });
    const { last } = f;
    const R = radius(last.body);

    /** The orbit from `end` (mission time) on, for LASTING days. */
    const lasting = (p: MissionPlan, end: number) => {
      const until = end + LASTING * DAY;
      const r = host.replay({ ...p, duration: until }, '-');
      const bi = index(last.body);
      // (Read at each turn: the highest and lowest of the ellipse it is on.)
      const near = r.events.filter((e) => e.body === last.body && e.t > p.epoch + end + 1 && e.altitude !== undefined);
      const of = (kind: string) => near.filter((e) => e.kind === kind).map((e) => e.altitude!);
      const q = about(r.finalState, r.finalT, bi);
      const c = Math.hypot(...q.r) - R;
      const lowest = Math.min(c, ...of('periapsis'));
      const highest = Math.max(c, ...of('apoapsis'));
      const safe = last.body === s.id ? s.rMin - R - 100e3 : CLEAR;
      return { ok: r.outcome === 'completed' && lowest > safe && of('periapsis').length > 1, days: r.outcome === 'completed' ? LASTING : (r.finalT - p.epoch - end) / DAY, lowest: r.outcome === 'completed' ? lowest : Math.min(0, lowest), highest };
    };
    host.post({ type: 'progress', id: m.id, done: guess - 1, total: guess, label: `the orbit about ${name(last.body)}`, moons: { stops, days: (last.t - ask.t) / DAY, dv: sum(stops) } });
    await host.pause();

    let peri = last.t;
    let asked: Altitudes;
    let base = plan;
    if (goal.kind === 'moon') asked = { periapsis: goal.rp - R, apoapsis: goal.ra - R };
    else if (goal.kind === 'planet') {
      asked = { periapsis: last.rp - R, apoapsis: goal.ra - R };
      if (goal.rp !== null && Math.abs(goal.rp - last.rp) > 1e3) {
        // The lowest point first, from the highest one before: a burn along the motion there.
        const free = plan.burns[plan.burns.length - 1];
        const from = host.stateBefore(plan, plan.burns.length, peri - plan.epoch - 600);
        const q = about(from.y, from.t, s.central);
        const c = conicOf(s, q.r, q.v);
        if (!c) return done({ message: 'the orbit after the last pass is not closed' });
        const top = from.t - (meanAt(c.e, c.nu) + Math.PI) / c.n - plan.epoch;
        if (!(top > free.start + free.duration + 600)) return done({ message: 'there is no time to change the lowest point before the last burn' });
        const at = (dv: number) => {
          const a = addNode(plan, { t: top, dv: [dv, 0, 0], frame: { kind: 'orbital', body: s.id }, engine: 0 });
          const z = host.stateBefore(a.plan, a.plan.burns.length, peri - plan.epoch - 600);
          const g = about(z.y, z.t, s.central);
          return { ...a, c: conicOf(s, g.r, g.v)!, t: z.t };
        };
        const want = (r: number) => Math.sqrt((2 * s.mu * r) / (c.ra * (c.ra + r)));
        let dv = want(goal.rp) - want(last.rp);
        let z = at(dv);
        for (let k = 0; k < 6 && Math.abs(z.c.rp - goal.rp) > 1e3; k++) {
          dv += want(goal.rp) - want(z.c.rp);
          z = at(dv);
        }
        base = z.plan;
        peri = z.t - meanAt(z.c.e, z.c.nu) / z.c.n;
        asked = { ...asked, periapsis: z.c.rp - R };
        stops[stops.length - 1].burns.push({ kind: 'goal', index: z.index, t: plan.epoch + top, dv: Math.abs(dv), planned: 0 });
        plan = base;
      }
    } else return done({ ok: true, message: '' });

    let message = '';
    const tries = goal.kind === 'moon' ? LOWER : [1];
    let best: { a: Extract<FromPlanner, { type: 'capture' }>; lasts: NonNullable<MoonFlyAnswer['lasts']>; o: Altitudes } | null = null;
    for (const share of tries) {
      await host.pause();
      const o = { periapsis: asked.periapsis, apoapsis: Math.max(asked.periapsis, share * asked.apoapsis) };
      const a = await host.capture({ type: 'capture', plan: base, missionId: m.missionId, body: last.body, tPeri: peri, ...o });
      if (!a.ok || !a.plan) { if (!message || !best) message = a.message; if (a.has !== null) break; continue; }
      const b = a.plan.burns[a.index];
      const lasts = lasting(a.plan, b.start + b.duration);
      if (!best || lasts.ok || lasts.days > best.lasts.days) best = { a, lasts, o };
      if (lasts.ok) break;
    }
    if (!best) return done({ message });
    const { a, lasts, o } = best;
    plan = a.plan!;
    const x = nodesOf(plan)[a.index];
    const goalBurn = { kind: 'goal' as const, index: a.index, t: plan.epoch + x.node.t, dv: dvMagnitude(x.node.dv), planned: m.capture.tour.goalDv };
    if (goal.kind === 'moon') { const z = stops[stops.length - 1]; z.kind = 'goal'; z.burns.push(goalBurn); }
    else stops.push({ kind: 'goal', body: s.id, t: peri, altitude: a.orbit?.periapsis ?? asked.periapsis, vInf: null, after: a.orbit && { periapsis: a.orbit.periapsis, apoapsis: a.orbit.apoapsis }, burns: [goalBurn] });
    done({
      ok: lasts.ok, plan, stops, totals: totals(), days: (peri - ask.t) / DAY, lasts,
      orbit: a.orbit && { periapsis: a.orbit.periapsis, apoapsis: a.orbit.apoapsis }, instead: o.apoapsis === asked.apoapsis ? null : asked,
      message: lasts.ok ? '' : `the orbit about ${name(last.body)} does not last: ${lasts.days < LASTING ? `it comes down after ${lasts.days < 10 ? lasts.days.toFixed(1) : lasts.days.toFixed(0)} days` : 'its lowest point comes too near the ground'}`,
    });
  }

  return { search, fly };
}
