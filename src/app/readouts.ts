/**
 * Every number the app can show about the flight, in one list: its name, its
 * group and how it is read from the state. "My readouts" (readouts-ui.ts) lets
 * the player pick from it, and the Orbit window's rows are taken from it, so a
 * number is worked out and worded in one place. A new feature adds its numbers
 * here, not a panel of its own.
 *
 * A readout only reads: the orbit at the cursor is what the Orbit panel has
 * worked out already (orbit-ui.ts), the flight is the replay's.
 */
import { bestEstimate } from './ahead';
import { bodyName, offText, PASS_NUMBERS, passPairs, passShown, type PassPair } from './profile-view';
import { burnsIgnited, nextIgnition, nowMet } from './flight';
import { missionById } from './missions';
import type { MissionPlan } from './mission-layer';
import { burnLabel } from './node-names';
import { budget, dvMagnitude, nodePrecision, type NodeInfo } from './nodes';
import { fmtAngle, fmtDays, fmtDv, fmtDvFine, fmtMass, fmtSpeed } from './numfmt';
import type { OrbitAtCursor } from './orbit-ui';
import { isNone, type Comparison, type None, type TargetNow, type Value } from './target';
import { driftText, slowOverGround } from './over-ground';
import { BODIES, bodyIndex } from './physics';
import type { AppState, ReplayView } from './store';
import { fmtTime, otherTime } from './timefmt';
import { distanceRow, fromCenter } from './units';
import type { Readout as FrameReadout } from './hud';

export interface ReadoutSource {
  s: AppState;
  /** The orbit at the time cursor; null: no flight there. */
  orbit: OrbitAtCursor | null;
  /** How the orbit compares with the target's; null: no target is set. */
  target: TargetNow | null;
  /** The focused body and the spacecraft in the frame in view, as last drawn. */
  frame: readonly FrameReadout[];
  /** Burn i's Δv along its axes as the burn editor shows them; null while not known. */
  shownDv(i: number): readonly number[] | null;
}

export const GROUPS = ['Orbit', 'At the cursor', 'Target', 'Selected burn', 'Planned pass', 'Vehicle', 'Mission', 'Focused body'] as const;
export type ReadoutGroup = (typeof GROUPS)[number];

export interface ReadoutDef {
  id: string;
  name: string;
  group: ReadoutGroup;
  /** Its value now, with its unit; null: there is none (no burn selected, no flight at the cursor...). */
  value(x: ReadoutSource): string | null;
  /** A time in the form the time display is not set to, on purpose (e2e/times.e2e.ts). */
  otherTime?: true;
  /** The value is a problem: shown in the warning color. */
  bad?(x: ReadoutSource): boolean;
}

export const kmRadius = (m: number) => `${(m / 1000).toLocaleString('en-US', { maximumFractionDigits: 1, minimumFractionDigits: 1 })} km`;
export const metersPerSecond = (v: number) => `${v.toLocaleString('en-US', { maximumFractionDigits: 1, minimumFractionDigits: 1 })} m/s`;
/** "2d 03h 04m" or "03:04:05". */
export const span = (s: number) => {
  if (!Number.isFinite(s)) return '—';
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60), x = Math.floor(s % 60);
  return d > 0 ? `${d}d ${String(h).padStart(2, '0')}h ${String(m).padStart(2, '0')}m` : `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}`;
};
const deg = (d: number) => `${d.toFixed(3)}°`;

/** The spacecraft's own propellant left at the end of the flight (never a lower stage's), and the Δv that is worth on engine 1. */
export function spacecraftLeft(r: ReplayView): { propellant: number; deltaV: number } {
  const sc = r.plan.spacecraft;
  const top = r.result.stages[r.plan.lowerStages?.length ?? 0];
  const propellant = top ? top.propellantLeft : sc.wetMass - sc.dryMass - r.result.propellantUsed;
  return { propellant, deltaV: sc.engines[0].isp * 9.80665 * Math.log((sc.dryMass + Math.max(0, propellant)) / sc.dryMass) };
}

/** The plan's budget, worked out once per plan however many readouts ask. */
let budgetOf: { plan: MissionPlan; b: ReturnType<typeof budget> } | null = null;
const plannedBudget = (plan: MissionPlan) => (budgetOf?.plan === plan ? budgetOf : (budgetOf = { plan, b: budget(plan) })).b;

