/**
 * One convention for every POINT in time the UI shows (as units.ts is for
 * distances): mission elapsed time (T+ from liftoff, or from the plan epoch
 * for a free-orbit start; negative before it), or an absolute calendar time
 * in UTC (derived from TDB with the leap-second table; a prediction beyond
 * it, which only tooltips say: predictedNote; not defined before 1972, where
 * TDB is shown) or in TDB (what the simulation uses). Chosen in Settings or by tapping the status-bar clock,
 * persisted with the view settings. Durations (burn length, periods, time to
 * an event, limits) are not points in time and never go through here.
 *
 * Times are mission seconds (s after the plan epoch). The epoch is the
 * current plan's, registered by main.ts.
 */
import { formatMet, parseDuration } from './dom';
import { calendarToTdb, clockLabel, DAY, formatCalendar, labelTime, parseCalendar, splitLabel, tdbToCalendar, utcIsPredicted, type DateScale } from './time';

export type TimeMode = 'met' | 'utc' | 'tdb';
let mode: TimeMode = 'met';
let epoch = 0;
const listeners = new Set<() => void>();

export const timeMode = (): TimeMode => mode;
export function setTimeMode(m: TimeMode): void {
  if (m === mode) return;
  mode = m;
  for (const l of listeners) l();
}
export function onTimeMode(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}
/** The plan epoch (TDB s from J2000) mission times are measured from. */
export function setTimeEpoch(e: number): void {
  epoch = e;
}
export const timeEpoch = (): number => epoch;

/** The mode a click on any time switches to: MET and UTC toggle (TDB, chosen in Settings, goes back to MET). */
export const nextTimeMode = (m: TimeMode): TimeMode => (m === 'met' ? 'utc' : 'met');
export const TIME_MODE_LABEL: Record<TimeMode, string> = { met: 'MET', utc: 'UTC', tdb: 'TDB' };

function absolute(tMission: number, m: 'utc' | 'tdb', seconds: boolean, ep: number, decimals = 0): string {
  // Rounded to the shown precision (so 59.96 s does not show as :59 of the previous minute), on the clock shown.
  const t = ep + tMission;
  const { label, scale } = clockLabel(t, m);
  const { calendar, fraction } = splitLabel(label, decimals);
  return `${formatCalendar(calendar, seconds)}${fraction ? `.${fraction}` : ''} ${scale === 'tdb' ? 'TDB' : 'UTC'}`;
}

/** The clock for what is always a calendar date (liftoff, planner dates): UTC, or TDB in TDB mode. */
export const dateScale = (m: TimeMode = mode): DateScale => (m === 'tdb' ? 'tdb' : 'utc');

/**
 * Days. A day of the planner is its midnight on the clock dates are shown in (dateScale), and midnight UTC and
 * midnight TDB are 69 s apart (42 s in 1972; it grows by the leap seconds to come). So a time this close to the next
 * midnight, s, counts as that day: a stored midnight reads as the same day on either clock.
 */
export const DAY_SLACK = 120;

/** The first second of the day t falls on, as label seconds on the clock of mode m. */
export function dayLabel(t: number, m: TimeMode = mode): number {
  return Math.floor((clockLabel(t, dateScale(m)).label + DAY_SLACK - DAY / 2) / DAY) * DAY + DAY / 2;
}

/** The day t falls on: "2027-01-10". */
export const fmtDay = (t: number, m: TimeMode = mode): string => (Number.isFinite(t) ? formatCalendar(tdbToCalendar(dayLabel(t, m)), false).replace(/ .*/, '') : '—');

/** The midnight that begins the day t falls on. */
export const dayStart = (t: number, m: TimeMode = mode): number => labelTime(dayLabel(t, m), dateScale(m));

/** The midnight that begins a calendar day (a month past 12 or a day past the month's end run on). */
export const dayAt = (year: number, month: number, day: number, m: TimeMode = mode): number => labelTime(calendarToTdb({ year, month, day, hour: 0, minute: 0, second: 0 }), dateScale(m));

