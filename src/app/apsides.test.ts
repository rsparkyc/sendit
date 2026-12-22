import { describe, expect, it } from 'vitest';
import { ALL_UP_TO, chooseApsides, NONE_FROM, type Apsis, type BurnTimes } from './apsides';

/** Revolutions of `period` from t0 to t1: a periapsis at the start of each, an apoapsis half way. */
function revs(t0: number, t1: number, period: number, from = 0): Apsis[] {
  const out: Apsis[] = [];
  for (let t = t0, k = 0; t < t1; t += period / 2, k++) out.push({ index: from + k, t, kind: k % 2 ? 'apoapsis' : 'periapsis' });
  return out;
}
const marked = (c: { why: Map<number, string> }, ...w: string[]) => [...c.why].filter(([, x]) => !w.length || w.includes(x)).map(([i]) => i).sort((a, b) => a - b);
const DAY = 86400;

describe('chooseApsides (#234)', () => {
  const low = revs(1000, 6 * DAY, 5400);

  it('marks the next two on a low orbit with no burns, and nothing else', () => {
    const c = chooseApsides({ apsides: low, burns: [], cursor: 2000, selected: null, count: low.length });
    expect(marked(c)).toEqual([1, 2]);
  });

  it('marks every one of a flight with few events, as before', () => {
    const few = revs(1000, DAY, 5400);
    expect(marked(chooseApsides({ apsides: few, burns: [], cursor: 0, selected: null, count: ALL_UP_TO })).length).toBe(few.length);
  });

  it('inside a burn, marks the orbit after it and not the apsis passed under thrust', () => {
    const burn: BurnTimes = { start: 1200, end: 1900, planned: true };
    const apsides: Apsis[] = [{ index: 0, t: 1500, kind: 'periapsis' }, ...revs(5000, 6 * DAY, 8000, 1)];
    for (const cursor of [1200, 1400, 1899]) {
      const c = chooseApsides({ apsides, burns: [burn], cursor, selected: null, count: 200 });
      expect(marked(c, 'next')).toEqual([1, 2]);
      expect(c.why.has(0)).toBe(false);
    }
    expect(marked(chooseApsides({ apsides, burns: [burn], cursor: 1400, selected: 0, count: 200 }), 'edited')).toEqual([1, 2]);
  });

  it('marks the first two after each planned burn wherever the cursor is; after a flown one only while it is selected', () => {
    const burns: BurnTimes[] = [{ start: 20_000, end: 20_600, planned: false }, { start: 90_000, end: 90_500, planned: true }];
    const at = (selected: number | null) => chooseApsides({ apsides: low, burns, cursor: 300_000, selected, count: low.length });
    const after = (t: number) => [low.find((a) => a.kind === 'periapsis' && a.t > t)!.index, low.find((a) => a.kind === 'apoapsis' && a.t > t)!.index].sort((a, b) => a - b);
    expect(marked(at(null), 'after')).toEqual(after(90_500));
    expect(marked(at(0), 'edited')).toEqual(after(20_600));
    expect(marked(at(0)).length).toBe(6);
  });

  it('past the last ones keeps the last of this orbit, but not of one before a burn', () => {
    const last = low.slice(-2).map((a) => a.index);
    expect(marked(chooseApsides({ apsides: low, burns: [], cursor: 6 * DAY, selected: null, count: low.length }))).toEqual(last);
    // An escape: no apoapsis or periapsis after the burn.
    const burns = [{ start: 6 * DAY, end: 6 * DAY + 300, planned: true }];
    expect(marked(chooseApsides({ apsides: low, burns, cursor: 7 * DAY, selected: 0, count: low.length }))).toEqual([]);
  });

  it('keeps the selected and the locked ones, and takes only the main body\'s', () => {
    expect(marked(chooseApsides({ apsides: low, burns: [], cursor: 0, selected: null, count: low.length, pinned: [77, 9999] }), 'pinned')).toEqual([77]);
    const c = chooseApsides({ apsides: low, burns: [], cursor: 0, selected: null, count: low.length, main: (a) => a.index >= 10 });
    expect(marked(c)).toEqual([10, 11]);
  });

  it('changes by a few at a time, at the end of the flight, as the number of events grows', () => {
    let before: number[] | null = null;
    for (let count = 30; count < 80; count++) {
      const c = marked(chooseApsides({ apsides: low.slice(0, count), burns: [], cursor: 0, selected: null, count }));
      expect(c.slice(0, 2)).toEqual([0, 1]);
      if (before) expect(Math.abs(c.length - before.length)).toBeLessThanOrEqual(3);
      if (count >= NONE_FROM) expect(c).toEqual([0, 1]);
      before = c;
    }
  });

  it('says for which cursors the choice holds', () => {
    const burns: BurnTimes[] = [{ start: 40_000, end: 40_700, planned: true }];
    const of = (cursor: number) => chooseApsides({ apsides: low, burns, cursor, selected: null, count: low.length });
    for (let t = 0; t < 100_000; t += 137) {
      const c = of(t);
      expect(c.from <= t && t < c.to).toBe(true);
      for (const u of [c.from, (Math.max(c.from, 0) + c.to) / 2, c.to - 1e-3]) if (u > -Infinity) expect(marked(of(u))).toEqual(marked(c));
    }
  });
});
