import { describe, expect, it } from 'vitest';
import { boxView, fitView, glide, labelSpot, panSpan, REST_MS, resizedView, revealView, snapStep, wheelFactor, WheelTurn, ZoomHistory, zoomSpan, type AxisLimits, type PlotView, type Span } from './plot-zoom';

const L: AxisLimits = { lo: 0, hi: 1000, min: 10, max: 600 };
const turn = (deltaY: number, deltaMode = 0, ctrlKey = false) => wheelFactor({ deltaY, deltaMode, ctrlKey });
const place = (r: Span, at: number) => (at - r[0]) / (r[1] - r[0]);

describe('wheel to zoom factor', () => {
  it('a notch is the same in pixels and in lines, and turning back undoes it', () => {
    expect(turn(99)).toBeCloseTo(turn(3, 1), 12);
    expect(turn(-120)).toBeLessThan(0.9);
    expect(turn(-120)).toBeGreaterThan(0.75);
    expect(turn(-120) * turn(120)).toBeCloseTo(1, 12);
  });

  it('small trackpad deltas add up to what one big one does; sideways scrolling does nothing', () => {
    let k = 1;
    for (let i = 0; i < 40; i++) k *= turn(-3);
    expect(k).toBeCloseTo(turn(-120), 12);
    expect(turn(0)).toBe(1);
  });

  it('a pinch is stronger per pixel; no event, of whatever size or unit, jumps', () => {
    expect(turn(-5, 0, true)).toBeLessThan(turn(-5));
    for (const k of [turn(-120, 0, true), turn(-5000), turn(-1, 2)]) {
      expect(k).toBeGreaterThan(0.7);
      expect(k).toBeLessThan(1);
    }
  });
});

describe('zooming an axis', () => {
  it('keeps the value under the pointer where it is, in and out', () => {
    let r: Span = [300, 500];
    const f = place(r, 340);
    for (const k of [0.8, 0.8, 0.5, 1.3, 1.9]) {
      r = zoomSpan(r, 340, k, L);
      expect(place(r, 340)).toBeCloseTo(f, 10);
    }
    expect(r[1] - r[0]).toBeCloseTo(200 * 0.8 * 0.8 * 0.5 * 1.3 * 1.9, 9);
  });

  it('puts a value where it is asked to when the range is not on screen yet', () => {
    const r = zoomSpan([300, 500], 350, 0.5, L, 0.4);
    expect(r[1] - r[0]).toBeCloseTo(100, 10);
    expect(place(r, 350)).toBeCloseTo(0.4, 10);
  });

  it('stops at the narrowest and the widest range, returning the range it was given', () => {
    const narrow = zoomSpan([300, 312], 305, 0.5, L);
    expect(narrow[1] - narrow[0]).toBe(10);
    expect(zoomSpan(narrow, 305, 0.5, L)).toBe(narrow);
    const wide = zoomSpan([200, 700], 400, 3, L);
    expect(wide[1] - wide[0]).toBe(600);
    expect(zoomSpan(wide, 400, 1.2, L)).toBe(wide);
  });

  it('at an end of what may be shown the range slides along it and keeps growing on the other side', () => {
    const r = zoomSpan([0, 100], 50, 2, L);
    expect(r[0]).toBe(0);
    expect(r[1]).toBeCloseTo(200, 10);
    const s = zoomSpan([900, 1000], 950, 2, L);
    expect(s[0]).toBeCloseTo(800, 10);
    expect(s[1]).toBeCloseTo(1000, 10);
    const all = zoomSpan([400, 600], 500, 100, { ...L, max: Infinity });
    expect(all[0]).toBeCloseTo(0, 9);
    expect(all[1]).toBeCloseTo(1000, 9);
  });

  it('does not jump to the limits from a range already past them', () => {
    expect(zoomSpan([300, 304], 302, 0.5, L)).toEqual([300, 304]);
    const out = zoomSpan([300, 304], 302, 1.5, L);
    expect(out[1] - out[0]).toBeCloseTo(6, 10);
    expect(zoomSpan([100, 900], 500, 1.5, L)).toEqual([100, 900]);
  });

  it('moves without changing length, up to the ends', () => {
    expect(panSpan([300, 400], 50, L)).toEqual([350, 450]);
    expect(panSpan([300, 400], -500, L)).toEqual([0, 100]);
    expect(panSpan([300, 400], 5000, L)).toEqual([900, 1000]);
  });
});

