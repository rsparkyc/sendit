import { describe, expect, it } from 'vitest';
import { dragReach, sampleIndexAt, type ScreenPt, slideAlong, type Slide } from './path-drag';

type P = { x: number; y: number };
const PER_REV = 120, REVS = 8;
/**
 * An orbit as it is seen: each revolution an ellipse of half width 200 px and half height `b` (0: exactly edge-on), 1 px below the
 * one before it. Whether a body hides any of it is not known to the drag: that must not matter.
 */
const orbit = (b: number, a = 200) => (f: number): P => {
  const at = (i: number) => ({ x: 400 + a * Math.cos((2 * Math.PI * i) / PER_REV), y: 300 - b * Math.sin((2 * Math.PI * i) / PER_REV) + i / PER_REV });
  const i = Math.floor(f), u = f - i, p = at(i), q = at(i + 1);
  return { x: p.x + u * (q.x - p.x), y: p.y + u * (q.y - p.y) };
};
const N = PER_REV * REVS + 1;
/** Takes the pointer through `path`; the node's place after each step. */
function drag(pts: (f: number) => ScreenPt, from: number, path: P[], slide: Slide = { dir: 0, back: 0 }, count = N): number[] {
  let cur = from, prev = pts(from)!;
  return path.map((p) => {
    cur = slideAlong(pts, count, cur, p.x, p.y, dragReach(prev.x, prev.y, p.x, p.y), slide);
    prev = p;
    return cur;
  });
}
/** Every `step`th place of the way from `a` to `b`, the pointer `off` px outside of it. */
const along = (pts: (f: number) => P, a: number, b: number, step: number, off = 0): P[] =>
  Array.from({ length: Math.floor(Math.abs(b - a) / step) }, (_, k) => {
    const p = pts(a + Math.sign(b - a) * step * (k + 1)), l = Math.hypot(p.x - 400, p.y - 300) || 1;
    return { x: p.x + (off * (p.x - 400)) / l, y: p.y + (off * (p.y - 300)) / l };
  });

describe('sampleIndexAt', () => {
  it('finds the nearest sample by time, clamped', () => {
    const t = [0, 10, 20, 30];
    expect(sampleIndexAt(t, -5)).toBe(0);
    expect(sampleIndexAt(t, 14)).toBe(1);
    expect(sampleIndexAt(t, 16)).toBe(2);
    expect(sampleIndexAt(t, 99)).toBe(3);
    expect(sampleIndexAt([], 1)).toBe(-1);
  });
});

