import { describe, expect, it } from 'vitest';
import { dragReach, dragSampleIndex, sampleIndexAt, type ScreenPt, slideFromSample } from './path-drag';

// A precessing orbit seen edge-on: each revolution draws as a thin ellipse, shifted 6 px per revolution,
// so successive revolutions lie a few px apart on screen.
const PER_REV = 120;
const REVS = 4;
const N = PER_REV * REVS;
const pts: ScreenPt[] = [];
for (let i = 0; i < N; i++) {
  const a = (2 * Math.PI * i) / PER_REV;
  const rev = Math.floor(i / PER_REV);
  pts.push({ x: 400 + 200 * Math.cos(a), y: 300 + 20 * Math.sin(a) + 6 * rev });
}
const at = (i: number) => pts[i];

/** Drag from sample `from` through pointer positions; returns the sample after each step. */
function drag(from: number, path: { x: number; y: number }[]): number[] {
  let cur = from;
  let prev = pts[from]!;
  const out: number[] = [];
  for (const p of path) {
    cur = dragSampleIndex(at, N, cur, p.x, p.y, dragReach(prev.x, prev.y, p.x, p.y));
    prev = p;
    out.push(cur);
  }
  return out;
}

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

describe('dragSampleIndex', () => {
  it('stays on the current revolution when a later one is nearer the pointer', () => {
    const from = PER_REV + 10; // revolution 1
    const target = pts[2 * PER_REV + 12]!; // the same place on revolution 2, a few px away
    const i = dragSampleIndex(at, N, from, target.x, target.y, dragReach(pts[from]!.x, pts[from]!.y, target.x, target.y));
    expect(Math.floor(i / PER_REV)).toBe(1);
  });

  it('a continuous drag around the planet reaches the next revolution', () => {
    const from = PER_REV + 10;
    // Pointer traces revolution 1 forward past its end, then a little along revolution 2.
    const path = [];
    for (let i = from + 2; i < 2 * PER_REV + 20; i += 2) path.push({ x: pts[i]!.x, y: pts[i]!.y });
    const out = drag(from, path);
    for (let k = 1; k < out.length; k++) expect(out[k]).toBeGreaterThanOrEqual(out[k - 1]!); // never jumps back
    for (let k = 1; k < out.length; k++) expect(out[k]! - out[k - 1]!).toBeLessThan(10); // never leaps
    expect(Math.floor(out[out.length - 1]! / PER_REV)).toBe(2);
  });

  it('wiggling the pointer across stacked revolutions does not change revolution', () => {
    const from = PER_REV + 30;
    const p = pts[from]!;
    const path = [];
    for (let k = 0; k < 40; k++) path.push({ x: p.x + (k % 2 ? 3 : -3), y: p.y + (k % 4) * 6 - 6 });
    for (const i of drag(from, path)) expect(Math.floor(i / PER_REV)).toBe(1);
  });

  it('stays at the best point in reach when the pointer goes far from the path', () => {
    const from = PER_REV + 30;
    const p = pts[from]!;
    const out = drag(from, [{ x: p.x, y: p.y + 300 }, { x: p.x + 2, y: p.y + 302 }]);
    for (const i of out) expect(Math.floor(i / PER_REV)).toBe(1);
  });

  it('passes over a short hidden stretch but stops at a long one; handles the path ends', () => {
    const hidden = (i: number) => (i > 50 && i < 55 ? null : pts[i]);
    expect(dragSampleIndex(hidden, N, 48, pts[58]!.x, pts[58]!.y, 200)).toBe(58);
    expect(dragSampleIndex(hidden, N, 48, pts[58]!.x, pts[58]!.y, 200, 2)).toBe(50);
    expect(dragSampleIndex(at, N, N - 1, 0, 0, 10)).toBeLessThan(N);
    expect(dragSampleIndex(at, N, 0, 9999, 9999, 10)).toBeGreaterThanOrEqual(0);
    expect(dragSampleIndex(() => null, 5, 2, 0, 0, 10)).toBe(2);
  });

  it('a hyperbolic (open) path: drags to its end and stops', () => {
    const hyp: ScreenPt[] = [];
    for (let i = 0; i < 100; i++) hyp.push({ x: i * 5, y: 0.02 * (i - 50) ** 2 });
    let cur = 50;
    let prev = hyp[50]!;
    for (let x = 255; x <= 700; x += 5) {
      cur = dragSampleIndex((i) => hyp[i], 100, cur, x, 60, dragReach(prev.x, prev.y, x, 60));
      prev = { x, y: 60 };
    }
    expect(cur).toBe(99);
  });
});

describe('slideFromSample', () => {
  /** A straight line of 5 samples `gap` px apart. */
  const line = (gap: number) => (f: number): ScreenPt => ({ x: f * gap, y: 0 });

  it('picks whole samples where they are drawn close together', () => {
    expect(slideFromSample(line(20), 5, 2, 47, 5)).toBe(2);
  });

  it('slides between samples drawn far apart, as far as the next one (#227)', () => {
    expect(slideFromSample(line(500), 5, 2, 1010, 40)).toBeCloseTo(2.02, 6);
    expect(slideFromSample(line(500), 5, 2, 900, 0)).toBeCloseTo(1.8, 6);
    expect(slideFromSample(line(500), 5, 2, 9999, 0)).toBeCloseTo(3, 5);
  });

  it('stays on the sample at the end of the path, and by a hidden neighbor', () => {
    expect(slideFromSample(line(500), 5, 4, 2300, 0)).toBe(4);
    expect(slideFromSample((f) => (f > 2 ? null : { x: f * 500, y: 0 }), 5, 2, 1100, 0)).toBe(2);
  });
});