/** The flight, while it is the current plan's and whole; during a drag only the plan is known. */
const flown = (s: AppState): ReplayView | null => { const r = bestEstimate(s); return r && r.plan === s.plan && r.preview === null ? r : null; };
const left = (s: AppState) => { const r = flown(s); return r ? spacecraftLeft(r) : { propellant: s.plan.spacecraft.wetMass - s.plan.spacecraft.dryMass - plannedBudget(s.plan).propellant, deltaV: plannedBudget(s.plan).remaining }; };
const isShort = (s: AppState) => plannedBudget(s.plan).nodes.some((n) => n.short);
const burn = (x: ReadoutSource): { n: NodeInfo; i: number } | null => {
  const i = x.s.selectedNode;
  const n = i === null ? undefined : plannedBudget(x.s.plan).nodes[i];
  return n && i !== null ? { n, i } : null;
};

type Of<T> = (v: T, x: ReadoutSource) => string | null;
const orbit = (id: string, name: string, f: Of<OrbitAtCursor>, bad?: (v: OrbitAtCursor) => boolean, group: ReadoutGroup = 'Orbit'): ReadoutDef =>
  ({ id, name, group, value: (x) => x.orbit && f(x.orbit, x), ...(bad ? { bad: (x: ReadoutSource) => !!x.orbit && bad(x.orbit) } : {}) });
const cursor = (id: string, name: string, f: Of<OrbitAtCursor>) => orbit(id, name, f, undefined, 'At the cursor');
const node = (id: string, name: string, f: Of<{ n: NodeInfo; i: number }>, bad?: (x: ReadoutSource) => boolean): ReadoutDef =>
  ({ id, name, group: 'Selected burn', value: (x) => { const b = burn(x); return b && f(b, x); }, ...(bad ? { bad } : {}) });
const of = (group: ReadoutGroup, id: string, name: string, f: Of<AppState>, bad?: (x: ReadoutSource) => boolean): ReadoutDef =>
  ({ id, name, group, value: (x) => f(x.s, x), ...(bad ? { bad } : {}) });
/** A pass of the flight as planned (profile.ts): the one picked, else the next. */
const planned = (id: string, name: string, f: (p: PassPair) => string | null, bad?: (p: PassPair) => boolean): ReadoutDef => {
  const at = ({ s }: ReadoutSource) => { const i = passShown(s); return i === null ? undefined : passPairs(s)[i]; };
  return { id, name, group: 'Planned pass', value: (x) => { const p = at(x); return p ? f(p) : null; }, ...(bad ? { bad: (x: ReadoutSource) => { const p = at(x); return !!p && bad(p); } } : {}) };
};
/** One of its numbers, as planned and as expected now: `pp-<k>` and `pn-<k>`. */
const plannedAndNow = (k: keyof typeof PASS_NUMBERS, name: string): ReadoutDef[] => [
  planned(`pp-${k}`, `${name}, planned`, (p) => PASS_NUMBERS[k](p.planned)),
  planned(`pn-${k}`, `${name}, expected now`, (p) => p.now && PASS_NUMBERS[k](p.now)),
];
const axis = (k: number): Of<{ i: number }> => (b, x) => { const dv = x.shownDv(b.i); return dv && metersPerSecond(dv[k]); };
const refRadius = (id: string) => BODIES.find((b) => b.id === id)?.refRadius ?? 0;
const focus = (k: 'distance' | 'speed'): Of<AppState> => (s, x) => {
  const r = s.focus >= 0 ? x.frame.find((f) => f.title === BODIES[s.focus].name) : undefined;
  if (!r || !Number.isFinite(r[k])) return null;
  return k === 'speed' ? metersPerSecond(r.speed) : r.relativeId ? fromCenter(r.distance, r.relativeId) : `${distanceRow(r.distance, null, r.relativeTo)[1]} from the barycenter`;
};
/** A readout about the target; where it has no meaning it says why. */
const target = (id: string, name: string, f: (x: TargetNow) => string | None): ReadoutDef =>
  ({ id, name, group: 'Target', value: ({ target: x }) => { const v = x && f(x); return isNone(v) ? `— (${v.none})` : v; } });
const than = (v: Value, f: (v: number) => string): string | None => (isNone(v) ? v : f(v));
const versus = (id: string, name: string, f: (x: Comparison) => string | None) => target(id, name, ({ now }) => (isNone(now) ? now : f(now)));
/** A period's difference, to 0.1 s where it is small: that is what makes satellites drift apart. */
const periodOff = (d: number) => (Math.abs(d) < 0.05 ? 'the same' : `${Math.abs(d) < 100 ? `${Math.abs(d).toFixed(1)} s` : span(Math.abs(d))} ${d > 0 ? 'longer' : 'shorter'}`);
/** How far from the target: from a body as every distance to it is given, from a craft as it is, to 1 m close by. */
const apart = (d: number, x: TargetNow) => (bodyIndex(x.target.id) >= 0 ? fromCenter(d, x.target.id) : d < 1e4 ? `${Math.round(d).toLocaleString('en-US')} m` : distanceRow(d, null, '')[1]);
const pass = (p: { in: number; distance: number } | None, x: TargetNow) => (isNone(p) ? p : `in ${span(p.in)} · ${apart(p.distance, x)}`);

