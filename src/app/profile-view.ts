/** The flight as planned against the flight as now expected, pass by pass, in words. Pure; the map, the readouts and Correct course all say it from here. */
import { bestEstimate } from './ahead';
import { nowT } from './flight';
import type { TrajectoryEvent } from './mission-layer';
import { fmtAngle, fmtSpeed } from './numfmt';
import { BODIES } from './physics';
import { expectedPasses, passesOff, passOff, type Pass, type PassOff } from './profile';
import type { AppState, ReplayView } from './store';
import { fmtTime, plannerDate, timeEpoch, timeMode } from './timefmt';
import { comesBy, noticedTime, samePass } from './pass-scale';
import { about, roughDistance } from './tracking-view';
import { fromSurface } from './units';

export interface PassPair {
  planned: Pass;
  /** Where the flight is expected to pass instead; null: it does not come by any more. */
  now: Pass | null;
  off: PassOff | null;
}

type Shown = Pick<AppState, 'planned' | 'replay' | 'plan' | 'now' | 'selectedPass'>;
const NONE: readonly PassPair[] = [];
let made: { planned: AppState['planned']; r: ReplayView; pairs: readonly PassPair[] } | null = null;

/** Every planned pass with the one expected in its place. While an edit is being dragged, those of the flight before it. */
export function passPairs(s: Shown): readonly PassPair[] {
  const r = bestEstimate(s as AppState);
  if (!s.planned || !r) return NONE;
  if (made?.planned === s.planned && (made.r === r || r.preview !== null)) return made.pairs;
  const now = expectedPasses(s.planned.passes, r.result.events);
  const off = passesOff(s.planned.passes, now);
  made = { planned: s.planned, r, pairs: s.planned.passes.map((planned, i) => ({ planned, now: now[i], off: off[i] })) };
  return made.pairs;
}

let live: { planned: AppState['planned']; r: ReplayView; pairs: readonly PassPair[] } | null = null;

/** The same, but following an edit while it is being dragged: for what stands beside the ship as drawn at that moment. */
export function livePairs(s: Shown): readonly PassPair[] {
  const r = bestEstimate(s as AppState);
  if (!s.planned || !r || r.preview === null) return passPairs(s);
  if (live?.planned === s.planned && live.r === r) return live.pairs;
  const now = expectedPasses(s.planned.passes, r.result.events);
  live = { planned: s.planned, r, pairs: s.planned.passes.map((planned, i) => ({ planned, now: now[i], off: now[i] && passOff(planned, now[i]!) })) };
  return live.pairs;
}

/** The planned pass the numbers are about: the one picked, else the next ahead of now, else the last. Null: none. */
export function passShown(s: Shown): number | null {
  const n = s.planned?.passes.length ?? 0;
  if (!n) return null;
  if (s.selectedPass !== null && s.selectedPass < n) return s.selectedPass;
  const t = nowT(s);
  const i = s.planned!.passes.findIndex((p) => p.t > t);
  return i < 0 ? n - 1 : i;
}

export const bodyName = (id: string): string => BODIES.find((b) => b.id === id)?.name ?? id;

/** A pass's time, to the minute, on the clock shown. */
export const passTime = (t: number): string => (timeMode() === 'met' ? fmtTime(t - timeEpoch(), 0) : plannerDate(t, false));

export const passHeight = (p: Pass): string => (p.impact && p.altitude < 1000 ? 'hits the surface' : fromSurface(p.altitude, p.body));

/** The same, for the shadows of the body (body-shadows.ts). */
export const passLate = (p: PassPair): string | null => timeOff(p);

/** "9 h early"; null when it is too little to matter at that body. (An arrival into orbit has its burn, and the moons after it, to be in time for.) */
function timeOff(p: PassPair): string | null {
  const t = p.off?.t ?? 0;
  return Math.abs(t) < (p.planned.leaves === 'stays' ? 60 : noticedTime(p.planned.body)) ? null : `${about(Math.abs(t))} ${t < 0 ? 'early' : 'late'}`;
}

/** Where it goes instead, after a pass as aimed: "leaves 240 m/s off plan". */
function astrayText(p: PassPair, cost: number | null): string {
  if (cost === null) return p.planned.leaves === 'stays' ? 'flies on, off plan' : 'stays in orbit, off plan';
  return p.planned.leaves === 'stays' ? 'off plan' : `leaves ${Number(cost.toPrecision(2)).toLocaleString('en-US')} m/s off plan`;
}

/** "531,000 km off plan", "9 h early, leaves 240 m/s off plan", "on plan", or that it does not come by. */
export function offText(p: PassPair): string {
  if (!p.off) return `no pass of ${bodyName(p.planned.body)} any more`;
  if (p.off.astray) return [timeOff(p), astrayText(p, p.off.astray.cost)].filter((x) => x).join(', ');
  return p.off.onPlan ? 'on plan' : `${roughDistance(p.off.apart)} off plan`;
}

