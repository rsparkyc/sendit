/**
 * The free-flyby line of a chain's plots, pure (no DOM): where a leg's grid has v∞ in = v∞ out at the plot's flyby
 * (`lineFlyby` in planning/chain-grid.ts), and the dates on it that the dot snaps to. The line on the plot is read
 * from cells that can be days apart and the burn changes by some 100 m/s a day, so the dates come from solving the
 * chain itself: one axis on a whole day, the other wherever in the day the burn is nil.
 */
import type { ChainResult, GridWindow, LegGrid } from './planning-layer';
import { snapStep, type PlotPoint, type PlotView } from './plot-zoom';
import { contour } from './porkchop-view';

/** The dot snaps to the line from this close, CSS px. */
export const SNAP_PX = 7;
/** What is left of the speed difference at the dates found, m/s; and the most periapsis burn they may still need. */
const TOLERANCE = 1e-4;
export const FREE_DV = 0.01;

/** Segments in cell coordinates, as `contour` gives them. */
export interface FreeLine {
  /** Where the whole chain can be flown. */
  free: number[];
  /** Where a flyby would pass too low. */
  low: number[];
}

/** Between neighboring cells the speed difference may change this much without a second look at the line, m/s. */
const STEEP = 1500;
/** A speed difference this small on the line needs none either, m/s. */
const NEAR = 100;

/**
 * Whether a line between cells is one: where a leg turns half way round the sun the speeds jump, past zero but not
 * through it. The chain solved there, and a little beside it, says whether zero is about a cell away or nowhere near.
 */
function real(g: LegGrid, i: number, j: number, upright: boolean): boolean {
  const { x0, y0, sx, sy, nx, ny } = g.win;
  const [a, b] = [Math.min(nx - 2, Math.floor(i)), Math.min(ny - 2, Math.floor(j))];
  const corners = [0, 1, nx, nx + 1].map((q) => g.match[b * nx + a + q]);
  if (!g.matchAt || Math.max(...corners) - Math.min(...corners) < STEEP) return true;
  const [x, y] = [x0 + i * sx, y0 + j * sy];
  // (Toward the middle of the grid: planet positions are only sure to be held for its own dates.)
  const D = (upright ? i > nx / 2 : j > ny / 2) ? -0.02 : 0.02;
  const f = g.matchAt(x, y);
  if (Math.abs(f) < NEAR) return true;
  // The change over a cell, across the line.
  const slope = ((upright ? g.matchAt(x + D * sx, y) : g.matchAt(x, y + D * sy)) - f) / D;
  return Math.abs(f) <= Math.abs(slope);
}

const lines = new WeakMap<LegGrid, FreeLine>();
/** The free-flyby line of a grid, split by what its cells say of the chain there; nothing where there is no chain. */
export function freeLine(g: LegGrid): FreeLine {
  const known = lines.get(g);
  if (known) return known;
  const { nx, ny } = g.win;
  const seg = contour(g.match, nx, ny, 0);
  const out: FreeLine = { free: [], low: [] };
  for (let q = 0; q < seg.length; q += 4) {
    const [i, j] = [(seg[q] + seg[q + 2]) / 2, (seg[q + 1] + seg[q + 3]) / 2];
    const c = Math.round(j) * nx + Math.round(i);
    if (Number.isFinite(g.total[c]) && real(g, i, j, Math.abs(seg[q + 3] - seg[q + 1]) > Math.abs(seg[q + 2] - seg[q]))) (g.low[c] ? out.low : out.free).push(seg[q], seg[q + 1], seg[q + 2], seg[q + 3]);
  }
  lines.set(g, out);
  return out;
}

/** The place on a line nearest to `p` on screen, how far that is (px) and which way the line runs there (days). `px`: a day on each axis. */
export function nearestOnLine(seg: readonly number[], w: GridWindow, p: PlotPoint, px: PlotPoint): { at: PlotPoint; run: PlotPoint; dist: number } | null {
  let best: { at: PlotPoint; run: PlotPoint; dist: number } | null = null;
  for (let q = 0; q < seg.length; q += 4) {
    const x = w.x0 + seg[q] * w.sx, y = w.y0 + seg[q + 1] * w.sy;
    const run = { x: (seg[q + 2] - seg[q]) * w.sx, y: (seg[q + 3] - seg[q + 1]) * w.sy };
    const [ax, ay, rx, ry] = [(p.x - x) * px.x, (p.y - y) * px.y, run.x * px.x, run.y * px.y];
    const len = rx * rx + ry * ry;
    const u = len > 0 ? Math.max(0, Math.min(1, (ax * rx + ay * ry) / len)) : 0;
    const dist = Math.hypot(ax - u * rx, ay - u * ry);
    if (len > 0 && (!best || dist < best.dist)) best = { at: { x: x + u * run.x, y: y + u * run.y }, run, dist };
  }
  return best;
}

