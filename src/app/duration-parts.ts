/**
 * The parts of a length of time as the duration field (duration-field.ts) shows it, `10d 04h 30m`: what a step of one
 * makes of it, what can be typed, and where it stops. Pure: no DOM.
 *
 * Lengths are seconds. A step moves the length itself, never the text: what the text leaves out stays as it was.
 */
import { parseDecimal } from './decimal';
import { parseDuration } from './dom';
import type { ShownPart } from './time-parts';
import { DAY } from './time';

export type DurationPart = 'day' | 'hour' | 'minute';
/** The smallest part shown. */
export type DurationPrecision = 'day' | 'minute';

export const DURATION_STEP: Record<DurationPart, string> = { day: '1 day', hour: '1 h', minute: '1 min' };
const SECONDS: Record<DurationPart, number> = { day: DAY, hour: 3600, minute: 60 };

/** `sign`: put before it, as ± for a range either way. */
export function showDuration(t: number, precision: DurationPrecision, sign = ''): { text: string; parts: ShownPart<DurationPart>[] } {
  let text = sign;
  const parts: ShownPart<DurationPart>[] = [];
  const put = (part: DurationPart, n: number, unit: string) => {
    const digits = part === 'day' ? String(n) : String(n).padStart(2, '0');
    if (parts.length) text += ' ';
    parts.push({ part, from: text.length, to: text.length + digits.length });
    text += digits + unit;
  };
  const n = Math.round(t / SECONDS[precision]); // (rounded first, so that it carries over)
  if (precision === 'day') put('day', n, 'd');
  else {
    put('day', Math.floor(n / 1440), 'd');
    put('hour', Math.floor(n / 60) % 24, 'h');
    put('minute', n % 60, 'm');
  }
  return { text, parts };
}

export const stepDuration = (t: number, part: DurationPart, n: number): number => t + n * SECONDS[part];

/** A typed length: a number alone is days, else what parseDuration reads. Null when it is none, or not more than zero. */
export function readDuration(text: string): number | null {
  const s = text.trim().replace(/^±\s*/, '');
  if (s === '') return null;
  const days = parseDecimal(s);
  const t = Number.isNaN(days) ? parseDuration(s) : days * DAY;
  return t !== null && Number.isFinite(t) && t > 0 ? t : null;
}

/** The least and the most a length can be, s. */
export type DurationLimits = readonly [number, number];

/**
 * Where a length set to t from `was` ends up, and which limit it stopped at, if it did. `dir`: the way of a step, 0:
 * set outright. A step of a length that is past a limit already (an old plan's) never takes it the other way.
 */
export function limitDuration(t: number, was: number, dir: number, [least, most]: DurationLimits): { t: number; stopped: 'least' | 'most' | null } {
  const to = Math.max(least, Math.min(most, t));
  return { t: (to - was) * dir < 0 ? was : to, stopped: to === t ? null : t < least ? 'least' : 'most' };
}

/** A length in words, for a limit: "12 days", "1 day 6 h", "1 min". */
export function durationWords(t: number): string {
  const n = Math.round(t / 60);
  const d = Math.floor(n / 1440), h = Math.floor(n / 60) % 24, m = n % 60;
  return [d && `${d} day${d === 1 ? '' : 's'}`, h && `${h} h`, m && `${m} min`].filter(Boolean).join(' ') || '0 min';
}
