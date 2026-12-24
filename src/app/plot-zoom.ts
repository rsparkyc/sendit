/**
 * Zooming a date plot with the wheel, pure (no DOM): whether a wheel event zooms or scrolls, how far it zooms, and an axis's range zoomed about
 * the pointer, moved, kept within its limits, and eased toward where it is going. Shared by the Transfer porkchop
 * (planner-ui.ts) and the Flyby chain's plots (chain-plot.ts); any unit (seconds, days).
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
/** A pointer that has moved this far since the wheel began to turn was moved on purpose, px. */
const MOVED_PX = 16;

/** The plot under the pointer: where it is, and whether it takes the wheel alone or only with Ctrl or ⌘ (or a pinch). */
export interface WheelPlot {
  rect: { left: number; right: number; top: number; bottom: number };
  needsKey: boolean;
}

/**
 * Whether the wheel zooms a plot or scrolls the window. What it does when it begins to turn it does until it rests: a
 * plot that slides under the pointer does not stop a scroll, and a zoom does not run on into scrolling. Only Ctrl or
 * ⌘, or a pointer moved onto a plot from outside it, turns a scroll into a zoom under way.
 */
export class WheelTurn {
  private last = -Infinity;
  private from = { x: 0, y: 0 };
  private zooming = false;

  /** What to do with a wheel event: 'hold' is neither (the end of a zoom, no longer on a plot or without its key). */
  use(e: Pick<WheelEvent, 'timeStamp' | 'clientX' | 'clientY' | 'ctrlKey' | 'metaKey' | 'cancelable'>, plot: WheelPlot | null): 'zoom' | 'scroll' | 'hold' {
    const key = e.ctrlKey || e.metaKey;
    const zooms = plot !== null && (key || !plot.needsKey);
    if (e.timeStamp - this.last >= REST_MS) {
      this.zooming = zooms;
      this.from = { x: e.clientX, y: e.clientY };
    } else if (!this.zooming && zooms) {
      const { x, y } = this.from;
      const r = plot.rect;
      const outside = x < r.left || x > r.right || y < r.top || y > r.bottom;
      this.zooming = key || (outside && Math.hypot(e.clientX - x, e.clientY - y) > MOVED_PX);
    }
    this.last = e.timeStamp;
    // (A browser already scrolling on its own does not let go: zooming as well would do both.)
    if (!e.cancelable) this.zooming = false;
    return !this.zooming ? 'scroll' : zooms ? 'zoom' : 'hold';
  }
}

/** The range moved, not resized, to lie within the limits (from the low end, if it is longer than they are). */
function within([a, b]: Span, L: AxisLimits): Span {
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
