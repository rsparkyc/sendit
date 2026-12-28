/**
 * One leg's porkchop in the Flyby chain tab, pure (no DOM): the window of dates its grid covers, and the picture of that
 * grid. The axes zoom freely; the grid under them keeps whole-day steps and covers what they show. The numbers
 * come from planning/chain-grid.ts, porkchop-plot.ts draws them and takes the gestures, and chain-editor.ts decides what
 * moving the dot moves.
 */
import { cheapestCell, type GridWindow, type LegGrid } from './planning-layer';
import { inView, type PlotPoint, type PlotView, type Span } from './plot-zoom';
import { freeLine } from './free-flyby';
import { contour, contourLevels, type PlotLine, type PlotPicture } from './porkchop-view';

// -- Window --------------------------------------------------------------------

/** Cells per plot. */
export const NX = 64;
export const NY = 64;
export type Zoom = 'wide' | 'closer' | 'close';
export type ColorMode = 'chain' | 'leg';
const ZOOM: Record<Zoom, { sx: number; y: number }> = { wide: { sx: 6, y: 1 }, closer: { sx: 3, y: 2 }, close: { sx: 1, y: 4 } };
/** Cells kept between the dot and the plot's edges (x, y). */
const MARGIN = [5, 5] as const;

/**
 * A plot's window around its dot (departure as a day number, flight time in days; about another center than the Sun
 * "days" here are its ticks, planning/system.ts). Steps are whole days and the
 * first cell is a multiple of the step, so a window that slides keeps hitting legs already solved. `ref` is the
 * leg's reference flight time, days: "wide" shows about 0.3 to 2 times it.
 */
export function plotWindow(dep: number, tof: number, ref: number, zoom: Zoom, minTof: number): GridWindow {
  const z = ZOOM[zoom];
  const sx = z.sx;
  const sy = Math.max(1, Math.round(Math.max(1.65 * ref, 480) / NY / z.y));
  const w: GridWindow = {
    x0: Math.round((dep - (NX * sx) / 2) / sx) * sx,
    y0: Math.round((zoom === 'wide' ? 0.3 * ref : tof - (NY * sy) / 2) / sy) * sy,
    sx, sy, nx: NX, ny: NY,
  };
  return slideWindow({ ...w, y0: Math.max(Math.ceil(minTof / sy) * sy, w.y0) }, dep, tof, minTof);
}

/** The window moved by whole cells so the dot stays clear of its edges; the same object when it already is. */
export function slideWindow(w: GridWindow, dep: number, tof: number, minTof: number): GridWindow {
  const axis = (v: number, v0: number, step: number, n: number, margin: number): number => {
    const m = margin * step;
    const span = (n - 1) * step;
    if (v < v0 + m) return Math.floor((v - m) / step) * step;
    if (v > v0 + span - m) return Math.ceil((v + m - span) / step) * step;
    return v0;
  };
  const x0 = axis(dep, w.x0, w.sx, w.nx, MARGIN[0]);
  const y0 = Math.max(Math.ceil(minTof / w.sy) * w.sy, axis(tof, w.y0, w.sy, w.ny, MARGIN[1]));
  return x0 === w.x0 && y0 === w.y0 ? w : { ...w, x0, y0 };
}

/** What a plot's axes show for a window: departure (day numbers) and flight time (days). */
export const windowView = (w: GridWindow): PlotView => ({ x: [w.x0, w.x0 + (w.nx - 1) * w.sx], y: [w.y0, w.y0 + (w.ny - 1) * w.sy] });

/** Steps of a grid under a zoomed plot, days: the finest one that covers the axis is used. */
const STEPS = [1, 2, 3, 4, 6, 8, 12, 16, 24, 32, 48, 64, 96, 128, 192, 256, 384, 512, 768, 1024];

/** The grid window to compute for axes zoomed to `v`: `now` while it still fits, so that small moves cost nothing. */
export function windowFor(v: PlotView, now: GridWindow, minTof: number): GridWindow {
  const axis = ([a, b]: Span, v0: number, step: number, n: number, min: number): { v0: number; step: number } => {
    for (const s of STEPS) {
      const first = Number.isFinite(min) ? Math.ceil(min / s) * s : -Infinity;
      // Lowest and highest start that cover the axis (what is under the shortest flight time is left out).
      const lo = Math.max(first, Math.ceil((b - (n - 1) * s) / s) * s);
      const hi = Math.max(first, Math.floor(a / s) * s);
      if (lo > hi) continue;
      return { v0: s === step && v0 >= lo && v0 <= hi ? v0 : Math.min(hi, Math.max(lo, Math.round((lo + hi) / 2 / s) * s)), step: s };
    }
    return { v0: a, step: Math.ceil((b - a) / (n - 1)) };
  };
  const x = axis(v.x, now.x0, now.sx, now.nx, -Infinity);
  const y = axis(v.y, now.y0, now.sy, now.ny, minTof);
  return x.v0 === now.x0 && x.step === now.sx && y.v0 === now.y0 && y.step === now.sy ? now : { ...now, x0: x.v0, sx: x.step, y0: y.v0, sy: y.step };
}

