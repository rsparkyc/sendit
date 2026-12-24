/**
 * Zooming a date plot with the wheel, pure (no DOM): how far a wheel event zooms, and an axis's range zoomed about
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
/** The same for a trackpad pinch, whose deltas (sent with ctrlKey) are a few px. */
const PER_PINCH_PX = 0.01;
/** Most one event zooms: Ctrl with a notched wheel looks like a huge pinch. */
const MAX_STEP = 0.3;

/** Factor the range on screen grows by for a wheel event: above 1 zooms out, below 1 zooms in, 1 for a sideways scroll. */
export function wheelFactor(e: Pick<WheelEvent, 'deltaY' | 'deltaMode' | 'ctrlKey'>): number {
  const px = e.deltaY * (e.deltaMode === 1 ? LINE_PX : e.deltaMode === 2 ? PAGE_PX : 1);
  const x = px * (e.ctrlKey ? PER_PINCH_PX : PER_PX);
  return Math.exp(Math.max(-MAX_STEP, Math.min(MAX_STEP, x)));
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
