/**
 * What there is to say about the target now (target.ts): reads the plan, the
 * flight drawn and the ephemeris the page holds. Asked for whenever a readout
 * is shown, so nothing here goes through the whole flight: the passes of a
 * body come from the replay's events (picked out once per flight), those of a
 * craft are looked for in slices (target-passes.ts), and so are the crossings
 * of the target's plane (main.ts).
 *
 * What the ephemeris does not cover yet reads "loading"; main.ts asks again
 * when more of it arrives.
 */
import { bestEstimate } from './ahead';
import { deriveMeta } from './body-meta';
import { launchPlane, launchSite, simulationStartOffset, type MissionPlan, type TrajectoryEvent } from './mission-layer';
import { launchOf } from './missions';
import { BODIES, bodyIndex } from './physics';
import type { PlaneCrossing } from './plane-nodes';
import type { AppState } from './store';
import { motionOf, steadyOrbit, type Motion } from './virtual-orbit';
import { LOADING, VIRTUAL, VIRTUAL_NAME, approachesFrom, approachesOf, compare, firstAfter, isNone, none, orbitNormal, startOffset, whyApart, type Approach, type BodyStates, type StartOrbit, type TargetNow, type TrackedTarget, type Value } from './target';

const meta = deriveMeta(BODIES);

/** These bodies' states at t, or null. */
function statesOf(t: number, which: readonly number[], bodies: BodyStates): number[][] | null {
  const pos = new Float64Array(3 * which.length), vel = new Float64Array(3 * which.length);
  if (!Number.isFinite(t) || !bodies(t, which, pos, vel)) return null;
  return which.map((_, k) => [...pos.subarray(3 * k, 3 * k + 3), ...vel.subarray(3 * k, 3 * k + 3)]);
}

/** A planet or moon as a target; null: no such body. */
export function bodyTarget(id: string): TrackedTarget | null {
  const i = bodyIndex(id);
  if (i < 0) return null;
  const p = meta[i].parent, c = p < 0 ? null : BODIES[p];
  return {
    id, key: id, name: BODIES[i].name, gm: BODIES[i].gm, body: i, period: meta[i].period, center: c && { id: c.id, name: c.name, gm: c.gm },
    states(t, bodies) {
      const s = statesOf(t, c ? [i, p] : [i], bodies);
      return s && { it: s[0], center: s[1] ?? null };
    },
  };
}

/** The virtual craft as a target: alone, or in one of `slots`, or the carrier that fills them. Its orbit goes with its body, wherever that is. */
export function virtualTarget(m: Motion, slots?: TrackedTarget['slots']): TrackedTarget {
  const { ships: _n, slot: _k, phase: _p, ...o } = m.orbit, i = bodyIndex(o.body), c = BODIES[i];
  return {
    id: VIRTUAL, key: `${VIRTUAL} ${JSON.stringify(o)}`, name: !slots ? VIRTUAL_NAME : slots.phasing ? 'phasing orbit' : `slot ${slots.slot}`, slots, gm: 0, body: null, period: m.period, center: { id: c.id, name: c.name, gm: c.gm },
    // Against the period its craft has on average, or the difference would swing by many seconds within a revolution.
    periodOf(rel, t) {
      const x = steadyOrbit(o.body, m.of, o.pole, rel, t);
      return x ? motionOf(x, m.of).period : NaN;
    },
    states(t, bodies) {
      const s = statesOf(t, [i], bodies);
      return s && { it: m.at(t).map((x, k) => x + s[0][k]), center: s[0] };
    },
  };
}

export interface TargetWorld {
  /** Spacecraft [x y z vx vy vz ...] (ICRF barycentric) at absolute time t, or false. */
  craft(t: number, out: Float64Array): boolean;
  bodies: BodyStates;
  /** The body the craft orbits at mission time. */
  dominant(tMission: number): string;
  /** The flight's crossings of the plane of the target with the key `of` (null: of no target's), and whether ephemeris was missing for a part of it. */
  crossings(): { list: readonly PlaneCrossing[]; of: string | null; gaps: boolean };
  /** The flight's passes of a craft, likewise; null: still being looked for. */
  passes(target: TrackedTarget): { list: readonly Approach[]; gaps: boolean } | null;
}

