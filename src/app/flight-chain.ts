/**
 * The flight that is open as a flyby chain: which bodies it passes and when, as the Flyby chain tab takes them (chain-editor.ts).
 * Everything comes from the flight as replayed, not from names or dates kept beside the plan, so it works for any flight. Pure, for
 * any system (planning/system.ts). Units: SI, TDB seconds. The legs between the stops are found by planning/flown-leg.ts.
 *
 * A stop is a pass whose closest point is within a quarter of the body's sphere of influence, or within five of its radii where that
 * is more (a small moon's sphere ends not far above it). A path that crosses a sphere by chance comes this near one time in sixteen, while
 * passes flown on purpose come nearer: the farthest of two tours of all the planets was at 0.15 of it. What is farther out may still
 * bend the path; the leg then is not what was flown, and is said not to be.
 */
import { captureFault, type CaptureOrbit } from './capture-orbit';
import type { MissionPlan, ReplayResult, TrajectoryEvent } from './mission-layer';
import { BODY_DATA, type Ephemeris } from './physics';
import { flownLeg, headStart, memberOf, parkingAltitude, type LegSpec, type System, type SystemMember } from './planning-layer';

/** What is said of a leg that does not show what was flown begins with this. */
export const NOT_ONE_ARC = 'not one arc';
const NEAR = 0.25;
const RADII = 5;
/** Two closest approaches to a body within so many ticks are one pass. */
const APART = 5;
/**
 * A leg stands for the flight when its v-infinity is this near the flown one at both ends: this part of it, and this much more, m/s (times the
 * system's `speed`). On the legs of two tours of all the planets, with corrections of up to 75 m/s on the way, it was 1 to 4 % off.
 */
const LIKE = 0.05;
const LIKE_MORE = 50;
/** Burns this close to a pass, in ticks, belong to it, and this much beside them is a correction, m/s. */
const AT_PASS = 2;
const CORRECTION = 100;

type Vec = [number, number, number];

/** One pass of a body, or where the flight starts. */
export interface FlightStop {
  id: string;
  /** Closest approach; of the first stop when the way out, followed back, is closest. */
  t: number;
  /** v-infinity arriving and leaving, m/s; null: there is none, or it is not known. */
  into: Vec | null;
  out: Vec | null;
  /** Closest approach, m above the surface; null for the departure. */
  altitude: number | null;
}

export interface FlightStops {
  stops: FlightStop[];
  /** The orbit it stays in at the last stop, if it does. */
  capture: CaptureOrbit | null;
  /** When it leaves that one again: what comes after is not in the chain. */
  leaves: number | null;
}

/** A hyperbola through a state relative to a body: v-infinity arriving and leaving, and how long ago its closest approach was, s. Null: it is none. */
export function hyperbola(rel: readonly number[], mu: number): { into: Vec; out: Vec; since: number } | null {
  const [x, y, z, u, v, w] = rel;
  const r = Math.hypot(x, y, z), v2 = u * u + v * v + w * w, rv = x * u + y * v + z * w;
  const w2 = v2 - (2 * mu) / r;
  if (!(w2 > 0)) return null;
  const e: Vec = [x, y, z].map((q, k) => q * (v2 / mu - 1 / r) - ([u, v, w][k] * rv) / mu) as Vec;
  const ecc = Math.hypot(...e);
  const h: Vec = [y * w - z * v, z * u - x * w, x * v - y * u];
  const hm = Math.hypot(...h);
  if (!(ecc > 1) || !(hm > 0)) return null;
  const q: Vec = [h[1] * e[2] - h[2] * e[1], h[2] * e[0] - h[0] * e[2], h[0] * e[1] - h[1] * e[0]].map((a) => a / (hm * ecc)) as Vec;
  const speed = Math.sqrt(w2), c = -1 / ecc, s = Math.sqrt(1 - c * c);
  const dir = (side: 1 | -1): Vec => [0, 1, 2].map((k) => speed * (side * c * (e[k] / ecc) + s * q[k])) as Vec;
  // e sinh F = r.v / sqrt(mu a), and the mean anomaly follows.
  const a = mu / w2;
  const F = Math.asinh(rv / (ecc * Math.sqrt(mu * a)));
  return { into: dir(-1), out: dir(1), since: Math.sqrt((a * a * a) / mu) * (ecc * Math.sinh(F) - F) };
}

