import { describe, expect, it } from 'vitest';
import { dateTicks, dayStep, nearestSample, ticksThatFit } from './porkchop-view';
import { calendarToTdb, DAY } from './time';

const at = (year: number, month: number, day: number) => calendarToTdb({ year, month, day, hour: 0, minute: 0, second: 0 });
const labels = (a: number, b: number) => dateTicks(a, b).map((k) => k.label);

describe('date ticks', () => {
  it('months over a season, the first with its year', () => {
    expect(labels(at(2026, 8, 30), at(2027, 2, 3))).toEqual(['Sep 2026', 'Oct', 'Nov', 'Dec', 'Jan 2027', 'Feb']);
  });

  it('days when zoomed in: always a few, in range, never two at once around the end of a month', () => {
    expect(labels(at(2026, 11, 8) + 7200, at(2026, 11, 12) + 7200)).toEqual(['Nov 9, 2026', 'Nov 10', 'Nov 11', 'Nov 12']);
    for (const span of [4, 6, 9, 13, 20, 34, 50, 74]) {
      for (let d = 0; d < 370; d += 23) {
        const t0 = at(2027, 1, 1) + d * DAY + 1234;
        const ticks = dateTicks(t0, t0 + span * DAY);
        expect(ticks.length).toBeGreaterThanOrEqual(2);
        expect(ticks.length).toBeLessThanOrEqual(9);
        expect(ticks[0].t).toBeGreaterThanOrEqual(t0);
        expect(ticks.at(-1)!.t).toBeLessThanOrEqual(t0 + span * DAY);
        const gaps = ticks.slice(1).map((k, i) => k.t - ticks[i].t);
        expect(Math.max(...gaps) / Math.min(...gaps)).toBeLessThan(2.3);
      }
    }
  });

  it('at most seven labels on an axis in days', () => {
    expect(dayStep(440)).toBe(100);
    for (const span of [21, 63, 500, 4000]) expect(span / dayStep(span)).toBeLessThanOrEqual(7);
  });

  it('whole years when zoomed far out', () => {
    expect(labels(at(2026, 5, 1), at(2034, 2, 1))).toEqual(['2027', '2028', '2029', '2030', '2031', '2032', '2033', '2034']);
    expect(labels(at(1951, 1, 2), at(2099, 1, 1)).length).toBeLessThanOrEqual(9);
  });

  it('labels that would touch are left out, those with a year last', () => {
    const ticks = dateTicks(at(2026, 8, 30), at(2027, 2, 3));
    const x = (t: number) => ((t - at(2026, 8, 30)) / DAY) * 0.8;
    const kept = ticksThatFit(ticks, x, (l) => 6 * l.length, -30, 200).map((k) => k.label);
    expect(kept).toContain('Sep 2026');
    expect(kept).toContain('Jan 2027');
    expect(kept.length).toBeLessThan(ticks.length);
  });
});

describe('the sample under the pointer', () => {
  it('each sample owns half a step on both sides; beyond that there is none', () => {
    const ts = Float64Array.from([100, 110, 120, 130]);
    expect([94.9, 95.1, 104.9, 105.1, 120, 134.9, 135, 135.1].map((t) => nearestSample(ts, t))).toEqual([-1, 0, 0, 1, 2, 3, 3, -1].map((i) => (i === 0 ? expect.closeTo(0) : i)));
  });
});