describe('slideAlong', () => {
  const FROM = 2 * PER_REV + 20;
  for (const [view, b] of [['from above', 180], ['at a slant', 112], ['nearly edge-on', 10], ['edge-on', 0]] as const)
    for (const [speed, step] of [['slowly', 0.5], ['fast', 7]] as const)
      it(`${view}, ${speed}: three times around and back again, each time by the half meant`, () => {
        const pts = orbit(b), slide: Slide = { dir: 0, back: 0 }, to = FROM + 3 * PER_REV + 15;
        const on = drag(pts, FROM, along(pts, FROM, to, step), slide);
        on.forEach((f, k) => expect(Math.abs(f - (FROM + step * (k + 1))), `on, step ${k}`).toBeLessThan(b < 20 ? 14 : 2));
        const last = on[on.length - 1], back = drag(pts, last, along(pts, last, FROM - PER_REV, step), slide);
        back.forEach((f, k) => expect(Math.abs(f - (last - step * (k + 1))), `back, step ${k}`).toBeLessThan(b < 20 ? 14 : 2));
      });

  it('a pointer that sweeps across the middle of an orbit goes around it, one way and then the other', () => {
    for (const b of [0, 10, 60, 112]) {
      const pts = orbit(b), slide: Slide = { dir: 0, back: 0 };
      // To the right end along the orbit, then to the left one and back, four times, along the line through the middle and a little past its ends.
      const sweep = Array.from({ length: 8 * 45 }, (_, k) => ({ x: 400 + 215 * Math.cos((Math.PI * (k + 1)) / 45), y: 302 }));
      const [limb] = drag(pts, PER_REV - 12, along(pts, PER_REV - 12, PER_REV + 1, 1), slide).slice(-1);
      const out = drag(pts, limb, sweep, slide);
      out.forEach((f, k) => k && expect(f - out[k - 1], `b ${b}, step ${k}`).toBeGreaterThan(-8));
      expect(out[out.length - 1] / PER_REV, `b ${b}`).toBeCloseTo(5, 0);
    }
  });

  it('a pointer far around the outside of an orbit takes the node around it', () => {
    const pts = orbit(112), out = drag(pts, FROM, along(pts, FROM, FROM + 2 * PER_REV, 3, 150));
    out.forEach((f, k) => k && expect(Math.abs(f - out[k - 1])).toBeLessThan(20));
    expect(Math.abs(out[out.length - 1] - FROM - 2 * PER_REV)).toBeLessThan(6);
  });

  it('turning back well short of the limb goes back the way it came, and an unsteady pointer changes nothing', () => {
    for (const b of [0, 10, 112]) {
      const pts = orbit(b), slide: Slide = { dir: 0, back: 0 }, a = FROM, turn = 3 * PER_REV - 16; // 65 px before the right end
      const on = drag(pts, a, along(pts, a, turn, 1), slide);
      const back = drag(pts, on[on.length - 1], along(pts, turn, a, 1), slide);
      expect(Math.abs(back[back.length - 1] - a), `b ${b}`).toBeLessThan(2);
      const f = 2 * PER_REV + 30, p = pts(f);
      const shaken = drag(pts, f, Array.from({ length: 60 }, (_, k) => ({ x: p.x + (k % 2 ? 2 : -2), y: p.y + (k % 3) - 1 })), { dir: 1, back: 0 });
      for (const g of shaken) expect(Math.abs(g - f), `b ${b}`).toBeLessThan(3);
    }
  });

  it('a pointer by another revolution drawn next to this one does not change to it', () => {
    const pts = orbit(60), p = pts(FROM);
    for (const f of drag(pts, FROM, Array.from({ length: 40 }, (_, k) => ({ x: p.x + (k % 2 ? 3 : -3), y: p.y + (k % 4) * 6 - 6 })))) expect(Math.abs(f - FROM)).toBeLessThan(8);
    for (const f of drag(pts, FROM, [{ x: p.x, y: p.y + 600 }, { x: p.x + 2, y: p.y + 602 }])) expect(Math.abs(f - FROM)).toBeLessThan(PER_REV / 2);
  });

  it('across the body to the other side: on around the orbit, a bit at each step', () => {
    const pts = orbit(112), bottom = 2 * PER_REV - 30, slide: Slide = { dir: 1, back: 0 };
    const up = Array.from({ length: 40 }, (_, k) => ({ x: 400, y: Math.max(188, 412 - 12 * k) }));
    const out = drag(pts, bottom, up, slide);
    out.forEach((f, k) => k && expect(f).toBeGreaterThanOrEqual(out[k - 1] - 0.5));
    expect(Math.abs(out[out.length - 1] - bottom - PER_REV / 2)).toBeLessThan(2);
  });

  it('goes to the ends of the way and stops there; passes a short gap behind the camera and stops at a long one', () => {
    const pts = orbit(112);
    expect(drag(pts, N - 10, along(orbit(112), N - 10, N + 20, 1)).at(-1)).toBe(N - 1);
    expect(drag(pts, 10, along(orbit(112), 10, -20, 1)).at(-1)).toBe(0);
    const line = (from: number, to: number) => (f: number): ScreenPt => (f > from && f < to ? null : { x: f, y: 0 });
    expect(slideAlong(line(50, 55), 400, 48, 58, 0, 200, { dir: 0, back: 0 })).toBeCloseTo(58, 3);
    expect(slideAlong(line(50, 200), 400, 48, 250, 0, 900, { dir: 0, back: 0 })).toBe(50);
    expect(slideAlong(() => null, 5, 2, 0, 0, 10, { dir: 0, back: 0 })).toBe(2);
    expect(slideAlong(() => null, 0, 0, 0, 0, 10, { dir: 0, back: 0 })).toBe(-1);
  });

  it('slides between samples drawn far apart, only as far as a step reaches (#227, #231)', () => {
    const line = (f: number): ScreenPt => ({ x: f * 500, y: 0 }), go = (from: number, x: number, reach: number) => slideAlong(line, 5, from, x, 40, reach, { dir: 0, back: 0 });
    expect(go(2, 1010, 60)).toBeCloseTo(2.02, 4);
    expect(go(2, 990, 60)).toBeCloseTo(1.98, 4);
    expect(go(2.3, 1152, 60)).toBeCloseTo(2.304, 4);
    expect(go(2, 1400, 60)).toBeCloseTo(2.12, 4);
    expect(go(4, 2300, 900)).toBe(4);
  });
});
