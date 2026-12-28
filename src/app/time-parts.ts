/**
 * The parts of a point in time as the time field (time-field.ts) shows it: where the day, the hour and so on stand in
 * its text, and what a step of one of them makes of the time. Pure: no DOM.
 *
 * Times are seconds after `ep` (TDB s from J2000), as in timefmt.ts. A step moves the time itself, never the text: what
 * the text leaves out (a fraction of a second, the time of day behind a date) stays as it was.
 *
 * With precision `clock` it is a time of day on no date, s after midnight: it goes round at midnight, and `ep` and the
 * app's clock have no part in it.
 */
import { clockLabel, DAY, formatCalendar, moveLabel, splitLabel, tdbToCalendar, utcIsPredicted, type Calendar } from './time';
import { dateScale, dayLabel, dayStart, parseTime, type TimeMode } from './timefmt';

export type TimePart = 'year' | 'month' | 'day' | 'hour' | 'minute' | 'second' | 'tenth';
/** The smallest part shown; `clock`: a time of day alone, to the minute. */
export type Precision = 'day' | 'second' | 'tenth' | 'clock';

/** How a field shows its time: `met`: as T+ in that mode; else always a calendar date. */
export interface TimeView {
  mode: TimeMode;
  met: boolean;
  precision: Precision;
}

export interface ShownPart<P extends string = TimePart> {
  part: P;
  from: number;
  to: number;
}

export interface ShownTime {
  text: string;
  parts: readonly ShownPart[];
  /** The clock it is read on: TDB in place of UTC before 1972; `local`: a time of day, on whatever clock the field is about. */
  clock: TimeMode | 'local';
  /** UTC beyond the leap seconds known today. */
  predicted: boolean;
}

export const PART_STEP: Record<TimePart, string> = { year: '1 year', month: '1 month', day: '1 day', hour: '1 h', minute: '1 min', second: '1 s', tenth: '0.1 s' };
const SECONDS = { day: DAY, hour: 3600, minute: 60, second: 1, tenth: 0.1 } as const;
/** Years a date is stepped within: four digits. */
const YEARS = [1, 9999] as const;

const ofDay = (t: number): number => ((t % DAY) + DAY) % DAY;
const isMet = (v: TimeView): boolean => v.met && v.mode === 'met';

export function showTime(t: number, ep: number, v: TimeView): ShownTime {
  let text = '';
  const parts: ShownPart[] = [];
  const put = (part: TimePart, digits: string, before = '') => {
    text += before;
    parts.push({ part, from: text.length, to: text.length + digits.length });
    text += digits;
  };
  const two = (n: number) => String(n).padStart(2, '0');
  const tenths = v.precision === 'tenth';
  if (v.precision === 'clock') {
    const m = Math.round(ofDay(t) / 60) % 1440;
    put('hour', two(Math.floor(m / 60)));
    put('minute', two(m % 60), ':');
    return { text, parts, clock: 'local', predicted: false };
  }
  if (isMet(v)) {
    const n = Math.round(Math.abs(t) * (tenths ? 10 : 1));
    const s = tenths ? Math.floor(n / 10) : n;
    // The day always, unlike elsewhere: it is there to be picked.
    put('day', String(Math.floor(s / DAY)), t < 0 && n > 0 ? 'T−' : 'T+');
    put('hour', two(Math.floor(s / 3600) % 24), 'd ');
    put('minute', two(Math.floor(s / 60) % 60), ':');
    put('second', two(s % 60), ':');
    if (tenths) put('tenth', String(n % 10), '.');
    return { text, parts, clock: 'met', predicted: false };
  }
  const { label, scale } = clockLabel(ep + t, dateScale(v.mode));
  const { calendar, fraction } = v.precision === 'day' ? { calendar: tdbToCalendar(dayLabel(ep + t, v.mode)), fraction: '' } : splitLabel(label, tenths ? 1 : 0);
  const [y, m, d, h, min, s] = /^(-?\d+)-(\d+)-(\d+) (\d+):(\d+):(\d+)$/.exec(formatCalendar(calendar))!.slice(1);
  put('year', y);
  put('month', m, '-');
  put('day', d, '-');
  if (v.precision !== 'day') {
    put('hour', h, ' ');
    put('minute', min, ':');
    put('second', s, ':');
    if (tenths) put('tenth', fraction, '.');
  }
  return { text, parts, clock: scale, predicted: scale === 'utc' && utcIsPredicted(ep + t) };
}