describe('the glide to a new range', () => {
  it('holds the value under the pointer on the way and arrives exactly', () => {
    const from: Span = [300, 500];
    const to = zoomSpan(from, 340, 0.5, L);
    let r: Span = from;
    let n = 0;
    while (r !== to && n < 100) {
      const next = glide(r, to, 16);
      expect(place(next, 340)).toBeCloseTo(0.2, 9);
      expect(next[1] - next[0]).toBeLessThan(r[1] - r[0]);
      r = next;
      n++;
    }
    expect(r).toBe(to);
    // Under a third of a second at 60 frames a second.
    expect(n).toBeLessThan(20);
  });
});

describe('scroll or zoom', () => {
  const wheel = (timeStamp: number, more = {}) => ({ timeStamp, ctrlKey: false, metaKey: false, cancelable: true, ...more });
  const key = { ctrlKey: true };

  it('without the key it scrolls, on a plot or beside it, however it goes on', () => {
    const w = new WheelTurn();
    const began: boolean[] = [];
    for (const [t, on] of [[0, false], [100, true], [200, true], [200 + REST_MS, true]] as const) {
      expect(w.use(wheel(t), on)).toBe('scroll');
      began.push(w.began);
    }
    expect(began).toEqual([true, false, false, true]);
  });

  it('Ctrl or Cmd (or a pinch) zooms a plot, also with a scroll under way; beside a plot it does not', () => {
    for (const k of [key, { metaKey: true }]) {
      const w = new WheelTurn();
      expect(w.use(wheel(0), true)).toBe('scroll');
      expect(w.use(wheel(50, k), true)).toBe('zoom');
      expect(new WheelTurn().use(wheel(0, k), false)).toBe('scroll');
    }
  });

  it('a zoom does not run on into scrolling, off the plot or without its key, until the wheel rests', () => {
    const w = new WheelTurn();
    expect(w.use(wheel(0, key), true)).toBe('zoom');
    expect(w.use(wheel(100, key), false)).toBe('hold');
    expect(w.use(wheel(200), true)).toBe('hold');
    expect(w.use(wheel(200 + REST_MS), true)).toBe('scroll');
  });

  it('leaves a scroll the browser will not let go of alone', () => {
    const w = new WheelTurn();
    expect(w.use(wheel(0, { ...key, cancelable: false }), true)).toBe('scroll');
  });
});

