import { describe, expect, it } from 'vitest';
import { axisLabel, axisStep, cluster, MIN_WINDOW, niceStep, zoomWindow } from './timeline';
import { centerWindow, clampWindow, followWindow, keyTime, scrubTime, sideOf, timeAt, xOf, zoomCenter } from './timeline-scale';
import { drawnEnd } from './view-settings';

describe('timeline math', () => {
  it('picks nice steps that change unit with zoom', () => {
    expect(niceStep(10 * 86400, 10)).toBe(86400);
    expect(niceStep(6 * 60, 8)).toBe(60);
    expect(niceStep(30, 8)).toBe(5);
    expect(axisLabel(3 * 86400, 86400)).toBe('3d');
    expect(axisLabel(86400 + 5 * 3600, 3600)).toBe('1d 5h');
    expect(axisLabel(2 * 3600 + 7 * 60, 60)).toBe('2:07');
    expect(axisLabel(3019, 1)).toBe('50:19');
  });
  it('zooms about a time and clamps to the flight', () => {
    const [w0, w1] = zoomWindow(0, 1000, 250, 0.5, 0, 1000);
    expect(w1 - w0).toBe(500);
    expect(w0).toBe(125); // 250 stays at a quarter of the window
    expect(zoomWindow(0, 100, 50, 1e-6, 0, 1000)[1] - zoomWindow(0, 100, 50, 1e-6, 0, 1000)[0]).toBe(MIN_WINDOW);
    expect(zoomWindow(0, 1000, 500, 10, 0, 1000)).toEqual([0, 1000]);
    expect(clampWindow(900, 1100, 0, 1000)).toEqual([800, 1000]);
  });
  it('axis labels never crowd: long flights get coarse steps', () => {
    for (const [span, W] of [[2 * 365.25 * 86400, 360], [30 * 86400, 300], [10 * 86400, 1200], [3 * 3600, 360], [400 * 86400, 800]]) {
      const st = axisStep(0, span, 0, W);
      let longest = 0;
      for (let m = 0; m <= span; m += st) longest = Math.max(longest, axisLabel(m, st).length);
      expect((W * st) / span).toBeGreaterThanOrEqual(longest * 7 + 16);
    }
    expect(axisStep(0, 3 * 86400, 0, 300)).toBeGreaterThanOrEqual(86400 / 2);
  });
  it('clusters close ticks', () => {
    const g = cluster([{ x: 10 }, { x: 12 }, { x: 40 }, { x: 13 }], 5);
    expect(g.map((x) => x.length)).toEqual([3, 1]);
  });
});

describe('the playhead', () => {
  const W = 800, flight = [8e8, 8e8 + 864_000] as const;
  const win = [8e8 + 100_000, 8e8 + 108_000] as const;
  it('has one mapping of time to place, both ways', () => {
    expect(xOf(win[0], win, W)).toBe(0);
    expect(xOf(win[1], win, W)).toBe(W);
    for (const x of [0, 1, 333.3, W]) expect(xOf(timeAt(x, win, W), win, W)).toBeCloseTo(x, 3);
  });
  it('is at its time after a zoom, about whatever', () => {
    const t = timeAt(600, win, W);
    // About itself it stays; about the left edge, twice the zoom puts it twice as far out: out of view.
    expect(xOf(t, zoomWindow(...win, t, 0.5, ...flight), W)).toBeCloseTo(600, 3);
    const about = zoomWindow(...win, win[0], 0.5, ...flight);
    expect(xOf(t, about, W)).toBeCloseTo(1200, 3);
    expect(sideOf(t, about)).toBe(1);
  });
  it('dragged past the edge stops there, and the window does not follow', () => {
    for (const x of [-500, 0, 400, W, W + 500]) {
      const t = scrubTime(x, win, W);
      expect(sideOf(t, win)).toBe(0);
      expect(followWindow(win, t, flight)).toEqual(win);
    }
    // Nor does it for what rounding makes of the edge.
    expect(followWindow(win, win[1] + 1e-6, flight)).toEqual(win);
  });
  it('that has moved out of view is followed, within the flight', () => {
    const w = followWindow(win, win[1] + 1000, flight);
    expect(w[1] - w[0]).toBe(8000);
    expect(xOf(win[1] + 1000, w, W)).toBeCloseTo(0.9 * W, 3);
    expect(xOf(win[0] - 1000, followWindow(win, win[0] - 1000, flight), W)).toBeCloseTo(0.1 * W, 3);
    expect(followWindow(win, flight[1], flight)[1]).toBe(flight[1]);
    expect(followWindow(win, flight[1] + 5, flight)).toEqual(win); // not on the flight
  });
  it('is brought back to the middle, and is what the buttons zoom about only in view', () => {
    expect(centerWindow(win, win[1] + 50_000, flight)).toEqual([win[1] + 46_000, win[1] + 54_000]);
    expect(centerWindow(win, flight[0], flight)[0]).toBe(flight[0]);
    expect(zoomCenter(win, win[0] + 10)).toBe(win[0] + 10);
    expect(zoomCenter(win, win[1] + 10)).toBe((win[0] + win[1]) / 2);
  });
  it('goes by keys: a pixel, ten, a tenth of the window, the ends of the flight', () => {
    const t = win[0] + 4000, key = (k: string, shift = false, at = t) => keyTime(k, shift, at, win, W, flight);
    expect(key('ArrowRight')).toBe(t + 10);
    expect(key('ArrowLeft', true)).toBe(t - 100);
    expect(key('PageUp')).toBe(t + 800);
    expect(key('Home')).toBe(flight[0]);
    expect(key('End')).toBe(flight[1]);
    expect(key('ArrowRight', false, flight[1])).toBe(flight[1]);
    for (const k of ['j', 'k', ' ', 'Enter', 'Escape']) expect(key(k)).toBeNull();
  });
});

describe('drawn span after the last burn', () => {
  const P = 5400;
  it('auto: an orbit draws three revolutions with a faint rest, an escape draws to the end', () => {
    expect(drawnEnd({ span: 'auto', spanDays: 1 }, 1000, P, 1e6)).toEqual({ t: 1000 + 3 * P, faintRest: true });
    expect(drawnEnd({ span: 'auto', spanDays: 1 }, 1000, NaN, 1e6)).toEqual({ t: 1e6, faintRest: false });
  });
  it('presets', () => {
    expect(drawnEnd({ span: 'rev1', spanDays: 1 }, 1000, P, 1e6).t).toBe(1000 + P);
    expect(drawnEnd({ span: 'time', spanDays: 2 }, 1000, P, 1e6).t).toBe(1000 + 2 * 86400);
    expect(drawnEnd({ span: 'all', spanDays: 2 }, 1000, P, 1e6).t).toBe(1e6);
    expect(drawnEnd({ span: 'rev3', spanDays: 2 }, 1000, P, 2000).t).toBe(2000);
  });
});

import { convertText, setDistanceMode } from './units';
describe('distance text conversion', () => {
  it('rewrites mission-layer distances and times into the chosen convention', () => {
    setDistanceMode('alt');
    // Altitude above Earth's reference (equatorial) radius, 6378.1366 km.
    expect(convertText('held 3 revolutions (rp 42158 km, ra 42164 km)', 'earth')).toBe('held 3 revolutions (rp 35,780 km alt, ra 35,786 km alt)');
    expect(convertText('took 252011 of 604800 s', null)).toBe('took 2.92 of 7.0 days');
    setDistanceMode('radius');
    expect(convertText('closest approach 1801.0 km altitude', 'moon')).toMatch(/km radius$/);
    setDistanceMode('alt');
  });
});
