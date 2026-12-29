/**
 * What a flight does that no burn says: whether the orbit it ends in stays up (`orbitLasts`: tides lower many large orbits into the
 * body within days), and whether it goes by anything lower than is safe on the way (`tooLow`). Both read the scoring replay.
 * Units: SI, times s TDB, altitudes above the reference radius.
 */
import type { MissionPlan } from './mission-layer';
import { BODY_DATA } from './physics';
import { minFlybyAltitude } from './planning-layer';
import { DAY } from './time';

/** What is read of a replay. */
export interface FlownEvent { kind: string; t: number; body?: string; altitude?: number }
export interface Flown { outcome: string; finalT: number; finalState: ArrayLike<number>; events: readonly FlownEvent[] }

export interface OrbitLasts {
  /** Stays above `safe` for all of the time. */
  ok: boolean;
  /** How long it was flown, or until it ended in something, days. */
  days: number;
  lowest: number;
  highest: number;
  /** What it runs into. */
  hits: string | null;
}

/** The orbit about a body from `end` (mission time) on, flown for `days`. `altitude`: of the ship over the body, for the state the replay ends in. The whole plan is replayed: a second or so for a year about a moon. */
export function orbitLasts(replay: (p: MissionPlan) => Flown, altitude: (state: ArrayLike<number>, t: number) => number, plan: MissionPlan, body: string, end: number, safe = 20e3, days = 365): OrbitLasts {
  const r = replay({ ...plan, duration: end + days * DAY });
  const whole = r.outcome === 'completed';
  // (Read at each turn: the highest and lowest of the ellipse it is on.)
  const at = (kind: string) => r.events.flatMap((e) => (e.kind === kind && e.body === body && e.t > plan.epoch + end + 1 && e.altitude !== undefined ? [e.altitude] : []));
  const last = altitude(r.finalState, r.finalT);
  const low = at('periapsis');
  const lowest = Math.min(last, ...low);
  return {
    ok: whole && lowest > safe && low.length > 1, days: whole ? days : Math.max(0, (r.finalT - plan.epoch - end) / DAY),
    lowest: whole ? lowest : Math.min(0, lowest), highest: Math.max(last, ...at('apoapsis')),
    hits: whole ? null : r.events.filter((e) => e.kind === 'impact').at(-1)?.body ?? body,
  };
}

/** A pass by this much lower than the lowest safe altitude is one at it, m. */
const SAME = 1e3;

export interface LowPass { body: string; t: number; altitude: number; lowest: number }

/** The first pass of any of `bodies` from `from` to `to` that is lower than its lowest safe altitude, or null. `asked`: lower ones the player asked for. */
export function tooLow(events: readonly FlownEvent[], bodies: readonly string[], from: number, to: number, asked: Readonly<Record<string, number>> = {}): LowPass | null {
  for (const e of events) {
    if (e.t < from || e.t > to || !e.body || !bodies.includes(e.body) || !['periapsis', 'impact', 'atmosphere-entry'].includes(e.kind)) continue;
    const lowest = Math.min(minFlybyAltitude(BODY_DATA.find((b) => b.id === e.body)!), asked[e.body] ?? Infinity);
    const altitude = e.kind === 'impact' ? 0 : e.altitude ?? Infinity;
    if (altitude < lowest - SAME) return { body: e.body, t: e.t, altitude, lowest };
  }
  return null;
}