describe('axes for a box, a point, a step back', () => {
  const LL = { x: L, y: L };
  const view = (x: Span, y: Span): PlotView => ({ x, y });

  it('a box becomes the axes, widened about its middle to the closest zoom and kept within the limits', () => {
    const now = view([100, 300], [100, 300]);
    expect(boxView(view([120, 180], [200, 204]), now, LL)).toEqual(view([120, 180], [197, 207]));
    expect(boxView(view([0, 2], [998, 1000]), now, LL)).toEqual(view([0, 10], [990, 1000]));
    expect(boxView(view([101, 103], [101, 103]), view([100, 110], [100, 110]), LL)).toBeNull();
  });

  it('axes go to a point outside them, no farther than needed, and not past the limits', () => {
    const v = view([900, 963], [100, 163]);
    expect(revealView(v, { x: 930, y: 130 }, LL)).toBe(v);
    const s = revealView(v, { x: 970, y: 50 }, LL);
    expect(s.x[1] - s.x[0]).toBeCloseTo(63, 9);
    expect(s.x[1]).toBeCloseTo(975, 9);
    expect(s.y[0]).toBeCloseTo(45, 9);
    expect(revealView(v, { x: 999, y: 130 }, LL).x[1]).toBe(1000);
    const end = view([937, 1000], [100, 163]);
    expect(revealView(end, { x: 999, y: 130 }, LL)).toBe(end);
  });

  it('the whole of an axis cannot be moved, not by a rounding error either', () => {
    const [lo, hi] = [-0.000005781257269084488, -3.5853835548141324e-7];
    const L = { lo, hi, min: (hi - lo) / 40, max: hi - lo };
    for (const d of [1, -1, 0.3, -0.07, 1e-3].map((k) => k * (hi - lo))) expect(panSpan([lo, hi], d, L)).toEqual([lo, hi]);
  });

  it('has all points in view: it stays when they are, moves when they fit, and shows more only when they do not', () => {
    const L = { x: { lo: 0, hi: 1000, min: 10, max: 1000 }, y: { lo: 0, hi: 1000, min: 10, max: 1000 } };
    const v: PlotView = { x: [400, 600], y: [400, 600] };
    expect(fitView(v, [], L)).toBe(v);
    expect(fitView(v, [{ x: 400, y: 600 }, { x: 500, y: 500 }], L)).toBe(v);
    // Moved across, as far as it was wide; up it stays.
    const moved = fitView(v, [{ x: 650, y: 500 }, { x: 550, y: 410 }], L);
    expect(moved.x[1] - moved.x[0]).toBeCloseTo(200, 9);
    expect(moved.x[0]).toBeLessThan(550);
    expect(moved.x[1]).toBeGreaterThan(650);
    expect(moved.x[1]).toBeLessThan(680);
    expect(moved.y).toBe(v.y);
    // More of it, with room at both ends, and never past what there is.
    const wide = fitView(v, [{ x: 300, y: 500 }, { x: 800, y: 500 }], L);
    expect(wide.x[0]).toBeLessThan(300);
    expect(wide.x[1]).toBeGreaterThan(800);
    expect(wide.x[1] - wide.x[0]).toBeLessThan(650);
    expect(fitView(v, [{ x: 1, y: 500 }, { x: 999, y: 500 }], L).x).toEqual([0, 1000]);
    const odd = { x: { lo: -1.6903, hi: -0.1414, min: 0.01, max: -0.1414 + 1.6903 }, y: L.y };
    expect(fitView({ x: [-1.2, -1.1], y: v.y }, [{ x: -1.68, y: 500 }, { x: -0.15, y: 500 }], odd).x).toEqual([-1.6903, -0.1414]);
    expect(fitView(v, [{ x: 995, y: 500 }], L).x).toEqual([800, 1000]);
  });

  it('snaps to the steps there are on the axis', () => {
    expect(snapStep(7.4, 0, 1, 0, 10)).toBe(7);
    expect(snapStep(7.4, 0.25, 1, 0, 10)).toBe(7.25);
    expect(snapStep(0.3, 0, 1, 0.2, 10)).toBe(1);
    expect(snapStep(9.8, 0, 1, 0, 9.9)).toBe(9);
    expect(snapStep(5.2, 0, 10, 4, 6)).toBeNaN();
  });

  it('a box and a drag are a step each, the wheel one until something else is done', () => {
    const h = new ZoomHistory();
    const [a, b, c, d] = [view([0, 100], [0, 100]), view([10, 50], [10, 50]), view([12, 40], [12, 40]), view([20, 48], [12, 40])];
    expect([h.home, h.canGoBack(a)]).toEqual([null, false]);
    h.leave(a, 'box');
    h.leave(b, 'wheel');
    h.leave(view([11, 45], [11, 45]), 'wheel');
    h.leave(c, 'pan');
    expect(h.back(d)).toBe(c);
    expect(h.back(c)).toBe(b);
    expect(h.back(b)).toBe(a);
    expect([h.home, h.back(a)]).toEqual([null, null]);
  });

  it('zooming out past earlier axes leaves only the way home', () => {
    const h = new ZoomHistory();
    const a = view([100, 200], [100, 200]);
    const wide = view([50, 300], [50, 300]);
    h.leave(a, 'wheel');
    expect(h.canGoBack(wide)).toBe(false);
    expect(h.back(wide)).toBeNull();
    expect(h.back(wide, true)).toBe(a);
  });

  it('a step given up is gone', () => {
    const h = new ZoomHistory();
    h.leave(view([0, 1], [0, 1]), 'pan');
    h.forget();
    expect(h.home).toBeNull();
  });
});