export const READOUTS: readonly ReadoutDef[] = [
  orbit('ap', 'Apoapsis', ({ o, body }) => (o.bound ? fromCenter(o.ra, body) : 'none (escape)')),
  orbit('pe', 'Periapsis', ({ o, body }) => fromCenter(o.rp, body), ({ o, body }) => o.rp < refRadius(body)),
  orbit('inc', 'Inclination', ({ o }) => deg(o.incDeg)),
  orbit('period', 'Period', ({ o }) => (o.bound ? span(o.period) : '— (not bound)')),
  orbit('gdrift', 'Drift over the ground', ({ over }) => (over && slowOverGround(over) ? driftText(over.dayDeg) : null)),
  orbit('ecc', 'Eccentricity', ({ o }) => o.e.toFixed(6)),
  orbit('sma', 'Semi-major axis', ({ o }) => `${kmRadius(o.a)} radius${o.bound ? '' : ' (hyperbolic)'}`),
  orbit('lan', 'Longitude of ascending node', ({ o }) => (o.raanDeg === null ? 'undefined (equatorial)' : deg(o.raanDeg))),
  orbit('argpe', 'Argument of periapsis', ({ o }) => (o.argPeDeg === null ? 'undefined (circular)' : deg(o.argPeDeg))),
  orbit('anomaly', 'True anomaly', ({ o }) => deg(o.trueAnomalyDeg)),
  orbit('toperi', 'Time to periapsis', ({ o }) => span(o.toPeriapsis)),
  orbit('toapo', 'Time to apoapsis', ({ o }) => (o.bound ? span(o.toApoapsis) : null)),
  orbit('vinf', 'Hyperbolic excess speed', ({ o }) => (o.bound ? null : metersPerSecond(o.vInf))),
  orbit('c3', 'C3', ({ o }) => (o.bound ? null : `${o.c3.toFixed(3)} km²/s²`)),
  cursor('body', 'Orbit about', (c) => c.name),
  cursor('distance', 'Distance', (c) => fromCenter(c.o.r, c.body)),
  cursor('speed', 'Speed', ({ o }) => metersPerSecond(o.speed)),
  cursor('vspeed', 'Vertical speed', ({ o }) => metersPerSecond(o.vr)),
  cursor('fpa', 'Flight-path angle', ({ o }) => `${o.fpaDeg.toFixed(2)}°`),
  cursor('latlon', 'Latitude, longitude', ({ latLon }) => latLon && `${deg(latLon.latDeg)}, ${deg(latLon.lonDeg)}`),
  of('At the cursor', 'tcursor', 'Time at the cursor', (s) => fmtTime(s.t - s.plan.epoch, 0)),
  { ...of('At the cursor', 'tdate', 'Time at the cursor, other form', (s) => otherTime(s.t - s.plan.epoch)), otherTime: true },
  target('tname', 'Target', (x) => x.target.name),
  { id: 'tslot', name: 'Targeted slot', group: 'Target', value: ({ target: x }) => { const s = x?.target.slots; return s ? (s.phasing ? 'the phasing orbit' : `${s.slot} of ${s.ships}`) : null; } },
  { id: 'tdrop', name: 'From the phasing orbit into a slot', group: 'Target', value: ({ target: x }) => { const dv = x?.target.slots?.dv; return typeof dv === 'number' ? `${fmtSpeed(dv)} a ship` : null; } },
  target('tstart', 'Relative inclination at launch', (x) => than(x.start.offset, fmtAngle)),
  versus('tinc', 'Relative inclination', (c) => than(c.incDeg, fmtAngle)),
  versus('tperiod', 'Period against the target', (c) => than(c.periodDiff, periodOff)),
  target('tdist', 'Distance to the target', (x) => (isNone(x.now) ? x.now : apart(x.now.distance, x))),
  versus('tspeed', 'Speed relative to the target', (c) => fmtSpeed(c.speed)),
  versus('tclosing', 'Closing speed', (c) => (c.closing < 0 ? `${fmtSpeed(-c.closing)} moving apart` : fmtSpeed(c.closing))),
  versus('tphase', 'Phase angle', (c) => than(c.phaseDeg, (d) => `${fmtAngle(Math.abs(d), 1)} ${d < 0 ? 'behind you' : 'ahead of you'}`)),
  target('tan', "Time to the target plane's ascending node", (x) => than(x.toAN, (t) => `in ${span(t)}`)),
  target('tdn', "Time to the target plane's descending node", (x) => than(x.toDN, (t) => `in ${span(t)}`)),
  target('tnext', 'Next pass of the target', (x) => pass(x.next, x)),
  target('tclosest', 'Closest pass of the target ahead', (x) => pass(x.closest, x)),
  node('burn', 'Burn', ({ i }, { s }) => burnLabel(s.nodeNames, i)),
  node('bdv', 'Burn Δv', ({ n }) => fmtDvFine(dvMagnitude(n.node.dv)), (x) => !!burn(x)?.n.short),
  node('bpro', 'Prograde', axis(0)),
  node('bnorm', 'Normal', axis(1)),
  node('brad', 'Radial out', axis(2)),
  node('btime', 'Burn at', ({ n }) => fmtTime(n.burn.start, 0)),
  node('bdur', 'Burn time', ({ n }) => `${n.burn.duration.toFixed(1)} s`),
  node('berr', 'Execution error (1σ)', ({ n }, { s }) => `±${nodePrecision(s.plan, n).total.toPrecision(2)} m/s`),
  node('bprop', 'Burn propellant', ({ n }) => fmtMass(n.m0 - n.m1)),
  planned('pp-body', 'Planned pass of', (p) => bodyName(p.planned.body)),
  planned('pp-off', 'Expected pass against the planned one', offText, (p) => !p.off?.onPlan),
  ...plannedAndNow('alt', 'Closest approach'),
  ...plannedAndNow('side', 'Pass side'),
  ...plannedAndNow('time', 'Time of the pass'),
  ...plannedAndNow('vinf', 'Incoming excess speed'),
  of('Vehicle', 'dvleft', 'Δv left at end', (s) => fmtDv(left(s).deltaV), (x) => isShort(x.s)),
  of('Vehicle', 'dvused', 'Δv used', (s) => { const r = flown(s); return r && fmtDv(r.result.totalDeltaV); }),
  of('Vehicle', 'propleft', 'Propellant left', (s) => fmtMass(left(s).propellant)),
  orbit('mass', 'Mass at the cursor', (c) => fmtMass(c.mass), undefined, 'Vehicle'),
  orbit('stage', 'Stage at the cursor', (c) => c.stage && `${c.stage.tag} ${c.stage.name}`, undefined, 'Vehicle'),
  of('Mission', 'mission', 'Mission', (s) => missionById(s.missionId)?.title ?? null),
  of('Mission', 'now', 'Now', (s) => fmtTime(nowMet(s), 0)),
  of('Mission', 'nextburn', 'Next burn in', (s) => { const t = nextIgnition(s.plan); return t === null ? null : span(t - nowMet(s)); }),
  of('Mission', 'burnsleft', 'Burns to fire', (s) => String(s.plan.burns.length - burnsIgnited(s.plan))),
  of('Mission', 'goals', 'Objectives met', (s) => { const o = flown(s)?.evaluation?.objectives; return o?.length ? `${o.filter((q) => q.ok).length} of ${o.length}` : null; }),
  of('Mission', 'score', 'Score if flown as planned', (s) => { const e = flown(s)?.evaluation; return e?.success ? (e.keys?.score ?? e.score).toLocaleString('en-US') : null; }),
  of('Mission', 'length', 'Flight length', (s) => fmtDays(s.plan.duration, 2)),
  of('Focused body', 'fdist', 'Distance in the frame', focus('distance')),
  of('Focused body', 'fspeed', 'Speed in the frame', focus('speed')),
];

const byId = new Map(READOUTS.map((r) => [r.id, r]));
export const readout = (id: string): ReadoutDef => byId.get(id)!;

export const DEFAULT_PICKS: readonly string[] = ['ap', 'pe', 'inc', 'period', 'dvleft'];

/** The saved choice, in the player's order: known readouts, once each. Nothing (readable) saved: the default. An empty choice is a choice. */
export function parsePicks(v: unknown): string[] {
  if (!Array.isArray(v)) return [...DEFAULT_PICKS];
  return [...new Set(v.filter((x): x is string => typeof x === 'string' && byId.has(x)))];
}

/** The readouts whose name or group has every word of `text`, by group, in the list's order. */
export function searchReadouts(text: string): { group: ReadoutGroup; items: ReadoutDef[] }[] {
  const words = text.toLowerCase().replace(/delta-?v/g, 'δv').split(/\s+/).filter(Boolean);
  return GROUPS.map((group) => ({ group, items: READOUTS.filter((r) => r.group === group && words.every((w) => `${r.name} ${group}`.toLowerCase().includes(w))) })).filter((g) => g.items.length > 0);
}
