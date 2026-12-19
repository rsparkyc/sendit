/**
 * One leg's porkchop in the Flyby chain tab: the plot window (pure), and the
 * canvas with its dot (dragged, or moved with the arrow keys). The numbers come from planning/chain-grid.ts;
 * chain-editor.ts decides what a drag moves.
 */
import { el } from './dom';
import { cheapestCell, dayTime, timeDay, type GridWindow, type LegGrid } from './planning-layer';
import { contour, contourLevels, monthTicks, viridis } from './porkchop-view';
import { DAY } from './time';

// -- Window (pure) --------------------------------------------------------------------

/** Cells per plot. */
export const NX = 64;
export const NY = 64;
export type Zoom = 'wide' | 'closer' | 'close';
export type ColorMode = 'chain' | 'leg';
const ZOOM: Record<Zoom, { sx: number; y: number }> = { wide: { sx: 6, y: 1 }, closer: { sx: 3, y: 2 }, close: { sx: 1, y: 4 } };
/** Cells kept between the dot and the plot's edges (x, y). */
const MARGIN = [5, 5] as const;

/**
 * A plot's window around its dot (departure as a day number, flight time in days). Steps are whole days and the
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

/** Width of the shared Δv scale, m/s. */
export const CHAIN_SPAN = 8000;
/** Width of a plot's own v∞ scale in "This leg only", m/s. */
export const LEG_SPAN = 12000;

/** Bottom of the scale shared by every plot: the cheapest flyable cell of any of them (any cell, if none is flyable), down to 0.5 km/s. */
export function chainFloor(grids: readonly Pick<LegGrid, 'total' | 'low'>[]): number | null {
  let fly = Infinity;
  let any = Infinity;
  for (const g of grids) {
    const c = cheapestCell(g);
    if (c >= 0) fly = Math.min(fly, g.total[c]);
    for (const v of g.total) if (v < any) any = v;
  }
  const v = fly < Infinity ? fly : any;
  return v < Infinity ? Math.floor(v / 500) * 500 : null;
}

/** Field whose contour at `budget` outlines the cells within the budget and flyable: the rest are lifted above it. */
export function outlineField(g: Pick<LegGrid, 'total' | 'low'>, budget: number): Float32Array {
  return g.total.map((v, c) => (g.low[c] || !Number.isFinite(v) ? Math.max(2 * budget, v || 0) : v));
}

/** Nice step for the flight-time axis, days: at most 7 labels. */
export function dayStep(span: number): number {
  return [10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000].find((s) => span / s <= 7) ?? 10000;
}

// -- Canvas -----------------------------------------------------------------------------

const PAD = { l: 58, r: 10, t: 10, b: 30 };
const DARK = '#05070b';
const GREEN = '#7dffb0';
/** A press this close to the dot (CSS px) takes hold of it; farther away the dot jumps to the press. */
const GRAB = 14;
/** Days an arrow key moves the dot, alone and with Shift. */
const KEY_DAYS = [1, 10] as const;
const ARROWS: Record<string, readonly [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] };

export interface Dot {
  /** Departure of the leg, s TDB. */
  dep: number;
  /** Flight time, s. */
  tof: number;
  /** Δv of the chain as it is, m/s (NaN: no chain). */
  total: number;
  flyable: boolean;
}
export interface PlotStyle {
  mode: ColorMode;
  /** m/s. */
  budget: number;
  floor: number | null;
}
export interface PlotEvents {
  start(): void;
  /** The dot dragged to a departure (s TDB) and a flight time (s). */
  move(dep: number, tof: number): void;
  end(): void;
  /** An arrow key moved the dot by whole days on one axis; `repeat` while the key is held. */
  nudge(dep: number, tof: number, repeat: boolean): void;
  hover(cell: number | null): void;
}

let hatchTile: HTMLCanvasElement | null = null;
/** Diagonal hatching over a dark veil. */
function hatch(): HTMLCanvasElement {
  if (hatchTile) return hatchTile;
  const t = el('canvas', { width: 7, height: 7 });
  const c = t.getContext('2d')!;
  c.fillStyle = 'rgba(5,7,11,0.62)';
  c.fillRect(0, 0, 7, 7);
  c.strokeStyle = 'rgba(190,205,230,0.42)';
  c.beginPath();
  for (const o of [-7, 0, 7]) {
    c.moveTo(o - 1, 8);
    c.lineTo(o + 8, -1);
  }
  c.stroke();
  return (hatchTile = t);
}

function sized(cv: HTMLCanvasElement, w: number, h: number, dpr: number): CanvasRenderingContext2D {
  const W = Math.round(w * dpr);
  const H = Math.round(h * dpr);
  if (cv.width !== W || cv.height !== H) {
    cv.width = W;
    cv.height = H;
  }
  const c = cv.getContext('2d')!;
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.clearRect(0, 0, w, h);
  return c;
}

