import { describe, expect, it } from 'vitest';
import { chainFloor, dayStep, NX, NY, outlineField, plotWindow, slideWindow } from './chain-plot';

describe('chain plot windows', () => {
  it('opens around the dot with whole-day steps; closer zooms show finer steps', () => {
    for (const zoom of ['wide', 'closer', 'close'] as const) {
      const w = plotWindow(9650.3, 146, 146, zoom, 5);
      expect(w.x0 % w.sx).toBe(0);
      expect(w.y0 % w.sy).toBe(0);
      expect(w.y0).toBeGreaterThanOrEqual(5);
      expect([w.sx, w.nx, w.ny]).toEqual([{ wide: 5, closer: 3, close: 1 }[zoom], NX, NY]);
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

  it('shared scale starts at the cheapest flyable cell; the outline leaves out flybys that are too low', () => {
    const g = { total: Float32Array.from([3900, 5600, NaN, 9000]), low: Uint8Array.from([1, 0, 0, 0]) };
    expect(chainFloor([g, { total: Float32Array.from([6000]), low: Uint8Array.from([0]) }])).toBe(5500);
    expect(chainFloor([{ ...g, low: Uint8Array.from([1, 1, 1, 1]) }])).toBe(3500);
    expect(chainFloor([])).toBeNull();
    expect([...outlineField(g, 6000)].map((v) => v < 6000)).toEqual([false, true, false, false]);
    expect(dayStep(440)).toBe(100);
  });
});