/** Where `f` is zero, looked for around `v` up to `reach` away; NaN when it does not change sign there, or jumps across zero. */
export function findZero(f: (v: number) => number, v: number, reach: number, tolerance = TOLERANCE): number {
  const f0 = f(v);
  if (Math.abs(f0) <= tolerance) return v;
  if (!Number.isFinite(f0)) return NaN;
  /** Two places with opposite signs, or null. */
  const bracket = (): [number, number, number, number] | null => {
    const last = [[v, f0], [v, f0]];
    for (let h = 0.05; ; h *= 2) {
      const d = Math.min(h, reach);
      for (const side of [0, 1]) {
        const at = v + (side ? d : -d);
        const y = f(at);
        const [a, fa] = last[side];
        if (y * fa <= 0) return [a, fa, at, y];
        last[side] = [at, y];
      }
      if (h >= reach) return null;
    }
  };
  const b = bracket();
  if (!b) return NaN;
  let [a, fa, c, fc] = b;
  // False position, halving the weight of an end that stays (Illinois).
  for (let i = 0; i < 60; i++) {
    const m = (a * fc - c * fa) / (fc - fa);
    const fm = f(m);
    if (Math.abs(fm) <= tolerance) return m;
    if (!Number.isFinite(fm)) return NaN;
    if (fm * fc < 0) [a, fa] = [c, fc];
    else fa /= 2;
    [c, fc] = [m, fm];
  }
  return NaN;
}

export interface FreeSearch {
  grid: LegGrid;
  /** Stop of the line's flyby. */
  stop: number;
  /** Values of the axes a day, or a day more, is from: whole days for 0. */
  anchor: PlotPoint;
  /** CSS px a day is on each axis. */
  px: PlotPoint;
  /** Where the dot may be. */
  box: PlotView;
  /** The chain with the dot at a place, or null when it is not known yet, or the dot cannot be there. */
  chain(p: PlotPoint): ChainResult | null;
}
/** A free flyby, and how much of its place is not whole days (only one axis has any). */
export interface FreePlace extends PlotPoint {
  off: PlotPoint;
}

/** The free flyby to put the dot on for a place near the line, or null: too far from it, or none there that can be flown. */
export function snapToFree(p: PlotPoint, s: FreeSearch): FreePlace | null {
  const { win } = s.grid;
  const near = nearestOnLine(freeLine(s.grid).free, win, p, s.px);
  if (!near || near.dist > SNAP_PX) return null;
  /** The axis `b` on the whole day it would have off the line too, and the free flyby along `a` there. */
  const solve = (a: 'x' | 'y', b: 'x' | 'y'): FreePlace | null => {
    const [lo, hi] = s.box[b];
    const whole = snapStep(p[b], s.anchor[b], 1, lo, hi);
    if (Number.isNaN(whole) || near.run[b] === 0) return null;
    const guess = near.at[a] + (near.run[a] / near.run[b]) * (whole - near.at[b]);
    const place = (v: number): PlotPoint => (a === 'x' ? { x: v, y: whole } : { x: whole, y: v });
    const v = findZero((v) => {
      const r = s.chain(place(v));
      return r?.ok ? r.flybys[s.stop - 1].mismatch : NaN;
    }, guess, Math.max(1, a === 'x' ? win.sx : win.sy));
    if (!(v >= s.box[a][0] && v <= s.box[a][1])) return null;
    const at = place(v);
    // (Farther than the line itself is: by the slope of the line, and half a day along it.)
    if (Math.hypot((at.x - p.x) * s.px.x, (at.y - p.y) * s.px.y) > 1.5 * SNAP_PX + Math.max(s.px.x, s.px.y)) return null;
    const r = s.chain(at);
    if (!r?.ok || r.flybys.some((f) => f.poweredBelowMin) || !(r.flybys[s.stop - 1].periapsisDv < FREE_DV)) return null;
    const off = v - snapStep(v, s.anchor[a], 1, -Infinity, Infinity);
    return { ...at, off: a === 'x' ? { x: off, y: 0 } : { x: 0, y: off } };
  };
  // Along the axis that crosses the line, so that neighboring days have neighboring places.
  return Math.abs(near.run.x) * s.px.x >= Math.abs(near.run.y) * s.px.y ? solve('y', 'x') ?? solve('x', 'y') : solve('x', 'y') ?? solve('y', 'x');
}