// -- Picture ----------------------------------------------------------------------------

/** Width of the shared Δv scale, m/s. */
export const CHAIN_SPAN = 8000;
/** Width of a plot's own v∞ scale in "This leg only", m/s. */
export const LEG_SPAN = 12000;
/** (Both, and the steps the scale begins at, times the system's `speed`: planning/system.ts.) */

/** Bottom of the scale shared by every plot: the cheapest flyable cell of any of them (any cell, if none is flyable), down to 0.5 km/s. */
export function chainFloor(grids: readonly Pick<LegGrid, 'total' | 'low'>[], speed = 1): number | null {
  let fly = Infinity;
  let any = Infinity;
  for (const g of grids) {
    const c = cheapestCell(g);
    if (c >= 0) fly = Math.min(fly, g.total[c]);
    for (const v of g.total) if (v < any) any = v;
  }
  const v = fly < Infinity ? fly : any;
  return v < Infinity ? Math.floor(v / (500 * speed)) * (500 * speed) : null;
}

/** Field whose contour at `budget` outlines the cells within the budget and flyable: the rest are lifted above it. */
export function outlineField(g: Pick<LegGrid, 'total' | 'low'>, budget: number): Float32Array {
  return g.total.map((v, c) => (g.low[c] || !Number.isFinite(v) ? Math.max(2 * budget, v || 0) : v));
}

const DARK = '#05070b';
const GREEN = '#7dffb0';
/** The free-flyby line: on none of the map's colors, and neither the budget's green nor the white of the dot's lines. */
const FREE = '#ff7ac8';

export interface PlotStyle {
  mode: ColorMode;
  /** m/s. */
  budget: number;
  floor: number | null;
  speed?: number;
}

/** A leg's grid as porkchop-plot.ts draws it. */
export function chainPicture(g: LegGrid, s: PlotStyle): PlotPicture {
  const { nx, ny } = g.win;
  const chain = s.mode === 'chain';
  const [chainSpan, legSpan] = [CHAIN_SPAN, LEG_SPAN].map((v) => v * (s.speed ?? 1));
  const value = chain ? g.total : g.vOut;
  const lo = chain ? s.floor ?? 0 : g.vOut.reduce((a, v) => (v < a ? v : a), Infinity);
  const lines: PlotLine[] = [];
  if (!chain) {
    if (Number.isFinite(lo)) for (const v of contourLevels(lo, lo + legSpan, 7)) lines.push({ seg: contour(value, nx, ny, v), strokes: [['rgba(255,255,255,0.22)', 1]] });
  }
  lines.push({ seg: contour(outlineField(g, s.budget), nx, ny, s.budget), strokes: [[DARK, 4.5], [GREEN, 2]] });
  // Too low to be flown, it is only hinted at.
  const { free, low } = freeLine(g);
  lines.push({ seg: low, strokes: [['rgba(255,122,200,0.45)', 1.5]] }, { seg: free, strokes: [[DARK, 5.5], [FREE, 3]] });
  return { ...g.win, value, lo, span: chain ? chainSpan : legSpan, smooth: true, veiled: g.low, lines };
}

/** The cheapest flyable cell on the axes `v`, or -1 when there is none, or none under `than` m/s. */
export function cheapestInView(g: Pick<LegGrid, 'total' | 'low' | 'win'>, v: PlotView, than = Infinity): number {
  let c = -1;
  for (let q = 0; q < g.total.length; q++) {
    if (g.low[q] || !(g.total[q] < (c < 0 ? than : g.total[c])) || !inView(v, cellAt(g.win, q))) continue;
    c = q;
  }
  return c;
}

/** Departure (day number) and flight time (days) of a cell. */
export function cellAt(w: GridWindow, c: number): PlotPoint {
  const i = c % w.nx;
  return { x: w.x0 + i * w.sx, y: w.y0 + ((c - i) / w.nx) * w.sy };
}
