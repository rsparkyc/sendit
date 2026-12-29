/** What tracking knows, in words (issue #206): the clock bar's line, and the range of a closest approach. Pure. */
import { bestEstimate, positionSpread } from './ahead';
import { burnsIgnited, flightOver, nowMet } from './flight';
import { burnLabel } from './node-names';
import type { AppState } from './store';
import { KNOWN, allKnown, openShare } from './tracking';

export const TRACKING_HINT =
  'How a burn really went is not known at once. The craft is tracked from Earth, and as game time passes the estimate closes in on where it really is: within an hour or two near Earth, hours at the Moon, days between the planets. ' +
  'Looking ahead tells you nothing more; only playing on does. Correct early for little fuel but with a rough picture, or wait until you know.';

/** A distance to two figures: "850 m", "4.2 km", "1.3 million km". */
export function roughDistance(m: number): string {
  if (m < 1) return '0 m';
  if (m < 950) return `${Number(m.toPrecision(2))} m`;
  const km = Number((m / 1e3).toPrecision(2));
  return km >= 1e6 ? `${Number((km / 1e6).toPrecision(2))} million km` : `${km.toLocaleString('en-US')} km`;
}

/** Game time to go, rounded: "40 min", "7 h", "12 d". */
export function about(s: number): string {
  if (s < 600) return `${Math.max(1, Math.ceil(s / 60))} min`;
  if (s < 5400) return `${Math.round(s / 300) * 5} min`;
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
  const size = off ? ` ±${roughDistance(off)} now,` : '';
  const left = Math.round(100 * Math.max(...open.map((i) => openShare(t.levels[i]))));
  const at = t.knownAt;
  return `Tracking ${what}:${size} ${left}% of the error left${at !== null && at > now ? `, known in about ${about(at - now)}` : ''}`;
}

/** What a ± after a distance means, for its tooltip. */
export const SPREAD_HINT = 'The ± is how far off this can be: 19 of 20 flights end up within it. It comes from burn errors, those flown that tracking has not found out yet and those of the burns ahead.';

/** " ±120 km" for a closest approach at altitude `alt` (ahead.ts spreadOf); '' when it is as good as known. */
export function spreadText(off: { within: number; hit: number } | null, alt: number): string {
  if (!off || !(off.within >= 50)) return '';
  return ` ±${roughDistance(off.within)}${off.hit >= 0.01 && alt > 0 ? ' (may hit)' : ''}`;
}
