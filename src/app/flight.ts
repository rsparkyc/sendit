/**
 * The running clock (issues #202, #205). Pure: no DOM, no randomness of its own.
 *
 * TWO TIMES. `now` is the game clock, in mission time (s after the plan's
 * epoch): what is before it has happened. The time cursor (AppState.t) is where
 * the player looks; it can be anywhere and changes nothing. Only advancing (play,
 * time warp) moves now forward, and only a rewind moves it back.
 *
 * BURNS. A burn is flown when the clock reaches its ignition and the player
 * plays on: it gets a random seed then, never earlier, and the core draws its
 * execution error from it (core/src/mission/dispersion.rs). The clock stops at
 * every ignition, so a warp never runs into a burn. A seed stays with its burn
 * until a rewind to that ignition or before it discards it.
 *
 * THE PAST IS LOCKED. Once the clock has left the flight's start, nothing about
 * the start, the launch or the vehicle can be edited; burns that have ignited and
 * separations behind now never can (pastChange, checked on every edit).
 *
 * `now` null means the flight has not begun: the clock is at its start (orbit
 * insertion for a launch), wherever an edit moves that. In a plan (share link,
 * save, leaderboard) the clock is MissionPlan.now; while the app runs it is
 * AppState.now, and the plan's own `now` is only as late as its last ignition.
 */
import { PHYSICS_MODEL, SEED_MODEL, simulationStartOffset, validatePlan, type MissionPlan, type PlanBurn, type SeedSource } from './mission-layer';
import { bestEstimate } from './ahead';
import { allKnown } from './tracking';
import type { AppState, ReplayView } from './store';

type Clock = Pick<AppState, 'plan' | 'now'>;

/** Mission time at which the flight starts (orbit insertion for a launch). */
export const startMet = (plan: MissionPlan): number => simulationStartOffset(plan.start);

/** The game clock, mission time. */
export const nowMet = (s: Clock): number => s.now ?? startMet(s.plan);

/** The game clock, absolute (TDB s). */
export const nowT = (s: Clock): number => s.plan.epoch + nowMet(s);

/** Burns that have ignited: the plan's first `burnsIgnited` burns, each with its seed. */
export function burnsIgnited(plan: MissionPlan): number {
  let k = 0;
  while (k < plan.burns.length && plan.burns[k].seed !== undefined) k++;
  return k;
}

/** The next burn to fire: its ignition, mission time (null: none left). */
export function nextIgnition(plan: MissionPlan): number | null {
  return plan.burns[burnsIgnited(plan)]?.start ?? null;
}

/** The burn that is firing at now (from its ignition, not at its cutoff); null when none is. */
export function firingBurn(s: Clock): number | null {
  const k = burnsIgnited(s.plan) - 1;
  const b = s.plan.burns[k];
  return b && s.now !== null && s.now >= b.start && s.now < b.start + b.duration ? k : null;
}

/** Earliest mission time a new burn can ignite: now, or the cutoff of the burn still firing. */
export function earliestIgnition(s: Clock): number {
  const b = s.plan.burns[burnsIgnited(s.plan) - 1];
  return Math.max(nowMet(s), b ? b.start + b.duration : -Infinity);
}

/**
 * Where the flight ends, mission time: its duration, or where the true flight ends before that (an impact). For the
 * clock, which stops there whatever the estimate says: never shown before the clock is there.
 */
export function endMet(plan: MissionPlan, flight: ReplayView | null): number {
  if (flight?.plan === plan && flight.tracking) return Math.min(flight.tracking.end, plan.duration);
  const end = flight?.plan === plan && flight.preview === null ? flight.result.finalT - plan.epoch : NaN;
  return Number.isFinite(end) ? Math.min(end, plan.duration) : plan.duration;
}

/** The clock is at the end of the flight: there is nothing left for it to do (a burn planned after an impact never fires). */
export function flightOver(s: Clock, flight: ReplayView | null): boolean {
  return s.now !== null && s.now >= endMet(s.plan, flight) - 1e-3;
}

/** The plan as it is shared, saved and submitted: with the clock, once the flight has begun. */
export function flightRecord(s: Clock): MissionPlan {
  const { now: _now, ...plan } = s.plan;
  void _now;
  return s.now === null ? plan : { ...plan, now: s.now };
}

/** The clock `dt` s on: never past the next ignition (`stop`: it got there) nor the end. */
export function advance(s: Clock, dt: number, flight: ReplayView | null): { now: number; stop: 'burn' | 'end' | null } {
  const to = nowMet(s) + dt;
  const burn = nextIgnition(s.plan) ?? Infinity;
  const end = endMet(s.plan, flight);
  if (to >= burn && burn <= end) return { now: burn, stop: 'burn' };
  return to >= end ? { now: end, stop: 'end' } : { now: to, stop: null };
}

