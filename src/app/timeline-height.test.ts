import { afterEach, describe, expect, it, vi } from 'vitest';
import { keepHeight, markRows, mostHeight, packRows, parseHeight, readHeight, USUAL } from './timeline-height';

const at = (...x: number[]) => x.map((v) => ({ x: v }));
const shown = (g: ReturnType<typeof packRows<{ x: number }>>) => g.map(({ row, marks }) => [row, ...marks.map((m) => m.x)]);

describe('the height', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is at most a quarter of the browser window, and never less than the usual one', () => {
    expect(mostHeight(900)).toBe(225);
    expect(mostHeight(100)).toBe(USUAL);
  });

  it('is the usual one where nothing sensible was kept', () => {
    for (const kept of [null, '', 'x', 'NaN', 'Infinity', '-5', '0', '41', '{"h":90}']) expect(parseHeight(kept), String(kept)).toBe(USUAL);
    expect(parseHeight('120')).toBe(120);
  });

  it('is kept as one number, and forgotten at the usual one; without storage nothing breaks', () => {
    const kept = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v), removeItem: (k: string) => kept.delete(k) });
    keepHeight(120.4);
    expect([...kept.values()]).toEqual(['120']);
    expect(readHeight()).toBe(120);
    keepHeight(USUAL);
    expect(kept.size).toBe(0);
    const no = () => { throw new Error('denied'); };
    vi.stubGlobal('localStorage', { getItem: no, setItem: no, removeItem: no });
    keepHeight(120);
    expect(readHeight()).toBe(USUAL);
  });
});

describe('the rows', () => {
  it('at the usual height are one, with the marks as large as ever', () => {
    const { burn, mark, rows, foot } = markRows(USUAL);
    expect([burn, mark, rows, foot(0)]).toEqual([8, 8, 1, 0]);
  });

  it('at any height hold marks that grow and never shrink, clear of the burns, of each other and of the line above', () => {
    for (const burns of [true, false]) for (let h = USUAL, was = markRows(h, burns); h <= 400; h++) {
      const now = markRows(h, burns), { burn, mark, rows, foot } = now;
      expect(Math.min(burn - was.burn, mark - was.mark, rows - was.rows), `${h} px`).toBeGreaterThanOrEqual(0);
      if (rows > 1) expect(foot(1)).toBeGreaterThan(burn + 2);
      for (let r = 2; r < rows; r++) expect(foot(r) - foot(r - 1)).toBeGreaterThan(mark);
      expect(foot(rows - 1) + mark, `${h} px`).toBeLessThanOrEqual(h - 34 + 1e-9);
      was = now;
    }
    expect(markRows(225).rows).toBeGreaterThan(5);
    expect(markRows(225, false).rows).toBeGreaterThan(markRows(225).rows);
  });
});

describe('packing', () => {
  it('in one row merges what is closer than 5 px, whatever the order', () => {
    expect(shown(packRows(at(10, 12, 40, 13, 45), 1, 10))).toEqual([[0, 10, 12, 13], [0, 40], [0, 45]]);
  });

  it('spreads close marks over the rows, the lowest with room first', () => {
    expect(shown(packRows(at(10, 12, 13, 22, 40), 3, 10))).toEqual([[0, 10], [1, 12], [2, 13], [0, 22], [0, 40]]);
  });

  it('merges only what no row has room for', () => {
    expect(shown(packRows(at(10, 11, 12, 13), 2, 10))).toEqual([[0, 10, 12], [1, 11, 13]]);
    expect(shown(packRows(at(10, 11, 16), 2, 10))).toEqual([[0, 10], [1, 11], [0, 16]]);
  });

  it('leaves a taken row free', () => {
    expect(shown(packRows(at(10, 30), 3, 10, (m, r) => m.x === 10 && r < 2))).toEqual([[2, 10], [0, 30]]);
  });

  it('gives a mark the same row wherever the scale is panned to', () => {
    const x = Array.from({ length: 200 }, (_, i) => i * 7 + (i % 3));
    const rows = (by: number) => packRows(at(...x.map((v) => v + by)), 4, 12).map((g) => g.row);
    expect(rows(-500)).toEqual(rows(0));
  });
});