// ---------------------------------------------------------------------------
// The planned ship: where the flight as planned is at the time cursor (profile-map.ts)

/**
 * The pass that the ship is on its way through at t, planned or as expected now; null between passes. The time a pass is early
 * or late means something for the ship only there: on the way from one to the next, how far apart the two are does.
 */
export function passAround(pairs: readonly PassPair[], t: number): number | null {
  let best = -1, least = Infinity;
  pairs.forEach(({ planned, now }, i) => {
    // As long as it takes to come from where a ship starts to come by the body.
    const reach = Math.min(comesBy(planned.body) / Math.max(1, planned.vinf ?? planned.speed), samePass(planned.body) / 8);
    const a = Math.min(planned.t, now?.t ?? planned.t), z = Math.max(planned.t, now?.t ?? planned.t);
    const out = Math.max(a - t, t - z, 0), d = Math.abs(t - planned.t);
    if (out <= reach && d < least) { best = i; least = d; }
  });
  return best < 0 ? null : best;
}

/** From here (a cosine) on the way from one ship to the other is along the flight: ahead or behind. Else it is to the side. */
const ALONG = 0.8;

/**
 * How far the ship is from the planned one: "410,000 km behind", or "away" where neither ahead nor behind is true, and next to a
 * pass how early or late it is there: the pass's own number, never another. `to`: from the ship to the planned one, m; `v`: the
 * ship's velocity, relative to the body of the pass; `pair`: that pass (null: between passes). `named`: the pass is named already.
 */
export function shipOff(to: ArrayLike<number>, v: ArrayLike<number>, pair: PassPair | null, named = false): string {
  const d = Math.hypot(to[0], to[1], to[2]), speed = Math.hypot(v[0], v[1], v[2]);
  const along = d > 0 && speed > 0 ? (to[0] * v[0] + to[1] * v[1] + to[2] * v[2]) / (d * speed) : 0;
  const time = pair && timeOff(pair);
  // (Past the body the flight turns: what the pass's time says goes.)
  const said = Math.abs(along) >= ALONG && pair && (!time || along > 0 === pair.off!.t > 0);
  const far = `${roughDistance(d)} ${said ? (along > 0 ? 'behind' : 'ahead') : 'away'}`;
  return time ? `${far}, ${time}${named ? '' : ` at ${bodyName(pair.planned.body)}`}` : far;
}

/** Whether the planned ship is at its pass at t, as near as matters. */
export const atPass = (p: PassPair, t: number): boolean => Math.abs(t - p.planned.t) < Math.min(600, noticedTime(p.planned.body));

/** The planned ship's label. `off`: shipOff, null when there is no telling. */
export const shipLabel = (off: string | null): string => (off === null ? 'Planned ship' : `Planned ship · yours is ${off}`);
/** Of a planned pass's ring while the planned ship is on it. */
export const shipAtPassLabel = (p: Pass, off: string): string => `Planned ${bodyName(p.body)} pass · your ship is ${off}`;

export const EXPLAIN_SHIP = 'Where the ship would be at the time of the cursor had everything gone as planned. The line leads to where yours is at the same moment. Click a planned pass’s ring to look at the time of that pass.';

/** The mark of the planned pass on the map. */
export const plannedLabel = (p: Pass): string => `Planned ${bodyName(p.body)} pass: ${passHeight(p)}, ${passTime(p.t)}`;

/** The label of the expected pass; `range`: the ± on its height (tracking-view.ts spreadText). */
export const nowLabel = (p: PassPair & { now: Pass }, range: string): string => `${bodyName(p.now.body)} pass now: ${passHeight(p.now)}${range} · ${offText(p)}`;

/** What the event `ev` of the flight is expected in place of; null: nothing planned. */
export function pairOf(pairs: readonly PassPair[], ev: TrajectoryEvent): (PassPair & { now: Pass }) | null {
  return pairs.find((p): p is PassPair & { now: Pass } => !!p.now && p.now.t === ev.t && p.now.body === ev.body) ?? null;
}

export function explainPass(p: PassPair): string {
  const b = bodyName(p.planned.body);
  if (!p.now || !p.off) return `The flight as planned passes ${b} here. As things stand now it does not come by ${b} around that time.`;
  if (p.off.astray) return `The flight as planned passes ${b} here. As things stand now it passes as high and on the same side, but goes elsewhere from there: ${offText(p)}.`;
  return p.off.onPlan ? `The flight as planned passes ${b} here, and it is on target.`
    : `The flight as planned passes ${b} here. As things stand now it passes ${roughDistance(p.off.apart)} from this point.`;
}

/** The numbers of a pass and how they are said (readouts.ts). */
export const PASS_NUMBERS = {
  alt: (p: Pass) => passHeight(p),
  side: (p: Pass) => (p.theta === null ? null : fmtAngle(p.theta, 1)),
  time: (p: Pass) => passTime(p.t),
  vinf: (p: Pass) => (p.vinf === null ? null : fmtSpeed(p.vinf)),
} as const;
