/**
 * What there is to say about the target now (target.ts): reads the plan, the
 * flight drawn and the ephemeris the page holds. Asked for whenever a readout
 * is shown, so nothing here goes through the whole flight: the passes come
 * from the replay's events (picked out once per flight), the crossings of the
 * target's plane from the ones the map has worked out in slices.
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
import { LOADING, approachesFrom, approachesOf, compare, firstAfter, isNone, none, orbitNormal, startOffset, whyApart, type Approach, type StartOrbit, type Target, type TargetNow, type Value } from './target';

const meta = deriveMeta(BODIES);

/** A planet or moon as a target; null: no such body. */
export function bodyTarget(id: string): Target | null {
  const i = bodyIndex(id);
  if (i < 0) return null;
  const c = meta[i].parent < 0 ? null : BODIES[meta[i].parent];
  return { id, name: BODIES[i].name, gm: BODIES[i].gm, center: c && { id: c.id, name: c.name, gm: c.gm } };
}

export interface TargetWorld {
  /** Spacecraft [x y z vx vy vz ...] (ICRF barycentric) at absolute time t, or false. */
  craft(t: number, out: Float64Array): boolean;
  /** States of these bodies at t (3 per body), or false: not covered yet. */
  bodies(t: number, which: readonly number[], pos: Float64Array, vel: Float64Array): boolean;
  /** The body the craft orbits at mission time. */
  dominant(tMission: number): string;
  /** The flight's crossings of the plane of the target `of` (null: of no target's), and whether ephemeris was missing for a part of it. */
  crossings(): { list: readonly PlaneCrossing[]; of: string | null; gaps: boolean };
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
  private passes: { events: readonly TrajectoryEvent[]; id: string; list: Approach[] } | null = null;

  constructor(private readonly world: TargetWorld) {}

  /** States of the target and of its center at t, or null: not covered yet. */
  private states(target: Target, t: number): { it: number[]; center: number[] | null } | null {
    const which = [bodyIndex(target.id), ...(target.center ? [bodyIndex(target.center.id)] : [])];
    const pos = new Float64Array(6), vel = new Float64Array(6);
    if (!Number.isFinite(t) || !this.world.bodies(t, which, pos, vel)) return null;
    const of = (k: number) => [...pos.subarray(3 * k, 3 * k + 3), ...vel.subarray(3 * k, 3 * k + 3)];
    return { it: of(0), center: target.center && of(1) };
  }

  read(s: AppState, target: Target): TargetNow {
    const start = startOrbit(s.plan);
    const at0 = this.states(target, start.t);
    const offset = startOffset(target, start, at0 && at0.it, at0 && at0.center);
    const r = bestEstimate(s);
    const flying = !!r && this.world.craft(s.t, this.sc);
    const at = flying ? this.states(target, s.t) : null;
    const now = !flying ? none('no flight at the cursor') : !at ? LOADING : compare(target, this.sc, at.it, at.center, named(this.world.dominant(s.t - s.plan.epoch)));
    const base = { target, now, start: { kind: start.kind, offset, apart: !!whyApart(target, start.about) } };
    if (!r || isNone(now)) {
      const why = isNone(now) ? now : LOADING;
      return { ...base, toAN: why, toDN: why, next: why, closest: why };
    }
    const events = r.result.events;
    if (this.passes?.events !== events || this.passes.id !== target.id) this.passes = { events, id: target.id, list: approachesOf(events, target.id) };
    const left = approachesFrom(this.passes.list, s.t);
    const pass = (a: Approach) => ({ in: a.t - s.t, distance: a.distance });
    const never = none('none before the flight ends');
    return {
      ...base,
      toAN: now.apart ?? (now.coplanar ? none('same plane') : this.crossing(target, s.t, true)),
      toDN: now.apart ?? (now.coplanar ? none('same plane') : this.crossing(target, s.t, false)),
      next: left ? pass(left.next) : never,
      closest: left ? pass(left.closest) : never,
    };
  }

  private crossing(target: Target, t: number, ascending: boolean): Value {
    const { list, of, gaps } = this.world.crossings();
    if (of !== target.id) return LOADING;
    for (let k = firstAfter(list, t); k < list.length; k++) if (list[k].ascending === ascending) return list[k].t - t;
    return gaps ? LOADING : none('none before the flight ends');
  }
}