/** Whether the clock stands at an ignition: playing on fires that burn. */
export function atIgnition(s: Clock): boolean {
  const b = nextIgnition(s.plan);
  return b !== null && nowMet(s) >= b;
}

/** Fire the next burn: it gets its seed now. */
export function ignite(plan: MissionPlan, seed: SeedSource): MissionPlan {
  const k = burnsIgnited(plan);
  const b = plan.burns[k];
  return b ? { ...plan, now: b.start, burns: plan.burns.map((x, i) => (i === k ? { ...b, seed: seed() } : x)) } : plan;
}

/**
 * Rewind to mission time `to`: every burn that ignites at or after it loses its
 * seed and will get a new one when it fires again; the burns before keep theirs.
 * A time inside a burn goes back to that burn's ignition, not yet fired (half a
 * burn cannot be flown again with a new error). At the start it is a new flight.
 */
export function rewound(s: Clock, to: number): { plan: MissionPlan; now: number | null } {
  const start = startMet(s.plan);
  let t = Math.max(start, Math.min(nowMet(s), to));
  const k = burnsIgnited(s.plan);
  for (let i = 0; i < k; i++) {
    const b = s.plan.burns[i];
    if (t >= b.start && t < b.start + b.duration) t = b.start;
  }
  const burns = s.plan.burns.map((b): PlanBurn => {
    if (b.seed === undefined || b.start < t) return b;
    const { seed: _seed, ...rest } = b;
    void _seed;
    return rest;
  });
  const { now: _now, ...rest } = s.plan;
  void _now;
  const now = t > start ? t : null;
  const last = burns.reduce((m, b) => (b.seed !== undefined ? b.start : m), -Infinity);
  return { plan: now === null || last === -Infinity ? { ...rest, burns } : { ...rest, burns, now: last }, now };
}

/** Why `next` cannot replace the current plan: it would change what has already happened. Null when it can. */
export function pastChange(s: Clock, next: MissionPlan): string | null {
  const { plan, now } = s;
  const k = burnsIgnited(plan);
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  if (now === null) return burnsIgnited(next) ? 'A burn can only be flown by the running clock.' : null;
  if (!same(plan.burns.slice(0, k), next.burns.slice(0, k)) || next.burns.slice(k).some((b) => b.seed !== undefined)) return 'That burn has already been flown. Rewind to before it to change it.';
  if (next.burns.slice(k).some((b) => b.start < now)) return 'A burn can only be planned ahead of now.';
  const fixed = ({ epoch, start, spacecraft, lowerStages, rtol, model, data }: MissionPlan) => [epoch, start, spacecraft, lowerStages ?? null, rtol, model, data];
  if (!same(fixed(plan), fixed(next))) return 'The flight has begun: rewind to its start to change the start, launch or vehicle.';
  const before = (p: MissionPlan) => (p.separations ?? []).filter((x) => x.time <= now);
  if (!same(before(plan), before(next))) return 'That separation is in the past. Rewind to before it to change it.';
  if (next.duration < now) return 'The flight cannot end before now.';
  return null;
}

/** Text shown when a flight begun in an earlier physics model is opened. */
export const FLIGHT_RESTARTED = 'The errors of burns now follow what real rockets achieve, so this flight, begun in an earlier version, is back at its start. The plan is as it was, every node kept; each burn gets a new error when it fires. Corrections made for the old errors may no longer fit.';

/** Text shown when a flight begun before the finer gravity of physics model 6 (#281) is opened. */
export const FLIGHT_KEPT = 'Gravity is finer now, so this flight, begun in an earlier version, may follow another path, even where it has already flown. It may now miss its target and may need a correction burn. Its clock and the burns it has flown are as they were.';

/** The same, of a flight begun in model 6: only Mars's moons are new (#420), and away from Mars it flies bit for bit as it did. */
export const FLIGHT_KEPT_MOONS = 'Phobos and Deimos, the moons of Mars, are in the game now, and a craft feels them. This flight, begun in an earlier version, may follow another path from where it comes near Mars, and may need a correction burn there; elsewhere it is as it was. Its clock and the burns it has flown are as they were.';

