import { describe, expect, it } from 'vitest';
import { chainFloor, chainPicture, cheapestInView, NX, NY, outlineField, plotWindow, slideWindow, windowFor, windowView } from './chain-plot';

describe('chain plot windows', () => {
  it('opens around the dot with whole-day steps; closer zooms show finer steps', () => {
    for (const zoom of ['wide', 'closer', 'close'] as const) {
      const w = plotWindow(9650.3, 146, 146, zoom, 5);
      expect(w.x0 % w.sx).toBe(0);
      expect(w.y0 % w.sy).toBe(0);
      expect(w.y0).toBeGreaterThanOrEqual(5);
      expect([w.sx, w.nx, w.ny]).toEqual([{ wide: 6, closer: 3, close: 1 }[zoom], NX, NY]);
      expect(9650.3).toBeGreaterThan(w.x0);
      expect(9650.3).toBeLessThan(w.x0 + (NX - 1) * w.sx);
      expect(146).toBeGreaterThan(w.y0);
      expect(146).toBeLessThan(w.y0 + (NY - 1) * w.sy);
      // Already in view: the same window, so its grid is still good.
      expect(slideWindow(w, 9650.3, 146, 5)).toBe(w);
    }
  });

  it('follows the dot by whole cells and never shows flight times under the minimum', () => {
    const w = plotWindow(9650, 400, 300, 'closer', 5);
    const s = slideWindow(w, 9950, 900, 5);
    expect((s.x0 - w.x0) % w.sx).toBe(0);
    expect((s.y0 - w.y0) % w.sy).toBe(0);
    expect(9950).toBeLessThanOrEqual(s.x0 + (NX - 1) * s.sx);
    expect(900).toBeLessThanOrEqual(s.y0 + (NY - 1) * s.sy);
    const low = slideWindow(w, 9650, 5, 5);
    expect(low.y0).toBeGreaterThanOrEqual(5);
    expect(low.y0).toBeLessThan(5 + low.sy);
  });

  it('zoomed axes get the finest whole-day grid that covers them, kept while it still does', () => {
    const w = plotWindow(9650, 400, 300, 'closer', 5);
    expect(windowFor(windowView(w), w, 5)).toBe(w);
    for (const len of [21, 40.5, 63, 90.2, 200, 777, 1512]) {
      for (const at of [9000.3, 9011.9, 9500]) {
        const v = { x: [at, at + len], y: [30.4, 30.4 + len] } as const;
        const n = windowFor(v, w, 5);
        const [nx, ny] = [windowView(n).x, windowView(n).y];
        expect(Number.isInteger(n.x0) && Number.isInteger(n.y0) && Number.isInteger(n.sx) && Number.isInteger(n.sy)).toBe(true);
        expect([nx[0] <= v.x[0], nx[1] >= v.x[1], ny[1] >= v.y[1]]).toEqual([true, true, true]);
        expect(n.y0).toBeGreaterThanOrEqual(5);
        expect(n.y0).toBeLessThanOrEqual(Math.max(30.4, 5 + n.sy));
        expect((NX - 1) * n.sx).toBeLessThan(Math.max(64, 2 * len + 2 * n.sx));
        expect(windowFor({ x: [v.x[0] + 0.01, v.x[1]], y: v.y }, n, 5)).toBe(n);
      }
    }
  });

  it('shared scale starts at the cheapest flyable cell; the outline leaves out flybys that are too low', () => {
    const g = { total: Float32Array.from([3900, 5600, NaN, 9000]), low: Uint8Array.from([1, 0, 0, 0]) };
    expect(chainFloor([g, { total: Float32Array.from([6000]), low: Uint8Array.from([0]) }])).toBe(5500);
    expect(chainFloor([{ ...g, low: Uint8Array.from([1, 1, 1, 1]) }])).toBe(3500);
    expect(chainFloor([])).toBeNull();
    expect([...outlineField(g, 6000)].map((v) => v < 6000)).toEqual([false, true, false, false]);
  });

  const win = { x0: 100, y0: 50, sx: 3, sy: 5, nx: 2, ny: 2 };
  const grid = { leg: 1, win, total: Float32Array.from([3900, 5600, NaN, 4000]), low: Uint8Array.from([1, 0, 0, 0]), vOut: Float32Array.from([3000, 2000, 2500, 4000]), match: Float32Array.from([-1, 1, -1, 1]) };

  it('the cheapest flyable cell is looked for on the axes only, and only if it beats the dot', () => {
    const all = { x: [100, 103], y: [50, 55] } as const;
    expect(cheapestInView(grid, all)).toBe(3);
    expect(cheapestInView(grid, { x: [100, 103], y: [50, 54] })).toBe(1);
    expect(cheapestInView(grid, all, 4000)).toBe(-1);
    expect(cheapestInView(grid, { x: [0, 99], y: [50, 55] })).toBe(-1);
  });

  it('the picture is on the shared scale for the whole chain, on its own for one leg, with the free-flyby line', () => {
    const chain = chainPicture(grid, { mode: 'chain', budget: 5000, floor: 3500 });
    expect(chain).toMatchObject({ ...win, lo: 3500, value: grid.total, veiled: grid.low });
    const leg = chainPicture(grid, { mode: 'leg', budget: 5000, floor: 3500 });
    expect(leg).toMatchObject({ lo: 2000, value: grid.vOut });
    // No line where there is no chain, a strong one where it can be flown and a faint one where it is too low.
    const all = { ...grid, total: Float32Array.from([3900, 5600, 5000, 4000]) };
    for (const mode of ['chain', 'leg'] as const) {
      const segs = (g: typeof grid) => chainPicture(g, { mode, budget: 5000, floor: 3500 }).lines.slice(-2).map((l) => l.seg.length);
      expect(segs({ ...all, low: new Uint8Array(4) })).toEqual([0, 4]);
      expect(segs({ ...all, low: new Uint8Array(4).fill(1) })).toEqual([4, 0]);
      expect(segs({ ...all, total: new Float32Array(4).fill(NaN) })).toEqual([0, 0]);
    }
  });
});