/** A point in time (mission seconds) in the current mode. `decimals` applies to MET. */
export function fmtTime(tMission: number, decimals = 0, m: TimeMode = mode, ep = epoch): string {
  if (!Number.isFinite(tMission)) return '—';
  return m === 'met' ? formatMet(tMission, decimals) : absolute(tMission, m, true, ep, decimals);
}

/** The same point in the other form (MET when absolute is shown, UTC (or TDB) when MET is shown): for a tooltip or a second line. */
export function otherTime(tMission: number, m: TimeMode = mode, ep = epoch): string {
  if (!Number.isFinite(tMission)) return '';
  return m === 'met' ? absolute(tMission, 'utc', true, ep) : `${formatMet(tMission, 0)} MET`;
}

/**
 * A planner date (absolute time, TDB s from J2000): the transfer planner works
 * in calendar dates, so it stays absolute in every mode (UTC, or TDB in TDB
 * mode; minute precision), with the mission elapsed time alongside when a
 * plan epoch is set: "2027-01-10 12:34 UTC · T+3d 04:05:06".
 */
export function plannerDate(tAbs: number, withMet = true, m: TimeMode = mode, ep = epoch): string {
  if (!Number.isFinite(tAbs)) return '—';
  const abs = absolute(tAbs - ep, m === 'tdb' ? 'tdb' : 'utc', false, ep);
  return withMet && ep !== 0 ? `${abs} · ${formatMet(tAbs - ep, 0)}` : abs;
}

/** What a tooltip says of a UTC beyond the leap seconds known today. */
export const PREDICTED_UTC = 'UTC this far ahead is a prediction: leap seconds not announced yet could shift it by a second or more';

/** That sentence, to end the tooltip of a time shown in UTC there or in the tooltip itself (in every mode but TDB); '' when that UTC is certain. */
export function predictedNote(tMission: number, m: TimeMode = mode, ep = epoch): string {
  return m !== 'tdb' && utcIsPredicted(ep + tMission) ? `. ${PREDICTED_UTC}` : '';
}

/** The tooltip of a clickable time: the other form, what a click does, and whether its UTC is a prediction. */
export function timeTip(tMission: number, m: TimeMode = mode, ep = epoch): string {
  const o = otherTime(tMission, m, ep);
  return `${o ? `${o} · ` : ''}click to show times as ${TIME_MODE_LABEL[nextTimeMode(m)]}${predictedNote(tMission, m, ep)}`;
}

/** Both, for a title: "T+00:34:00 · 2027-01-10 12:34:00 UTC". */
export function bothTimes(tMission: number, ep = epoch): string {
  return `${formatMet(tMission, 0)} · ${absolute(tMission, 'utc', true, ep)}`;
}

/** A time typed by the player, in either form: a calendar date (as suffixed, else on the clock dates are shown in: dateScale) or a MET / duration. Returns mission seconds or null. */
export function parseTime(text: string, m: TimeMode = mode, ep = epoch): number | null {
  const s = text.trim().replace(/\*$/, ''); // (a predicted UTC was once shown as "UTC*": a copy of one still reads)
  const suffix = /\b(UTC|TDB)\s*$/i.exec(s)?.[1].toLowerCase() as DateScale | undefined;
  const c = parseCalendar(s.replace(/\s*(UTC|TDB)\s*$/i, ''));
  if (c) return labelTime(calendarToTdb(c), suffix ?? dateScale(m)) - ep;
  return parseDuration(s);
}

/** A timeline axis label at mission time t for a tick step (s): MET as before, absolute as a short clock or date. */
export function axisTime(tMission: number, step: number, metLabel: (t: number, step: number) => string, m: TimeMode = mode, ep = epoch): string {
  if (m === 'met') return metLabel(tMission, step);
  const full = fmtTime(tMission, 0, m, ep);
  // "YYYY-MM-DD HH:MM:SS UTC": a date for day steps, the clock otherwise.
  return step >= 86400 ? full.slice(5, 10) : step >= 60 ? full.slice(11, 16) : full.slice(11, 19);
}
