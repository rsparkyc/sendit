import { describe, expect, it } from 'vitest';
import { calendarToTdb } from './time';
import { partAt, partIn, readTime, showTime, stepPart, toDate, type TimePart, type TimeView } from './time-parts';

const tdb = (y: number, mo: number, d: number, h = 0, mi = 0, s = 0) => calendarToTdb({ year: y, month: mo, day: d, hour: h, minute: mi, second: s });
const EP = tdb(2027, 1, 10, 12);
const MET: TimeView = { mode: 'met', met: true, precision: 'tenth' };
const UTC: TimeView = { mode: 'utc', met: true, precision: 'tenth' };
const TDB: TimeView = { mode: 'tdb', met: true, precision: 'second' };
const DATE: TimeView = { mode: 'met', met: false, precision: 'second' };
const DAYS: TimeView = { mode: 'met', met: false, precision: 'day' };
const text = (t: number, v: TimeView, ep = 0) => showTime(t, ep, v).text;
const at = (s: string, v: TimeView, ep = 0) => readTime(s, ep, v)!;

describe('what is shown', () => {
  it('each part stands where it says, on every clock', () => {
    const cut = (t: number, v: TimeView, ep = EP) => { const s = showTime(t, ep, v); return Object.fromEntries(s.parts.map((p) => [p.part, s.text.slice(p.from, p.to)])); };
    expect(cut(93784.53, MET)).toEqual({ day: '1', hour: '02', minute: '03', second: '04', tenth: '5' });
    expect(text(93784.53, MET, EP)).toBe('T+1d 02:03:04.5');
    expect(text(-600, MET, EP)).toBe('T−0d 00:10:00.0');
    expect(cut(0, TDB)).toEqual({ year: '2027', month: '01', day: '10', hour: '12', minute: '00', second: '00' });
    expect(cut(69.184, UTC)).toEqual({ year: '2027', month: '01', day: '10', hour: '12', minute: '00', second: '00', tenth: '0' });
    expect(text(EP, DAYS)).toBe('2027-01-10');
  });

  it('rounds with the carry', () => {
    expect(text(59.96, MET, EP)).toBe('T+0d 00:01:00.0');
    expect(text(86399.96, MET, EP)).toBe('T+1d 00:00:00.0');
    expect(text(-0.6, TDB, EP)).toBe('2027-01-10 11:59:59');
    expect(text(-0.04, { ...TDB, precision: 'tenth' }, EP)).toBe('2027-01-10 12:00:00.0');
  });

  it('says which clock: T+ only where it makes sense, TDB before 1972, UTC predicted past the leap second table', () => {
    const clock = (t: number, v: TimeView) => { const s = showTime(t, 0, v); return `${s.clock}${s.predicted ? ' predicted' : ''}`; };
    expect(clock(tdb(2020, 1, 1), MET)).toBe('met');
    expect(clock(tdb(2020, 1, 1), DATE)).toBe('utc');
    expect(clock(tdb(2040, 1, 1), DATE)).toBe('utc predicted');
    expect(text(tdb(2040, 1, 1), DATE)).not.toContain('*');
    expect(clock(tdb(1969, 7, 16), UTC)).toBe('tdb');
    expect(clock(tdb(2040, 1, 1), { ...DATE, mode: 'tdb' })).toBe('tdb');
  });

  it('what is shown reads back as itself, on every clock and through the years', () => {
    for (const v of [MET, UTC, TDB, DATE, { ...DATE, mode: 'tdb' as const }, DAYS]) {
      for (const t of [tdb(1955, 3, 4, 5, 6, 7), tdb(1999, 12, 31, 23, 59, 59), EP, tdb(2099, 2, 28, 1)]) {
        const s = text(t, v);
        expect(text(at(s, v), v), `${v.mode} ${v.precision}`).toBe(s);
      }
    }
  });
});

describe('picking', () => {
  it('the part under a place in the text, or the nearest', () => {
    const { parts } = showTime(0, EP, TDB); // 2027-01-10 12:00:00
    expect([0, 4, 6, 9, 12, 15, 19].map((k) => partAt(parts, k))).toEqual(['year', 'year', 'month', 'day', 'hour', 'minute', 'second']);
    expect(partAt(showTime(0, EP, MET).parts, 0)).toBe('day');
  });
  it('a part this clock does not show falls back to its largest', () => {
    expect(partIn(showTime(0, EP, MET).parts, 'month').part).toBe('day');
    expect(partIn(showTime(0, EP, UTC).parts, 'month').part).toBe('month');
  });
});

