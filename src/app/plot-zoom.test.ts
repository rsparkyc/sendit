import { describe, expect, it } from 'vitest';
import { glide, panSpan, REST_MS, wheelFactor, WheelTurn, zoomSpan, type AxisLimits, type Span } from './plot-zoom';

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
  const rect = { left: 100, right: 400, top: 200, bottom: 500 };
  const alone = { rect, needsKey: false };
  const keyed = { rect, needsKey: true };
  const wheel = (timeStamp: number, clientX: number, clientY: number, more = {}) => ({ timeStamp, clientX, clientY, ctrlKey: false, metaKey: false, cancelable: true, ...more });

  it('a scroll goes on when a plot slides under the still pointer, until the wheel rests', () => {
    const w = new WheelTurn();
    expect(w.use(wheel(0, 200, 300), null)).toBe('scroll');
    for (let t = 100; t <= 1000; t += 100) expect(w.use(wheel(t, 203, 302), alone)).toBe('scroll');
    expect(w.use(wheel(1000 + REST_MS, 203, 302), alone)).toBe('zoom');
  });

  it('a pointer moved onto the plot from outside it zooms at once', () => {
    const w = new WheelTurn();
    expect(w.use(wheel(0, 200, 100), null)).toBe('scroll');
    expect(w.use(wheel(50, 200, 260), alone)).toBe('zoom');
    // Not one that only trembled across its edge.
    const v = new WheelTurn();
    expect(v.use(wheel(0, 200, 195), null)).toBe('scroll');
    expect(v.use(wheel(50, 200, 202), alone)).toBe('scroll');
  });

  it('a zoom does not turn into scrolling when the pointer leaves the plot or the key is let go', () => {
    const w = new WheelTurn();
    expect(w.use(wheel(0, 200, 300), alone)).toBe('zoom');
    expect(w.use(wheel(100, 200, 600), null)).toBe('hold');
    expect(w.use(wheel(100 + REST_MS, 200, 600), null)).toBe('scroll');
    const v = new WheelTurn();
    expect(v.use(wheel(0, 200, 300, { metaKey: true }), keyed)).toBe('zoom');
    expect(v.use(wheel(100, 200, 300), keyed)).toBe('hold');
    expect(v.use(wheel(100 + REST_MS, 200, 300), keyed)).toBe('scroll');
  });

  it('a plot that needs a key: Ctrl, Cmd and a pinch zoom, also in the middle of a scroll', () => {
    for (const key of [{ ctrlKey: true }, { metaKey: true }]) {
      const w = new WheelTurn();
      expect(w.use(wheel(0, 200, 300), keyed)).toBe('scroll');
      expect(w.use(wheel(50, 200, 300, key), keyed)).toBe('zoom');
    }
  });

  it('a scroll the browser does not let go of stays a scroll', () => {
    const w = new WheelTurn();
    expect(w.use(wheel(0, 200, 300, { cancelable: false }), alone)).toBe('scroll');
    expect(w.use(wheel(50, 200, 300, { cancelable: false, ctrlKey: true }), alone)).toBe('scroll');
  });
});
