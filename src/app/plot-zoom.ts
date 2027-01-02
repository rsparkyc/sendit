/**
 * What a porkchop plot (porkchop-plot.ts) shows and how that changes, pure (no DOM): whether a wheel event zooms or
 * scrolls, an axis's range zoomed about the pointer, moved, kept within its limits and eased toward where it is
 * going, a box or a point turned into axes, the steps back, and where the label by the pointer goes. Any unit.
 */

/** What an axis shows: its first and last value. */
export type Span = readonly [number, number];

export interface AxisLimits {
  /** First and last value it may show. */
  lo: number;
  hi: number;
  /** Narrowest and widest range. */
  min: number;
  max: number;
}

/** CSS px a line and a page of wheel travel stand for (deltaMode 1 and 2; Firefox turns a notch into lines). */
const LINE_PX = 33;
const PAGE_PX = 400;
/** Zoom per px of travel (a notch of 100 to 120 px: about 1.2 times), as on the map. */
const PER_PX = 0.0015;
/** The same for a trackpad pinch, whose deltas (sent with ctrlKey) are a few px, up to this much an event: past it, it is Ctrl with a real wheel. */
const PER_PINCH_PX = 0.01;
const MAX_PINCH = 0.15;
/** Most one event zooms. */
const MAX_STEP = 0.3;

/** Factor the range on screen grows by for a wheel event: above 1 zooms out, below 1 zooms in, 1 for a sideways scroll. */
export function wheelFactor(e: Pick<WheelEvent, 'deltaY' | 'deltaMode' | 'ctrlKey'>): number {
  const px = e.deltaY * (e.deltaMode === 1 ? LINE_PX : e.deltaMode === 2 ? PAGE_PX : 1);
  const plain = Math.abs(px) * PER_PX;
  const x = e.ctrlKey ? Math.max(plain, Math.min(MAX_PINCH, Math.abs(px) * PER_PINCH_PX)) : plain;
  return Math.exp(Math.sign(px) * Math.min(MAX_STEP, x));
}

/** A wheel that has not turned for this long has come to rest: the next turn is a new one, ms. */
export const REST_MS = 200;

/**
 * Whether the wheel zooms a plot or scrolls the window: over a plot with Ctrl or ⌘ (or a pinch) it zooms. What it does
 * when it begins to turn it does until it rests, so a zoom does not run on into scrolling when the key is let go or the
 * pointer leaves the plot. Only the key, pressed over a plot, turns a scroll into a zoom under way.
 */
export class WheelTurn {
  private last = -Infinity;
  private zooming = false;
  /** The last event began a turn. */
  began = false;

  /** What to do with a wheel event: 'hold' is neither (the end of a zoom, no longer on a plot or without its key). */
  use(e: Pick<WheelEvent, 'timeStamp' | 'ctrlKey' | 'metaKey' | 'cancelable'>, onPlot: boolean): 'zoom' | 'scroll' | 'hold' {
    const zooms = onPlot && (e.ctrlKey || e.metaKey);
    this.began = e.timeStamp - this.last >= REST_MS;
    this.zooming = zooms || (this.zooming && !this.began);
    this.last = e.timeStamp;
    // (A browser already scrolling on its own does not let go: zooming as well would do both.)
    if (!e.cancelable) this.zooming = false;
    return !this.zooming ? 'scroll' : zooms ? 'zoom' : 'hold';
  }
}

/** The range moved, not resized, to lie within the limits (from the low end, if it is longer than they are). */
function within([a, b]: Span, L: AxisLimits): Span {
  // (All there is, to rounding: exactly that, or a drag of the whole plot, which cannot move, would count as one.)
  if (Math.abs(b - a - (L.hi - L.lo)) <= 1e-9 * (L.hi - L.lo)) return [L.lo, L.hi];
  const d = a < L.lo || b - a > L.hi - L.lo ? L.lo - a : b > L.hi ? L.hi - b : 0;
  return d === 0 ? [a, b] : [a + d, b + d];
}

/**
 * `r` made `k` times as long with `at` staying where it is on the axis. At the narrowest or widest range it stops
 * there; at the end of what may be shown the range slides along it instead, so the other side keeps opening up. A
 * range already past a limit (typed dates) is not pulled back by zooming the other way. `f`: where along the axis
 * `at` is to end up, if not where `r` has it (the picture is still gliding to `r`).
 */