/** The part at (or nearest to) a place in the text. */
export function partAt<P extends string>(parts: readonly ShownPart<P>[], at: number): P {
  const away = (p: ShownPart<P>) => Math.max(p.from - at, at - p.to, 0);
  return parts.reduce((a, b) => (away(b) < away(a) ? b : a)).part;
}

/** The part picked, or the largest one there is when this clock does not show it (T+ has no months). */
export const partIn = <P extends string>(parts: readonly ShownPart<P>[], picked: P): ShownPart<P> => parts.find((p) => p.part === picked) ?? parts[0];

/** t with `n` more of one part, carried over: by the clock shown, months and years by the calendar. */
export function stepPart(t: number, ep: number, v: TimeView, part: TimePart, n: number): number {
  if (v.precision === 'clock') return ofDay(t + n * (part === 'hour' ? 3600 : 60));
  if (part === 'year' || part === 'month') {
    const c = shownDate(t, ep, v);
    const months = c.year * 12 + c.month - 1 + n * (part === 'year' ? 12 : 1);
    const year = Math.floor(months / 12);
    return year < YEARS[0] || year > YEARS[1] ? t : toDate(t, ep, v, year, months - year * 12 + 1, c.day);
  }
  const seconds = n * SECONDS[part];
  return isMet(v) ? t + seconds : moveLabel(ep + t, dateScale(v.mode), seconds) - ep;
}

/** The calendar date t is shown on. */
export function shownDate(t: number, ep: number, v: TimeView): Calendar {
  if (v.precision === 'day') return tdbToCalendar(dayLabel(ep + t, v.mode));
  return splitLabel(clockLabel(ep + t, dateScale(v.mode)).label, v.precision === 'tenth' ? 1 : 0).calendar;
}

const dayNumber = (year: number, month: number, day: number): number => {
  const d = new Date(0);
  return d.setUTCFullYear(year, month - 1, day) / 864e5;
};
export const daysInMonth = (year: number, month: number): number => dayNumber(year, month + 1, 1) - dayNumber(year, month, 1);

/** t moved to another date at the same time of day; a day past the month's end is its last. */
export function toDate(t: number, ep: number, v: TimeView, year: number, month: number, day: number): number {
  const c = shownDate(t, ep, v);
  const days = dayNumber(year, month, Math.min(day, daysInMonth(year, month))) - dayNumber(c.year, c.month, c.day);
  return days === 0 ? t : moveLabel(ep + t, dateScale(v.mode), days * DAY) - ep;
}

/** A typed or pasted time, or null when it is none that this field takes. A field for days takes the day of it. */
export function readTime(text: string, ep: number, v: TimeView): number | null {
  if (v.precision === 'clock') {
    const m = /^(\d{1,2})(?::(\d{2}))?$/.exec(text.trim()), t = m ? 3600 * Number(m[1]) + 60 * Number(m[2] ?? 0) : NaN;
    return t <= DAY && Number(m![2] ?? 0) < 60 ? ofDay(t) : null; // (24:00 is midnight too)
  }
  if (!v.met && !/\d-\d{1,2}-\d/.test(text)) return null; // (a duration is no date)
  const t = parseTime(text, v.mode, ep);
  return t !== null && v.precision === 'day' ? dayStart(ep + t, v.mode) - ep : t;
}

/** What can be typed, for the tooltip and for what could not be read. */
export const examples = (v: TimeView): string =>
  v.precision === 'clock' ? '“10:30” or “22:15”' :
  v.precision === 'day' ? '“2027-01-10”' : `“2027-01-10 12:30:00”${v.met ? ', “T+1d 02:03:04.5”, “3h 20m” or seconds' : ''}`;