/** The first physics model whose plans open in this one: since then only the burns' errors (models 4, 5), the gravity of the Moon, the inner planets and Jupiter's large moons (model 6) and Mars's moons (model 7) have changed. */
const OPENS_SINCE = 3;
/** The first physics model with the burn errors of this one: a flight begun in it goes on, its seeds giving the errors they gave. */
const SAME_ERRORS_SINCE = 5;
/** The first physics model with the gravity of this one but for Mars's moons. */
const SAME_GRAVITY_SINCE = 6;

/**
 * A plan from a link, a save or the leaderboard, ready for the editor. A plan of model 5 or 6 becomes this model's with all it
 * has: its clock and the seeds of its flown burns too, since only gravity has changed: Mars's moons are new since model 6, and since model 5 the
 * fields of the Moon, Earth, Mars, Venus, Mercury and Jupiter's large moons, and rounding (far bodies together). What has been flown can come out different: near those bodies, and
 * after flybys, which enlarge any difference; as far as an impact behind now, which is a flight that is over (flightOver) and can be rewound.
 * A plan of model 3 or 4 becomes this model's, not begun: its nodes are kept, what was flown of it is
 * not, for the burns' errors were others (model 3 fixed every burn's error by a hash of it, so its plans with burns were flown
 * flights too). Others are returned as they are (share.ts versionNotice covers older models).
 */
export function openPlan(plan: MissionPlan, fingerprint: string): { plan: MissionPlan; now: number | null; notice: string | null } {
  if (plan.data !== fingerprint || plan.model >= PHYSICS_MODEL || plan.model < OPENS_SINCE) return { plan, now: plan.now ?? null, notice: null };
  // (A model-3 plan saved half edited, with errors, was never a flight.)
  const begun = plan.model < SEED_MODEL ? plan.burns.length > 0 && !validatePlan(plan).length : plan.now !== undefined || burnsIgnited(plan) > 0;
  if (plan.model >= SAME_ERRORS_SINCE) return { plan: { ...plan, model: PHYSICS_MODEL }, now: plan.now ?? null, notice: !begun ? null : plan.model >= SAME_GRAVITY_SINCE ? FLIGHT_KEPT_MOONS : FLIGHT_KEPT };
  const { now: _now, ...rest } = plan;
  void _now;
  const burns = plan.burns.map(({ seed: _seed, ...b }): PlanBurn => { void _seed; return b; });
  return { plan: { ...rest, model: PHYSICS_MODEL, burns }, now: null, notice: begun ? FLIGHT_RESTARTED : null };
}

/** How far a replay's verdict on the mission holds. */
export interface Verdict {
  /** Every goal is met by what has been flown, with no burn left to fire (it would change the score, or undo a goal). */
  complete: boolean;
  /** Part of what was judged has not been flown yet: the burns ahead as planned. */
  projected: boolean;
  /** The goals are met, with no burn left to fire, as far as the estimate goes: tracking has yet to settle it. */
  confirming: boolean;
}

/**
 * What can be said of the mission now. The evaluation judges a whole flight:
 * up to now as flown, then with the burns ahead exactly as planned. Only what is
 * behind now has happened; the rest is a projection. And what has happened is only
 * known once tracking has found every flown burn's error out (or the flight is
 * over): the flight judged is then the true one, so a verdict never gives the truth away early.
 */
export function verdict(s: Clock, flight: ReplayView): Verdict {
  const now = nowMet(s);
  const ev = flight.evaluation;
  const over = flightOver(s, flight);
  const burnsLeft = !over && burnsIgnited(s.plan) < s.plan.burns.length;
  const met = !!ev?.success && !burnsLeft && s.now !== null && now >= Math.min(ev.missionTime, endMet(s.plan, flight)) - 1e-3;
  const known = allKnown(flight.tracking);
  return { complete: met && known, projected: !(met && known) && !(over && known), confirming: met && !known };
}

/** Burns that have been flown to their end (cutoff behind now): the ones whose actual result the player has. */
export function burnsDone(s: Clock): number {
  const now = nowMet(s);
  let k = 0;
  for (const n = burnsIgnited(s.plan); k < n && s.plan.burns[k].start + s.plan.burns[k].duration <= now; ) k++;
  return k;
}

/** Changes whenever what the panels say about the flight's progress does (not on every tick of the clock). */
export function progressKey(s: AppState): string {
  const r = bestEstimate(s);
  const v = r && verdict(s, r);
  const seps = s.now === null ? -1 : (s.plan.separations ?? []).filter((x) => x.time <= s.now!).length;
  return `${s.now !== null}/${burnsIgnited(s.plan)}/${burnsDone(s)}/${seps}/${v?.complete}/${v?.projected}/${v?.confirming}/${!!r && flightOver(s, r)}`;
}