export function zoomSpan(r: Span, at: number, k: number, L: AxisLimits, f = (at - r[0]) / (r[1] - r[0])): Span {
  const s = r[1] - r[0];
  const want = s * k;
  const n = k < 1 ? Math.max(want, Math.min(s, L.min)) : Math.min(want, Math.max(s, Math.min(L.max, L.hi - L.lo)));
  if (n === s) return r;
  return within([at - f * n, at + (1 - f) * n], L);
}

/** `r` moved by `d`, as far as the limits allow. */
export function panSpan(r: Span, d: number, L: AxisLimits): Span {
  return within([r[0] + d, r[1] + d], L);
}

/** Time constant of the glide from one zoom to the next, ms: a notch reads as a movement, a trackpad stays direct. */
const GLIDE_MS = 35;

/**
 * `from` on its way to `to` after `dt` ms, and exactly `to` once the difference is under `eps` of its length. Both
 * ends move by the same fraction, so a value that is at the same place in both ranges stays there all the way.
 */
export function glide(from: Span, to: Span, dt: number, eps = 1e-3): Span {
  const u = 1 - Math.exp(-dt / GLIDE_MS);
  const a = from[0] + (to[0] - from[0]) * u;
  const b = from[1] + (to[1] - from[1]) * u;
  const near = eps * (to[1] - to[0]);
  return Math.abs(to[0] - a) < near && Math.abs(to[1] - b) < near ? to : [a, b];
}

/** A place on a plot, in the units of its axes. */
export interface PlotPoint {
  x: number;
  y: number;
}
/** What a plot's axes show. */
export interface PlotView {
  x: Span;
  y: Span;
}
export interface PlotLimits {
  x: AxisLimits;
  y: AxisLimits;
}

export const inView = (v: PlotView, p: PlotPoint): boolean => p.x >= v.x[0] && p.x <= v.x[1] && p.y >= v.y[0] && p.y <= v.y[1];
export const sameView = (a: PlotView, b: PlotView): boolean => a === b || [0, 1].every((i) => a.x[i] === b.x[i] && a.y[i] === b.y[i]);

/** The axes for a box drawn on the plot: no narrower than the limits allow. Null when `now` is as close as it goes already. */
export function boxView(box: PlotView, now: PlotView, L: PlotLimits): PlotView | null {
  const closest = (r: Span, l: AxisLimits) => r[1] - r[0] <= l.min * (1 + 1e-9);
  if (closest(now.x, L.x) && closest(now.y, L.y)) return null;
  const axis = ([a, b]: Span, l: AxisLimits): Span => {
    const pad = Math.max(0, l.min - (b - a)) / 2;
    return within([a - pad, b + pad], l);
  };
  return { x: axis(box.x, L.x), y: axis(box.y, L.y) };
}

/** Part of an axis kept between a revealed point and the axis's ends. */
const MARGIN = 5 / 63;

/** Axes moved, no farther than needed, so that a point is clear of their ends; the same object when it already is. */
export function revealView(v: PlotView, p: PlotPoint, L: PlotLimits): PlotView {
  const axis = (r: Span, at: number, l: AxisLimits): Span => {
    const m = (r[1] - r[0]) * MARGIN;
    const d = at < r[0] + m ? at - m - r[0] : at > r[1] - m ? at + m - r[1] : 0;
    if (d === 0) return r;
    const to = panSpan(r, d, l);
    return to[0] === r[0] ? r : to;
  };
  const x = axis(v.x, p.x, L.x);
  const y = axis(v.y, p.y, L.y);
  return x === v.x && y === v.y ? v : { x, y };
}

/** Axes with all these points in them; the same object when they are. Each axis moves no farther than needed, and gets longer only when they do not fit. */
export function fitView(v: PlotView, points: readonly PlotPoint[], L: PlotLimits): PlotView {
  const axis = (r: Span, at: readonly number[], l: AxisLimits): Span => {
    const lo = Math.min(...at), hi = Math.max(...at);
    if (!at.length || (lo >= r[0] && hi <= r[1])) return r;
    const size = Math.min(l.max, Math.max(r[1] - r[0], (hi - lo) / (1 - 2 * MARGIN)));
    // (Exactly: it is then not zoomed.)
    if (size >= l.max) return [l.lo, l.hi];
    const m = size * MARGIN;
    // (The place nearest to where it was, of those that have them all clear of the ends.)
    const from = Math.max(hi + m - size, Math.min(lo - m, (r[0] + r[1] - size) / 2));
    const start = Math.max(l.lo, Math.min(l.hi - size, from));
    return [start, start + size];
  };
  const x = axis(v.x, points.map((p) => p.x), L.x);
  const y = axis(v.y, points.map((p) => p.y), L.y);
  return x === v.x && y === v.y ? v : { x, y };
}

