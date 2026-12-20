/** What tracking knows, in words (issue #206): the clock bar's line, and the range of a closest approach. Pure. */
import { bestEstimate, positionSpread } from './ahead';
import { burnsIgnited, flightOver, nowMet } from './flight';
import { burnLabel } from './node-names';
import type { AppState } from './store';
import { KNOWN, allKnown, knownAt, openShare } from './tracking';

export const TRACKING_HINT =
  'How a burn really went is not known at once. The craft is tracked from Earth, and as game time passes the estimate closes in on where it really is: within hours near Earth, days far out. ' +
  'Looking ahead tells you nothing more; only playing on does. Correct early for little fuel but with a rough picture, or wait until you know.';

/** A distance to two figures: "850 m", "4.2 km", "1.3 million km". */
export function roughDistance(m: number): string {
  if (m < 950) return `${Number(m.toPrecision(2))} m`;
  const km = Number((m / 1e3).toPrecision(2));
  return km >= 1e6 ? `${Number((km / 1e6).toPrecision(2))} million km` : `${km.toLocaleString('en-US')} km`;
}

/** Game time to go, rounded: "40 min", "7 h", "12 d". */
function about(s: number): string {
  if (s < 5400) return `${Math.max(5, Math.round(s / 300) * 5)} min`;
  return s < 2 * 86400 ? `${Math.round(s / 3600)} h` : `${Math.round(s / 86400)} d`;
}

/** The state of tracking: '' when every flown burn is known (or none has been flown). */
export function trackingText(s: Pick<AppState, 'plan' | 'now' | 'replay' | 'spread' | 'nodeNames'>): string {
  const r = bestEstimate(s);
  const t = r?.tracking;
  if (!r || !t || r.plan !== s.plan || allKnown(t) || flightOver(s, r)) return '';
  const k = burnsIgnited(s.plan) - 1;
  const now = nowMet(s);
  const open = t.levels.flatMap((l, i) => (l === KNOWN ? [] : [i]));
  const b = s.plan.burns[k];
  if (b && now < b.start + b.duration) return `${burnLabel(s.nodeNames, k)} is firing.`;
  const what = open.length === 1 ? burnLabel(s.nodeNames, open[0]) : `${open.length} burns`;
  const off = positionSpread(s.spread, s.plan.epoch + now);
  const size = off ? ` position within ${roughDistance(off)},` : '';
  const left = Math.round(100 * Math.max(...open.map((i) => openShare(t.levels[i]))));
  const at = knownAt(t);
  return `Tracking ${what}:${size} ${left}% of the error still open${at !== null && at > now ? `, known in about ${about(at - now)}` : ''}.`;
}

/** " ±120 km" for a closest approach at altitude `alt` that may end up anywhere in the range; '' when it is as good as known. */
export function spreadText(range: { lo: number; hi: number } | null, alt: number): string {
  if (!range) return '';
  const d = Math.max(range.hi - alt, alt - range.lo);
  if (!(d >= 50)) return '';
  return ` ±${roughDistance(d)}${range.lo <= 0 && alt > 0 ? ' (may hit)' : ''}`;
}