interface Pass { m: SystemMember; enter: TrajectoryEvent | null; /** Closest approaches, and where it ran into it. */ lows: TrajectoryEvent[]; highs: TrajectoryEvent[]; exit: TrajectoryEvent | null }

/** What of the events is near a member, in order. (Missions that do not watch spheres of influence have no crossings in them: a closest approach inside one is a pass then.) */
function passesOf(events: readonly TrajectoryEvent[], members: readonly SystemMember[]): Pass[] {
  const out: Pass[] = [];
  const open = new Map<string, Pass>();
  const begin = (m: SystemMember, enter: TrajectoryEvent | null): Pass => {
    const p: Pass = { m, enter, lows: [], highs: [], exit: null };
    open.set(m.id, p);
    out.push(p);
    return p;
  };
  const by = new Map(members.map((m) => [m.id, m]));
  const crossings = events.some((e) => (e.kind === 'enter' || e.kind === 'exit') && by.has(e.body));
  for (const e of events) {
    const m = by.get(e.body);
    if (!m) continue;
    if (e.kind === 'enter') begin(m, e);
    else if (e.kind === 'exit') {
      (open.get(m.id) ?? begin(m, null)).exit = e;
      open.delete(m.id);
    } else if (e.kind !== 'atmosphere-exit' && e.distance < m.soi) {
      const p = open.get(m.id) ?? begin(m, null);
      (e.kind === 'apoapsis' ? p.highs : p.lows).push(e);
    } else if (!crossings && e.kind === 'apoapsis') open.delete(m.id);
    // (Far from it again.)
    if (!crossings && open.has(m.id) && hyperbola(e.rel, m.gm) && e.kind === 'periapsis') open.delete(m.id);
  }
  return out;
}

/** When a flight that starts at a body is on its way, where no crossing of its sphere says so: its largest burn before the first pass, or its launch. */
function leftAt(r: Pick<ReplayResult, 'burns' | 'launch'>, plan: MissionPlan, before: number): number {
  const fired = plan.burns.map((b, i) => ({ t: plan.epoch + b.start + (r.burns[i]?.burnTime ?? 0) / 2, dv: r.burns[i]?.deltaV ?? 0 })).filter((b) => b.dv > 0 && b.t < before);
  return fired.length ? fired.reduce((a, b) => (b.dv > a.dv ? b : a)).t : r.launch?.t ?? plan.epoch;
}

/** The stops of a flight in a system, or null when it has fewer than two: where it starts, if that is at one of the members, and every pass of substance. */
export function flightStops(r: Pick<ReplayResult, 'events' | 'burns' | 'launch'>, plan: MissionPlan, system: System): FlightStops | null {
  // (From an orbit around a moon it leaves the moon's planet.)
  let from: string | undefined = plan.start.kind === 'state' ? plan.start.center : 'earth';
  while (from !== undefined && !memberOf(system, from)) from = BODY_DATA.find((b) => b.id === from)?.parent;
  const origin = from === undefined ? undefined : memberOf(system, from);
  const all = passesOf(r.events, system.members);
  const stops: FlightStop[] = [];
  let first: FlightStop | null = null;
  let capture: CaptureOrbit | null = null;
  let leaves: number | null = null;
  for (const p of all) {
    const { m, enter, lows, highs, exit } = p;
    const away = exit && hyperbola(exit.rel, m.gm);
    if (!stops.length && m === origin && (!enter || !hyperbola(enter.rel, m.gm))) {
      // (Another start, when it came back before it got anywhere.)
      if (away) first = { id: m.id, t: Math.max(plan.epoch, exit.t - away.since), into: null, out: away.out, altitude: null };
      continue;
    }
    const closest = lows.filter((e) => e.kind === 'periapsis');
    const low = closest[0] ?? lows.find((e) => e.kind === 'impact') ?? lows[0];
    if (!low || low.distance > Math.max(NEAR * m.soi, RADII * m.radius)) continue;
    const came = hyperbola((enter ?? low).rel, m.gm);
    if (!came) continue;
    const stays = closest.length > 1 || highs.length > 0;
    const before = stops[stops.length - 1];
    if (before?.id === m.id && low.t - before.t < APART * system.tick) continue;
    const left = exit ? away : stays ? null : hyperbola(low.rel, m.gm);
    stops.push({ id: m.id, t: low.t, into: came.into, out: stays ? null : left?.out ?? null, altitude: low.altitude });
    if (!stays) continue;
    const at = { periapsis: (closest[1] ?? low).altitude, apoapsis: highs[0]?.altitude ?? NaN };
    capture = captureFault(m.id, at, m.soi) ? null : at;
    leaves = exit?.t ?? null;
    break;
  }
  if (stops.length && origin) first ??= { id: origin.id, t: leftAt(r, plan, stops[0].t), into: null, out: null, altitude: null };
  const chain = [...(first ? [first] : []), ...stops];
  return chain.length > 1 ? { stops: chain, capture, leaves } : null;
}