/**
 * The axes of a map (one scale both ways) whose picture goes from one size to another, px: the same place in its middle, and as much from end
 * to end of the shorter side. So the whole map stays the whole map, and back at the first size it is as it was.
 */
export function resizedView({ x, y }: PlotView, was: { w: number; h: number }, now: { w: number; h: number }, L: PlotLimits): PlotView {
  const k = ((x[1] - x[0]) / was.w) * (Math.min(was.w, was.h) / Math.min(now.w, now.h)) / 2;
  const axis = ([a, b]: Span, size: number, l: AxisLimits): Span => within([(a + b) / 2 - k * size, (a + b) / 2 + k * size], l);
  return { x: axis(x, now.w, L.x), y: axis(y, now.h, L.y) };
}

/** The value nearest to `v` among v0, v0 + step, v0 - step, ... that lies in [lo, hi]; NaN when none does. */
export function snapStep(v: number, v0: number, step: number, lo: number, hi: number): number {
  const eps = 1e-9;
  const k = Math.max(Math.ceil((lo - v0) / step - eps), Math.min(Math.floor((hi - v0) / step + eps), Math.round((v - v0) / step)));
  const out = v0 + k * step;
  return out > hi + eps * step ? NaN : out;
}

/**
 * The axes shown before the ones now, to go back to; the first are the plot's own ("home"). A box or a drag is a step
 * each; the wheel is one step however often it turns, until something else is done.
 */
export class ZoomHistory {
  private past: PlotView[] = [];
  private last: 'wheel' | 'pan' | 'box' | null = null;

  /** The axes to reset to, or null when they are the ones there are. */
  get home(): PlotView | null {
    return this.past[0] ?? null;
  }

  /** `now` is about to be zoomed or moved. */
  leave(now: PlotView, how: 'wheel' | 'pan' | 'box'): void {
    if (how !== 'wheel' || this.last !== 'wheel') this.past.push(now);
    this.last = how;
  }

  /** The step just made was given up. */
  forget(): void {
    this.past.pop();
    this.last = null;
  }

  /** The step "Zoom out" goes back to: the latest with more in it than `now`, or as much elsewhere. -1: none. */
  private before(now: PlotView): number {
    const more = (a: Span, b: Span) => (a[1] - a[0]) / (b[1] - b[0]) - 1;
    for (let i = this.past.length - 1; i >= 0; i--) {
      const x = more(this.past[i].x, now.x), y = more(this.past[i].y, now.y);
      if (x > 1e-9 || y > 1e-9 || (x > -1e-9 && y > -1e-9 && !sameView(this.past[i], now))) return i;
    }
    return -1;
  }

  canGoBack(now: PlotView): boolean {
    return this.before(now) >= 0;
  }

  /** Go back one step, or `home`; the axes to show, or null when there are none to go back to. */
  back(now: PlotView, home = false): PlotView | null {
    const i = home ? 0 : this.before(now);
    const to = this.past[i];
    if (!to) return null;
    this.past.length = i;
    this.last = null;
    return to;
  }

  /** The picture has another size: the same steps, in axes for that. */
  refit(to: (v: PlotView) => PlotView): void {
    this.past = this.past.map(to);
  }

  clear(): void {
    this.past = [];
    this.last = null;
  }
}

/** Free space between the pointer and its label, and around what the label must not cover, px. */
const GAP = 14;
const CLEAR = 10;

/** Top left corner of the label by the pointer: inside `area`, off the pointer, and off as many of `avoid` (what matters most first) as it can. */
export function labelSpot(at: PlotPoint, avoid: readonly PlotPoint[], size: { w: number; h: number }, area: { l: number; t: number; r: number; b: number }): PlotPoint {
  const { w, h } = size;
  const left = at.x - GAP - w, right = at.x + GAP, above = at.y - GAP - h, below = at.y + GAP;
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  const spots = [[right, below], [left, below], [right, above], [left, above], [at.x - w / 2, below], [at.x - w / 2, above], [right, at.y - h / 2], [left, at.y - h / 2]]
    .map(([x, y]) => ({ x: clamp(x, area.l, area.r - w), y: clamp(y, area.t, area.b - h) }));
  const covers = (s: PlotPoint, p: PlotPoint) => p.x > s.x - CLEAR && p.x < s.x + w + CLEAR && p.y > s.y - CLEAR && p.y < s.y + h + CLEAR;
  for (let n = avoid.length; n >= 0; n--) {
    const s = spots.find((s) => !covers(s, at) && !avoid.slice(0, n).some((p) => covers(s, p)));
    if (s) return s;
  }
  return spots[0];
}
