import { describe, expect, it } from 'vitest';
import { durationWords, limitDuration, readDuration, showDuration, stepDuration } from './duration-parts';
import { partAt } from './time-parts';

const DAY = 86400;
const text = (t: number) => showDuration(t, 'minute').text;

describe('what is shown', () => {
  it('a length, each part where it says', () => {
    const { text: s, parts } = showDuration(10 * DAY + 4 * 3600 + 30 * 60, 'minute');
    expect(s).toBe('10d 04h 30m');
    expect(parts.map((p) => [p.part, s.slice(p.from, p.to)])).toEqual([['day', '10'], ['hour', '04'], ['minute', '30']]);
    expect([0, 2, 5, 9, 11].map((k) => partAt(parts, k))).toEqual(['day', 'day', 'hour', 'minute', 'minute']);
  });
  it('whole days, with the sign of a range either way', () => {
    const { text: s, parts } = showDuration(60 * DAY, 'day', '± ');
    expect(s).toBe('± 60d');
    expect(parts.map((p) => s.slice(p.from, p.to))).toEqual(['60']);
  });
  it('rounds with the carry', () => {
    expect(text(DAY - 20)).toBe('1d 00h 00m');
    expect(text(3599.9)).toBe('0d 01h 00m');
    expect(text(80)).toBe('0d 00h 01m');
  });
  it('reads back as itself', () => {
    for (const t of [60, 3600, DAY, 6.5 * DAY, 1461 * DAY + 60]) expect(readDuration(text(t))).toBe(t);
    expect(readDuration('± 60d')).toBe(60 * DAY);
  });
});

describe('stepping', () => {
  it('carries over, and keeps what is too fine to be shown', () => {
    expect(text(stepDuration(DAY - 60, 'minute', 1))).toBe('1d 00h 00m');
    expect(text(stepDuration(DAY, 'hour', -10))).toBe('0d 14h 00m');
    const odd = 3 * DAY + 12.25;
    for (const [part, s] of [['minute', 60], ['hour', 3600], ['day', DAY]] as const) {
      expect(stepDuration(odd, part, 1)).toBe(odd + s);
      expect(stepDuration(stepDuration(odd, part, 10), part, -10)).toBe(odd);
    }
  });
});

describe('typing', () => {
  it('a number alone is days, to the bit what the number box made of it', () => {
    for (const v of [3, 3.5, 0.1, 5.37, 730, 0.0001]) expect(readDuration(String(v))).toBe(v * DAY);
    expect(readDuration('3,5')).toBe(3.5 * DAY);
  });
  it('what parseDuration reads', () => {
    expect(readDuration('2d 4h')).toBe(2 * DAY + 4 * 3600);
    expect(readDuration('36h')).toBe(1.5 * DAY);
    expect(readDuration('01:30:00')).toBe(5400);
    expect(readDuration('10d 6h 00m')).toBe(10 * DAY + 6 * 3600);
  });
  it('nothing that is no length, or not more than zero', () => {
    for (const s of ['', ' ', 'soon', '0', '-3', '−3', '0d 00h 00m', '2027-01-10', 'Infinity', '1e999']) expect(readDuration(s), s).toBeNull();
  });
});

describe('limits', () => {
  const L = [60, 6 * DAY] as const;
  it('stops there and says which', () => {
    expect(limitDuration(5 * DAY, DAY, 0, L)).toEqual({ t: 5 * DAY, stopped: null });
    expect(limitDuration(6 * DAY, 5 * DAY, 1, L)).toEqual({ t: 6 * DAY, stopped: null });
    expect(limitDuration(7 * DAY, 5.5 * DAY, 1, L)).toEqual({ t: 6 * DAY, stopped: 'most' });
    expect(limitDuration(-DAY, 3600, -1, L)).toEqual({ t: 60, stopped: 'least' });
    expect(limitDuration(30, DAY, 0, L)).toEqual({ t: 60, stopped: 'least' });
  });
  it('a step from past a limit never goes the other way', () => {
    expect(limitDuration(11 * DAY, 10 * DAY, 1, L)).toEqual({ t: 10 * DAY, stopped: 'most' });
    expect(limitDuration(9 * DAY, 10 * DAY, -1, L)).toEqual({ t: 6 * DAY, stopped: 'most' });
    expect(limitDuration(-30, 30, -1, L)).toEqual({ t: 30, stopped: 'least' });
    expect(limitDuration(90, 30, 1, L)).toEqual({ t: 90, stopped: null });
  });
  it('in words', () => {
    expect([60, 12 * DAY, DAY + 6 * 3600].map(durationWords)).toEqual(['1 min', '12 days', '1 day 6 h']);
  });
});