describe('a map whose picture changes its size', () => {
  const small = { w: 340, h: 340 }, large = { w: 2400, h: 900 };
  /** All of a map 100 to either side of its center along the shorter side of the picture. */
  const whole = ({ w, h }: { w: number; h: number }): PlotView => {
    const k = 100 / Math.min(w, h);
    return { x: [-k * w, k * w], y: [-k * h, k * h] };
  };
  const limits = (s: { w: number; h: number }) => {
    const axis = ([lo, hi]: Span): AxisLimits => ({ lo, hi, min: (hi - lo) / 60, max: hi - lo });
    const v = whole(s);
    return { x: axis(v.x), y: axis(v.y) };
  };
  const near = (a: PlotView, b: PlotView) => { for (const k of ['x', 'y'] as const) for (const i of [0, 1]) expect(a[k][i]).toBeCloseTo(b[k][i], 9); };

  it('keeps the place in its middle and its scale for the shorter side, and is as it was on the way back', () => {
    const v: PlotView = { x: [10, 30], y: [-45, -25] };
    const to = resizedView(v, small, large, limits(large));
    near(to, { x: [20 - (10 * 2400) / 900, 20 + (10 * 2400) / 900], y: [-45, -25] });
    near(resizedView(to, large, small, limits(small)), v);
  });

  it('the whole map stays the whole map, and a place the smaller one does not reach is brought into it', () => {
    near(resizedView(whole(small), small, large, limits(large)), whole(large));
    const aside: PlotView = { x: [200 - (10 * 2400) / 900, 200 + (10 * 2400) / 900], y: [0, 20] };
    near(resizedView(aside, large, small, limits(small)), { x: [80, 100], y: [0, 20] });
  });

  it('the steps back are in axes for the new size', () => {
    const h = new ZoomHistory();
    h.leave(whole(small), 'box');
    h.leave({ x: [0, 50], y: [0, 50] }, 'box');
    h.refit((v) => resizedView(v, small, large, limits(large)));
    near(h.home!, whole(large));
    near(h.back({ x: [0, 20], y: [0, 7.5] })!, { x: [25 - (25 * 2400) / 900, 25 + (25 * 2400) / 900], y: [0, 50] });
  });
});

describe('the label by the pointer', () => {
  const area = { l: 60, t: 10, r: 360, b: 310 };
  const size = { w: 190, h: 60 };

  it('is inside the plot, off the pointer and off the marker, wherever they are', () => {
    for (let x = area.l; x <= area.r; x += 10) {
      for (let y = area.t; y <= area.b; y += 10) {
        for (const [dx, dy] of [[0, 0], [9, 4], [-9, 9], [3, -10]]) {
          const s = labelSpot({ x, y }, [{ x: x + dx, y: y + dy }, { x: 200, y: 160 }], size, area);
          expect(s.x >= area.l && s.y >= area.t && s.x + size.w <= area.r && s.y + size.h <= area.b).toBe(true);
          for (const p of [{ x, y }, { x: x + dx, y: y + dy }]) expect(p.x > s.x && p.x < s.x + size.w && p.y > s.y && p.y < s.y + size.h).toBe(false);
        }
      }
    }
  });

  it('leaves the dot uncovered where there is room for that', () => {
    expect(labelSpot({ x: 100, y: 100 }, [{ x: 101, y: 101 }], size, area)).toEqual({ x: 114, y: 114 });
    expect(labelSpot({ x: 100, y: 100 }, [{ x: 101, y: 101 }, { x: 150, y: 140 }], size, area)).toEqual({ x: 114, y: 26 });
  });
});