/** The flight as a chain: its stops, and the legs that are what it flew. */
export interface FlightChain {
  seq: string[];
  times: number[];
  legs: LegSpec[];
  capture: CaptureOrbit | null;
  /** What each stop's body saves the ship with its pull, s (planning/flyby.ts ChainOptions.headStart). */
  headStart: number[];
  /** Per leg, why it cannot be drawn as one arc; null: it is what was flown. */
  gaps: (string | null)[];
}

/** What a body's pull saves the ship at a stop, s. (A departure's closest approach is its parking orbit's height.) */
function early(s: FlightStop, system: System): number {
  const m = memberOf(system, s.id)!;
  const w = s.into ?? s.out;
  const at = Math.max(0, s.altitude ?? parkingAltitude(BODY_DATA.find((b) => b.id === s.id)!));
  const t = w ? headStart(m.gm, Math.hypot(...w), m.radius + at, m.soi) : 0;
  return Number.isFinite(t) ? t : 0;
}
export const headStarts = (f: FlightStops, system: System): number[] => f.stops.map((s) => early(s, system));

/** Burned between two stops but not at either, m/s. */
function burnedBetween(r: Pick<ReplayResult, 'burns'>, plan: MissionPlan, [a, b]: readonly [number, number]): number {
  return plan.burns.reduce((s, x, i) => (plan.epoch + x.start > a && plan.epoch + x.start < b ? s + (r.burns[i]?.deltaV ?? 0) : s), 0);
}

/** The flight's chain, once the positions of the stops' bodies are there (around each stop, and for a return to a body all the way). */
export function flightChain(ephem: Ephemeris['physics'], f: FlightStops, r: Pick<ReplayResult, 'burns'>, plan: MissionPlan, system: System): FlightChain {
  const { stops } = f;
  const pull = headStarts(f, system);
  const found = stops.slice(1).map((b, i) => {
    const a = stops[i];
    return flownLeg(ephem, BODY_DATA, system.center.id, { from: a.id, to: b.id, t0: a.t, t1: b.t, early: [pull[i], pull[i + 1]], out: a.out, into: b.into, before: a.into });
  });
  const gaps = found.map(({ off }, i) => {
    const least = Math.min(...[stops[i].out, stops[i + 1].into].flatMap((w) => (w ? [Math.hypot(...w)] : [])));
    if (off <= LIKE * least + LIKE_MORE * system.speed) return null;
    const near = AT_PASS * system.tick;
    const burned = burnedBetween(r, plan, [stops[i].t + near, stops[i + 1].t - near]);
    return burned > CORRECTION * system.speed ? `${NOT_ONE_ARC}: ${Math.round(burned).toLocaleString('en-US')} m/s was burned on the way` : `${NOT_ONE_ARC}: other bodies bent it on the way`;
  });
  return { seq: stops.map((s) => s.id), times: stops.map((s) => s.t), legs: found.map((l) => l.spec), capture: f.capture, headStart: pull, gaps };
}
