import { describe, expect, it } from 'vitest';
import { bothTimes, dayAt, dayStart, fmtDay, fmtTime, nextTimeMode, otherTime, parseTime, plannerDate, PREDICTED_UTC, predictedNote, timeTip } from './timefmt';
import { calendarToTdb, DAY } from './time';

const EP = calendarToTdb({ year: 2027, month: 1, day: 10, hour: 12, minute: 0, second: 0 });

describe('time display convention', () => {
  it('MET: round trip including negative times', () => {
    for (const t of [0, 3069.5, -600, 86400 * 3 + 3723]) {
      const s = fmtTime(t, 1, 'met', EP);
      expect(parseTime(s, 'met', EP)).toBeCloseTo(t, 6);
    }
    expect(fmtTime(-600, 0, 'met', EP)).toBe('T−00:10:00');
  });

  it('UTC: labeled, 69.184 s behind TDB in 2027, round trip (and typed MET still works)', () => {
    const s = fmtTime(3600, 0, 'utc', EP);
    expect(s).toMatch(/^2027-01-10 12:58:5\d UTC$/);
    expect(Math.abs(parseTime(s, 'utc', EP)! - 3600)).toBeLessThan(1);
    expect(parseTime(fmtTime(3600.25, 2, 'utc', EP), 'utc', EP)).toBeCloseTo(3600.25, 1); // shown to the hundredth
    expect(parseTime('T+01:00:00', 'utc', EP)).toBe(3600);
    expect(parseTime('2027-01-10 13:00:00 TDB', 'utc', EP)).toBeCloseTo(3600, 6);
  });

  it('TDB: what the simulation uses; a free-orbit start counts from its own epoch', () => {
    const freeEpoch = EP + 12345.5;
    expect(fmtTime(0, 0, 'tdb', freeEpoch)).toBe('2027-01-10 15:25:46 TDB'); // rounded to the second shown
    expect(parseTime('2027-01-10 15:25:45', 'tdb', freeEpoch)).toBeCloseTo(-0.5, 6);
    expect(parseTime(fmtTime(-7200, 1, 'tdb', freeEpoch), 'tdb', freeEpoch)).toBeCloseTo(-7200, 6);
  });

  it('a typed date without a suffix is on the clock dates are shown in: UTC in MET mode too', () => {
    const utc = parseTime('2027-01-10 13:00:00 UTC', 'met', EP)!;
    expect(parseTime('2027-01-10 13:00:00', 'met', EP)).toBe(utc);
    expect(parseTime('2027-01-10 13:00:00', 'tdb', EP)).toBe(3600);
    expect(utc - 3600).toBeCloseTo(69.184, 6);
    expect(fmtTime(utc, 0, 'utc', EP)).toBe('2027-01-10 13:00:00 UTC'); // to the second typed
    expect(parseTime('2027-01-10 13:00:00 UTC*', 'met', EP)).toBe(utc); // as it was once shown
    // Before 1972 there is no UTC to mean.
    expect(fmtTime(parseTime('1969-07-16 13:32:00', 'utc', EP)!, 0, 'utc', EP)).toBe('1969-07-16 13:32:00 TDB');
  });

  it('the other form is always available', () => {
    expect(otherTime(60, 'met', EP)).toMatch(/UTC/);
    expect(otherTime(60, 'utc', EP)).toBe('T+00:01:00 MET');
    expect(bothTimes(60, EP)).toMatch(/^T\+00:01:00 · 2027-01-10/);
  });
});

describe('days', () => {
  it('a midnight of either clock is the same day on both', () => {
    for (const [y, m, d, s] of [[2027, 3, 1, '2027-03-01'], [1960, 1, 31, '1960-01-31'], [2098, 12, 31, '2098-12-31'], [1972, 1, 1, '1972-01-01']] as const) {
      for (const made of ['utc', 'tdb'] as const) for (const shown of ['met', 'utc', 'tdb'] as const) expect(fmtDay(dayAt(y, m, d, made), shown), `${s} ${made} ${shown}`).toBe(s);
      expect(dayStart(dayAt(y, m, d, 'utc'), 'utc')).toBe(dayAt(y, m, d, 'utc'));
    }
  });
  it('a day is 24 hours of it', () => {
    const t = dayAt(2027, 3, 1, 'utc');
    expect(fmtDay(t + DAY - 600, 'utc')).toBe('2027-03-01');
    expect(dayStart(t + DAY - 600, 'utc')).toBe(t);
    expect(fmtDay(t - 600, 'utc')).toBe('2027-02-28');
  });
});

describe('clickable time (toggle MET/UTC)', () => {
  it('a click toggles MET and UTC; TDB goes back to MET', () => {
    expect(nextTimeMode('met')).toBe('utc');
    expect(nextTimeMode('utc')).toBe('met');
    expect(nextTimeMode('tdb')).toBe('met');
  });
  it('the tooltip shows the other form and what a click does', () => {
    expect(timeTip(60, 'met', EP)).toMatch(/^2027-01-10 \d\d:\d\d:\d\d UTC · click to show times as UTC$/);
    expect(timeTip(60, 'utc', EP)).toBe('T+00:01:00 MET · click to show times as MET');
    expect(timeTip(-3600, 'utc', EP)).toBe('T−01:00:00 MET · click to show times as MET');
    expect(timeTip(86400 * 2 + 5, 'tdb', EP)).toMatch(/^T\+2d 00:00:05 MET|^T\+48:00:05 MET/);
  });
  it('a UTC past the leap seconds known today looks the same; only the tooltip says that it is a prediction', () => {
    const at = (y: number, mo: number, d: number) => dayAt(y, mo, d, 'utc') - EP;
    const known = at(2027, 6, 30), predicted = at(2027, 7, 2);
    for (const [t, day] of [[known, '2027-06-30'], [predicted, '2027-07-02']] as const) {
      expect(fmtTime(t, 0, 'utc', EP)).toBe(`${day} 00:00:00 UTC`);
      expect(otherTime(t, 'met', EP)).toBe(`${day} 00:00:00 UTC`);
      for (const s of [bothTimes(t, EP), plannerDate(t + EP, true, 'met', EP), timeTip(t, 'met', EP), timeTip(t, 'utc', EP)]) expect(s).not.toContain('*');
    }
    for (const m of ['met', 'utc'] as const) {
      expect(timeTip(known, m, EP)).not.toContain('prediction');
      expect(timeTip(predicted, m, EP)).toMatch(/click to show times as (UTC|MET)\. UTC this far ahead is a prediction/);
      expect(predictedNote(known, m, EP)).toBe('');
      expect(predictedNote(predicted, m, EP)).toBe(`. ${PREDICTED_UTC}`);
    }
    // No UTC in it: nothing to say.
    expect(timeTip(predicted, 'tdb', EP)).not.toContain('prediction');
  });
});