const named = (id: string) => ({ id, name: BODIES[bodyIndex(id)]?.name ?? id });

/** The orbit a plan starts in, from the launch plane the Launch window shows (a launch), or its state; and when that is, absolute s. */
export function startOrbit(plan: MissionPlan): StartOrbit & { t: number } {
  const st = plan.start;
  if (st.kind === 'state') return { kind: 'state', about: named(st.center), normal: orbitNormal(st.state), t: plan.epoch };
  const l = launchOf(plan)!;
  let normal: number[] | null = null;
  try {
    normal = launchPlane(launchSite(l.site), l.time, l.azimuthDeg).normal;
  } catch { /* an unknown site: the Launch window says so */ }
  return { kind: 'launch', about: named('earth'), normal, t: l.time + simulationStartOffset(st) };
}

export class TargetReader {
  private readonly sc = new Float64Array(7);
  private events: { events: readonly TrajectoryEvent[]; id: string; list: Approach[] } | null = null;

  constructor(private readonly world: TargetWorld) {}

  /** Every pass of the target on the flight: a body's among the replay's events, picked out once per flight. */
  private passes(target: TrackedTarget, events: readonly TrajectoryEvent[]): { list: readonly Approach[]; gaps: boolean } | null {
    if (target.body === null) return this.world.passes(target);
    if (this.events?.events !== events || this.events.id !== target.id) this.events = { events, id: target.id, list: approachesOf(events, target.id) };
    return { list: this.events.list, gaps: false };
  }

  read(s: AppState, target: TrackedTarget): TargetNow {
    const start = startOrbit(s.plan);
    const at0 = target.states(start.t, this.world.bodies);
    const offset = startOffset(target, start, at0 && at0.it, at0 && at0.center);
    const r = bestEstimate(s);
    const flying = !!r && this.world.craft(s.t, this.sc);
    const at = flying ? target.states(s.t, this.world.bodies) : null;
    const now = !flying ? none('no flight at the cursor') : !at ? LOADING : compare(target, this.sc, at.it, at.center, named(this.world.dominant(s.t - s.plan.epoch)));
    const base = { target, now, start: { kind: start.kind, offset, apart: !!whyApart(target, start.about) } };
    if (!r || isNone(now)) {
      const why = isNone(now) ? now : LOADING;
      return { ...base, toAN: why, toDN: why, next: why, closest: why };
    }
    if (target.periodOf && !isNone(now.periodDiff) && at?.center) {
      const mine = target.periodOf([0, 1, 2, 3, 4, 5].map((k) => this.sc[k] - at.center![k]), s.t);
      if (Number.isFinite(mine)) now.periodDiff = mine - target.period;
    }
    const passes = this.passes(target, r.result.events);
    const left = passes && approachesFrom(passes.list, s.t);
    const pass = (a: Approach) => ({ in: a.t - s.t, distance: a.distance });
    const never = !passes || passes.gaps ? LOADING : none('none before the flight ends');
    return {
      ...base,
      toAN: now.apart ?? (now.coplanar ? none('same plane') : this.crossing(target, s.t, true)),
      toDN: now.apart ?? (now.coplanar ? none('same plane') : this.crossing(target, s.t, false)),
      next: left ? pass(left.next) : never,
      closest: left ? pass(left.closest) : never,
    };
  }

  private crossing(target: TrackedTarget, t: number, ascending: boolean): Value {
    const { list, of, gaps } = this.world.crossings();
    if (of !== target.key) return LOADING;
    for (let k = firstAfter(list, t); k < list.length; k++) if (list[k].ascending === ascending) return list[k].t - t;
    return gaps ? LOADING : none('none before the flight ends');
  }
}
