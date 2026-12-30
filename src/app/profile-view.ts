/** The flight as planned against the flight as now expected, pass by pass, in words. Pure; the map, the readouts and Correct course all say it from here. */
import { bestEstimate } from './ahead';
import { nowT } from './flight';
import type { TrajectoryEvent } from './mission-layer';
import { fmtAngle, fmtSpeed } from './numfmt';
import { BODIES } from './physics';
import { expectedPasses, passesOff, type Pass, type PassOff } from './profile';
import type { AppState, ReplayView } from './store';
import { fmtTime, plannerDate, timeEpoch, timeMode } from './timefmt';
import { noticedTime } from './pass-scale';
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