export class LegPlot {
  /** The canvas and, over its dot, the knob that takes keyboard focus. Sized so the plotting area is square. */
  readonly root: HTMLElement;
  readonly canvas: HTMLCanvasElement;
  private readonly knob: HTMLElement;
  /** Axes shown now; the grid drawn may still be an older window's, shifted into place. */
  win: GridWindow;
  grid: LegGrid | null = null;
  dragging = false;
  private style: PlotStyle | null = null;
  /** The grid's picture (heat, hatching, outlines) over its own window, redrawn only when it or the style changes. */
  private readonly base = el('canvas');
  private baseKey: unknown[] = [];
  private readonly heat = el('canvas');
  private readonly mask = el('canvas');
  private readonly veil = el('canvas');
  private dot: Dot = { dep: 0, tof: 0, total: NaN, flyable: false };

  constructor(leg: number, win: GridWindow, on: PlotEvents) {
    this.win = win;
    this.canvas = el('canvas', { className: 'pl-legplot', title: `Leg ${leg} porkchop plot`, ariaLabel: `Porkchop plot of leg ${leg}: departure date across, flight time up.` });
    this.canvas.setAttribute('role', 'img');
    this.knob = el('div', { className: 'pl-dot', tabIndex: 0, role: 'slider', ariaLabel: `Leg ${leg} dot: left and right arrows change the ${leg === 1 ? 'departure' : 'flyby'} date, up and down the flight time, a day at a time, ${KEY_DAYS[1]} days with Shift` });
    this.root = el('div', { className: 'pl-plot-box' }, this.canvas, this.knob);
    this.root.style.padding = `${PAD.t}px ${PAD.r}px ${PAD.b}px ${PAD.l}px`;
    this.knob.addEventListener('keydown', (e) => {
      const a = ARROWS[e.key];
      if (!a || e.ctrlKey || e.metaKey || e.altKey) return;
      e.preventDefault();
      const days = KEY_DAYS[e.shiftKey ? 1 : 0];
      if (!this.dragging) on.nudge(a[0] * days, a[1] * days, e.repeat);
    });
    let grab: { x: number; y: number; dep: number; tof: number } | null = null;
    const at = (e: PointerEvent) => {
      const r = this.canvas.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const move = (e: PointerEvent) => {
      const p = at(e);
      const g = this.geom();
      const w = this.win;
      const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
      if (grab) {
        // Whole days from where the dot was taken: a straight drag leaves the other axis exactly as it was.
        const dx = Math.round(g.dx(p.x) - g.dx(grab.x));
        const dy = Math.round(g.ty(p.y) - g.ty(grab.y));
        const d0 = timeDay(grab.dep);
        const t0 = grab.tof / DAY;
        on.move(grab.dep + Math.round(clamp(dx, w.x0 - d0, w.x0 + g.X - d0)) * DAY, grab.tof + Math.round(clamp(dy, w.y0 - t0, w.y0 + g.Y - t0)) * DAY);
      }
      const i = Math.round((clamp(g.dx(p.x), w.x0, w.x0 + g.X) - w.x0) / w.sx);
      const j = Math.round((clamp(g.ty(p.y), w.y0, w.y0 + g.Y) - w.y0) / w.sy);
      on.hover(j * w.nx + i);
    };
    this.canvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      // The arrow keys carry on from where the pointer leaves the dot.
      this.knob.focus({ preventScroll: true });
      const p = at(e);
      const g = this.geom();
      const near = Math.hypot(p.x - g.px(timeDay(this.dot.dep)), p.y - g.py(this.dot.tof / DAY)) <= GRAB;
      grab = near ? { ...p, dep: this.dot.dep, tof: this.dot.tof } : { ...p, dep: dayTime(Math.round(g.dx(p.x))), tof: Math.round(g.ty(p.y)) * DAY };
      this.dragging = true;
      this.canvas.setPointerCapture(e.pointerId);
      on.start();
      move(e);
    });
    // The press would move focus off the dot again.
    this.canvas.addEventListener('mousedown', (e) => e.preventDefault());
    this.canvas.addEventListener('pointermove', move);
    const end = () => {
      if (!grab) return;
      grab = null;
      this.dragging = false;
      on.end();
    };
    this.canvas.addEventListener('pointerup', end);
    this.canvas.addEventListener('pointercancel', end);
    this.canvas.addEventListener('pointerleave', () => {
      if (!grab) on.hover(null);
    });
  }

  /** CSS px <-> day number and flight time in days. */
  private geom(w = this.win) {
    const W = this.canvas.clientWidth;
    const H = this.canvas.clientHeight;
    const pw = Math.max(1, W - PAD.l - PAD.r);
    const ph = Math.max(1, H - PAD.t - PAD.b);
    const X = (w.nx - 1) * w.sx;
    const Y = (w.ny - 1) * w.sy;
    return {
      W, H, pw, ph, X, Y,
      px: (d: number) => PAD.l + ((d - w.x0) / X) * pw,
      py: (t: number) => PAD.t + ph - ((t - w.y0) / Y) * ph,
      dx: (x: number) => w.x0 + ((x - PAD.l) / pw) * X,
      ty: (y: number) => w.y0 + ((PAD.t + ph - y) / ph) * Y,
    };
  }

  /** The grid cell that shows the window's cell `c`, or -1 while the grid is still another window's. */
  gridCell(c: number): number {
    const a = this.win;
    const b = this.grid?.win;
    if (!b || a.sx !== b.sx || a.sy !== b.sy) return -1;
    const i = (c % a.nx) + (a.x0 - b.x0) / a.sx;
    const j = Math.floor(c / a.nx) + (a.y0 - b.y0) / a.sy;
    return i >= 0 && i < b.nx && j >= 0 && j < b.ny ? j * b.nx + i : -1;
  }

  /** The cheapest flyable cell of the grid, or -1 when there is none or the dot is already cheaper. */
  cheapest(): number {
    const g = this.grid;
    if (!g) return -1;
    const c = cheapestCell(g);
    return c >= 0 && !(this.dot.flyable && this.dot.total <= g.total[c]) ? c : -1;
  }

  draw(dot: Dot, style: PlotStyle): void {
    this.dot = dot;
    this.style = style;
    const g = this.geom();
    if (this.canvas.clientWidth < 80) return; // hidden, or not laid out yet
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const c = sized(this.canvas, g.W, g.H, dpr);
    c.fillStyle = 'rgba(0,0,0,0.35)';
    c.fillRect(PAD.l, PAD.t, g.pw, g.ph);
    const grid = this.grid;
    c.save();
    c.beginPath();
    c.rect(PAD.l, PAD.t, g.pw, g.ph);
    c.clip();
    if (grid && grid.win.sx === this.win.sx && grid.win.sy === this.win.sy) {
      this.drawBase(grid, g.W, g.H, dpr);
      c.drawImage(this.base, g.px(grid.win.x0) - PAD.l, g.py(grid.win.y0) - PAD.t - g.ph, g.W, g.H);
    }
    const x0 = this.win.x0;
    const dep = timeDay(dot.dep);
    const tof = dot.tof / DAY;
    const x = g.px(dep);
    const y = g.py(tof);
    // Where the dot is, CSS px: browser tests take hold of it there.
    this.canvas.dataset.dot = `${x.toFixed(1)},${y.toFixed(1)}`;
    this.knob.style.translate = `${x.toFixed(1)}px ${y.toFixed(1)}px`;
    // Same arrival date: departure + flight time is constant along this diagonal.
    c.setLineDash([5, 5]);
    c.lineWidth = 1.5;
    c.strokeStyle = 'rgba(255,255,255,0.85)';
    c.beginPath();
    c.moveTo(g.px(x0), g.py(dep + tof - x0));
    c.lineTo(g.px(x0 + g.X), g.py(dep + tof - x0 - g.X));
    c.stroke();
    c.setLineDash([]);
    c.lineWidth = 1;
    c.strokeStyle = 'rgba(255,255,255,0.45)';
    c.beginPath();
    c.moveTo(x, PAD.t);
    c.lineTo(x, g.H);
    c.moveTo(0, y);
    c.lineTo(g.W, y);
    c.stroke();
    const at = this.cheapest();
    if (grid && at >= 0) {
      const i = at % grid.win.nx;
      const bx = g.px(grid.win.x0 + i * grid.win.sx);
      const by = g.py(grid.win.y0 + ((at - i) / grid.win.nx) * grid.win.sy);
      for (const [col, lw] of [[DARK, 5], [GREEN, 2]] as const) {
        c.strokeStyle = col;
        c.lineWidth = lw;
        c.beginPath();
        c.moveTo(bx - 5, by - 5);
        c.lineTo(bx + 5, by + 5);
        c.moveTo(bx + 5, by - 5);
        c.lineTo(bx - 5, by + 5);
        c.stroke();
      }
    }
    c.beginPath();
    c.arc(x, y, 8, 0, 2 * Math.PI);
    c.fillStyle = '#fff';
    c.fill();
    c.lineWidth = 3;
    c.strokeStyle = DARK;
    c.stroke();
    c.restore();
    c.lineWidth = 1;
    c.strokeStyle = 'rgba(140,160,190,0.5)';
    c.strokeRect(PAD.l, PAD.t, g.pw, g.ph);
    this.axes(c, g);
  }

  /** What a screen reader says the dot is at: flight time in whole days within the plot's axis, and both dates as text. */
  setValue(days: number, text: string): void {
    const w = this.win;
    for (const [k, v] of [['valuemin', w.y0], ['valuemax', w.y0 + (w.ny - 1) * w.sy], ['valuenow', days], ['valuetext', text]] as const) {
      if (this.knob.getAttribute(`aria-${k}`) !== String(v)) this.knob.setAttribute(`aria-${k}`, String(v));
    }
  }

  private axes(c: CanvasRenderingContext2D, g: ReturnType<LegPlot['geom']>): void {
    const w = this.win;
    c.fillStyle = '#98a4b4';
    c.font = '12px ui-monospace, SFMono-Regular, Menlo, monospace';
    c.textAlign = 'center';
    let last = -Infinity;
    for (const t of monthTicks(dayTime(w.x0), dayTime(w.x0 + g.X))) {
      const x = g.px(timeDay(t.t));
      const half = c.measureText(t.label).width / 2;
      if (x - half < Math.max(last + 8, 0) || x + half > g.W) continue;
      c.fillText(t.label, x, g.H - 10);
      last = x + half;
    }
    c.textAlign = 'right';
    const step = dayStep(g.Y);
    for (let t = Math.ceil(w.y0 / step) * step; t <= w.y0 + g.Y; t += step) c.fillText(`${t} d`, PAD.l - 5, Math.min(g.H - PAD.b, Math.max(PAD.t + 8, g.py(t) + 4)));
  }

  private drawBase(g: LegGrid, W: number, H: number, dpr: number): void {
    const s = this.style!;
    const key = [g, s.mode, s.budget, s.floor, W, H, dpr];
    if (key.every((v, i) => v === this.baseKey[i])) return;
    this.baseKey = key;
    const c = sized(this.base, W, H, dpr);
    const { nx, ny } = g.win;
    const f = s.mode === 'chain' ? g.total : g.vOut;
    let lo = s.floor ?? 0;
    if (s.mode === 'leg') lo = f.reduce((a, v) => (v < a ? v : a), Infinity);
    const span = s.mode === 'chain' ? CHAIN_SPAN : LEG_SPAN;
    for (const cv of [this.heat, this.mask]) {
      cv.width = nx;
      cv.height = ny;
    }
    const hc = this.heat.getContext('2d')!;
    const mc = this.mask.getContext('2d')!;
    const im = hc.createImageData(nx, ny);
    const mm = mc.createImageData(nx, ny);
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const q = j * nx + i;
        if (!Number.isFinite(f[q])) continue;
        const o = 4 * ((ny - 1 - j) * nx + i);
        const [r, gg, b] = viridis((f[q] - lo) / span);
        im.data[o] = r;
        im.data[o + 1] = gg;
        im.data[o + 2] = b;
        im.data[o + 3] = 255;
        mm.data[o + 3] = g.low[q] ? 255 : 0;
      }
    }
    hc.putImageData(im, 0, 0);
    mc.putImageData(mm, 0, 0);
    const pw = W - PAD.l - PAD.r;
    const ph = H - PAD.t - PAD.b;
    const cw = pw / (nx - 1);
    const ch = ph / (ny - 1);
    // Cell centers on the axes' values: the picture reaches half a cell past the plot (clipped when drawn).
    const box = [PAD.l - cw / 2, PAD.t - ch / 2, pw + cw, ph + ch] as const;
    c.imageSmoothingQuality = 'high';
    c.drawImage(this.heat, ...box);
    const h = sized(this.veil, W, H, 1);
    h.globalCompositeOperation = 'source-over';
    h.fillStyle = h.createPattern(hatch(), 'repeat')!;
    h.fillRect(0, 0, W, H);
    h.globalCompositeOperation = 'destination-in';
    h.drawImage(this.mask, ...box);
    c.drawImage(this.veil, 0, 0, W, H);
    const line = (field: ArrayLike<number>, level: number, strokes: readonly (readonly [string, number])[]) => {
      const seg = contour(field, nx, ny, level);
      c.beginPath();
      for (let q = 0; q < seg.length; q += 4) {
        c.moveTo(PAD.l + seg[q] * cw, PAD.t + ph - seg[q + 1] * ch);
        c.lineTo(PAD.l + seg[q + 2] * cw, PAD.t + ph - seg[q + 3] * ch);
      }
      for (const [col, lw] of strokes) {
        c.strokeStyle = col;
        c.lineWidth = lw;
        c.stroke();
      }
    };
    if (s.mode === 'leg') {
      if (Number.isFinite(lo)) for (const v of contourLevels(lo, lo + LEG_SPAN, 7)) line(f, v, [['rgba(255,255,255,0.22)', 1]]);
      if (g.leg > 0) line(g.match, 0, [[DARK, 5], ['#fff', 2.5]]);
    }
    line(outlineField(g, s.budget), s.budget, [[DARK, 4.5], [GREEN, 2]]);
  }
}