describe('stepping', () => {
  const step = (s: string, part: TimePart, n: number, v: TimeView = DATE) => text(stepPart(at(s, v), 0, v, part, n), v);

  it('carries over', () => {
    expect(step('2027-12-31 23:59:00', 'minute', 1)).toBe('2028-01-01 00:00:00');
    expect(step('2027-01-01 00:00:00', 'second', -1)).toBe('2026-12-31 23:59:59');
    expect(step('2028-02-28 12:00:00', 'day', 1)).toBe('2028-02-29 12:00:00');
    expect(step('2027-01-10 20:23:04', 'hour', 10)).toBe('2027-01-11 06:23:04');
    expect(text(stepPart(86399.5, EP, MET, 'tenth', 5), MET)).toBe('T+1d 00:00:00.0');
    expect(text(stepPart(-1800, EP, MET, 'hour', 1), MET)).toBe('T+0d 00:30:00.0');
  });

  it('months and years are the calendar’s, the day no later than the month’s last', () => {
    expect(step('2027-01-31 08:00:00', 'month', 1)).toBe('2027-02-28 08:00:00');
    expect(step('2028-01-31 08:00:00', 'month', 1)).toBe('2028-02-29 08:00:00');
    expect(step('2027-01-15 08:00:00', 'month', -2)).toBe('2026-11-15 08:00:00');
    expect(step('2027-10-15 08:00:00', 'month', 10)).toBe('2028-08-15 08:00:00');
    expect(step('2028-02-29 08:00:00', 'year', 1)).toBe('2029-02-28 08:00:00');
    expect(step('0005-06-01 00:00:00', 'year', -10)).toBe('0005-06-01 00:00:00'); // no such year: stays
  });

  it('keeps what is too fine to be shown', () => {
    const t = tdb(2027, 1, 10, 12, 0, 0.123456);
    for (const part of ['second', 'minute', 'hour', 'day', 'month', 'year'] as const) {
      for (const v of [DATE, TDB]) {
        const there = stepPart(t, 0, v, part, 1);
        expect(((there - t) % 1 + 1) % 1, `${part} ${v.mode}`).toBe(0);
        expect(stepPart(there, 0, v, part, -1)).toBe(t);
      }
    }
    expect(stepPart(3069.4837, EP, MET, 'minute', 1)).toBe(3069.4837 + 60);
    // A day field: the time of day.
    expect(stepPart(t, 0, DAYS, 'day', 3) - t).toBe(3 * 86400);
  });

  it('reads right across a leap second, and across 1972, where UTC begins', () => {
    expect(step('2016-12-31 12:00:00', 'day', 1)).toBe('2017-01-01 12:00:00');
    expect(step('2016-12-31 23:30:00', 'hour', 1)).toBe('2017-01-01 00:30:00');
    expect(at('2017-01-01 12:00:00', DATE) - at('2016-12-31 12:00:00', DATE)).toBeCloseTo(86401, 6);
    expect(step('1972-01-15 12:00:00', 'month', -1)).toBe('1971-12-15 12:00:00');
    expect(step('1971-12-15 12:00:00', 'month', 1)).toBe('1972-01-15 12:00:00');
    expect(step('2090-05-01 00:00:00', 'year', 1)).toBe('2091-05-01 00:00:00');
  });

  it('a day picked in the calendar keeps the time of day', () => {
    const t = at('2027-01-10 20:23:04', DATE);
    expect(text(toDate(t, 0, DATE, 2031, 7, 4), DATE)).toBe('2031-07-04 20:23:04');
    expect(toDate(t, 0, DATE, 2027, 1, 10)).toBe(t);
  });
});

describe('typing', () => {
  it('takes one digit where a part was typed over', () => {
    expect(text(at('2027-1-5 7:8:9', DATE), DATE)).toBe('2027-01-05 07:08:09');
    expect(at('T+0d 1:2:3.5', MET, EP)).toBe(3723.5);
  });
  it('T+ and durations only where T+ makes sense', () => {
    expect(readTime('3h 20m', EP, MET)).toBe(12000);
    expect(readTime('3h 20m', EP, UTC)).toBe(12000);
    expect(readTime('3h 20m', 0, DATE)).toBeNull();
    expect(readTime('2027', 0, DAYS)).toBeNull();
    expect(readTime('2027-02-30', 0, DAYS)).toBeNull();
  });
  it('a suffix goes over the clock shown; a field of days takes the day', () => {
    expect(readTime('2027-01-10 12:00:00 TDB', 0, DATE)).toBe(EP);
    expect(readTime('2027-01-10 17:45', 0, DAYS)).toBe(readTime('2027-01-10', 0, DAYS));
  });
});

describe('a time of day alone', () => {
  const CLOCK: TimeView = { mode: 'utc', met: false, precision: 'clock' };
  const H = 3600, step = (s: string, part: TimePart, n: number) => text(stepPart(at(s, CLOCK), 0, CLOCK, part, n), CLOCK);
  it('hours and minutes, the same on every clock of the app', () => {
    const s = showTime(10.5 * H, 0, CLOCK);
    expect(s).toEqual({ text: '10:30', parts: [{ part: 'hour', from: 0, to: 2 }, { part: 'minute', from: 3, to: 5 }], clock: 'local', predicted: false });
    for (const mode of ['met', 'tdb'] as const) expect(showTime(10.5 * H, 0, { ...CLOCK, mode, met: true })).toEqual(s);
    expect([text(0, CLOCK), text(24 * H, CLOCK), text(24 * H - 20, CLOCK), text(-H, CLOCK)]).toEqual(['00:00', '00:00', '00:00', '23:00']);
  });
  it('steps go round at midnight, the minutes carrying over', () => {
    expect([step('23:30', 'hour', 1), step('00:30', 'hour', -1), step('10:30', 'hour', 10), step('20:30', 'hour', 10)]).toEqual(['00:30', '23:30', '20:30', '06:30']);
    expect([step('10:59', 'minute', 1), step('23:55', 'minute', 10), step('00:00', 'minute', -1)]).toEqual(['11:00', '00:05', '23:59']);
    // What the text leaves out stays.
    expect(stepPart(10 * H + 12.25, 0, CLOCK, 'minute', 1)).toBe(10 * H + 72.25);
  });
  it('typed: an hour, or hours and minutes; nothing else', () => {
    expect(['10:30', ' 6:05 ', '6', '24:00', '0:00'].map((s) => at(s, CLOCK))).toEqual([10.5 * H, 6 * H + 300, 6 * H, 0, 0]);
    for (const s of ['', 'soon', '25:00', '24:01', '10:75', '10:3', '-1:00', '10:30:15', '2027-01-10 10:30', 'T+1h']) expect(at(s, CLOCK), s).toBeNull();
  });
});
