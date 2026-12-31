/**
 * The timeline's scale (timeline.ts): the one mapping between a time and a place on the track, and where its window
 * goes. Pure: no DOM. Times are absolute s, a window [w0, w1] is the part of the flight shown, x is px from the
 * track's left edge.
 */
export type Span = readonly [number, number];

/** Shift a window to lie inside [a, b], keeping its width (up to b - a). */
export function clampWindow(w0: number, w1: number, a: number, b: number): [number, number] {
  const span = Math.min(b - a, w1 - w0);
  let s = Math.max(a, Math.min(w0, b - span));
  if (!Number.isFinite(s)) s = a;
  return [s, s + span];
}

/** Where time t is, px. */
export const xOf = (t: number, [w0, w1]: Span, width: number): number => ((t - w0) / (w1 - w0)) * width;

/** The time at x. */
export const timeAt = (x: number, [w0, w1]: Span, width: number): number => w0 + (x / Math.max(1, width)) * (w1 - w0);

/** The time a drag to x sets: it stops at the window's edges, so that the window never has to follow it. */
export const scrubTime = (x: number, win: Span, width: number): number => Math.max(win[0], Math.min(win[1], timeAt(x, win, width)));

/** Which side of the window t is off: -1 before it, 1 after it, 0 in it (its edges too, whatever the rounding). */
export function sideOf(t: number, [w0, w1]: Span): -1 | 0 | 1 {
  const eps = 1e-6 * (w1 - w0);
  return t < w0 - eps ? -1 : t > w1 + eps ? 1 : 0;
}

/** The window after the playhead has moved to t: the same while t is in it, else moved so that t is a tenth in from the edge it left by. */
export function followWindow(win: Span, t: number, [a, b]: Span): [number, number] {
  const side = sideOf(t, win), span = win[1] - win[0];
  if (!side || t < a || t > b) return [win[0], win[1]];
  const w0 = side < 0 ? t - 0.1 * span : t - 0.9 * span;
  return clampWindow(w0, w0 + span, a, b);
}

/** The window moved, as wide as it is, to have t in its middle. */
export function centerWindow(win: Span, t: number, [a, b]: Span): [number, number] {
  const half = (win[1] - win[0]) / 2;
  return clampWindow(t - half, t + half, a, b);
}

/** What the zoom buttons keep in place: the playhead, or the middle of the window when the playhead is out of view. */
export const zoomCenter = (win: Span, t: number): number => (sideOf(t, win) ? (win[0] + win[1]) / 2 : t);

/**
 * The time a key moves the playhead to, or null: not one of its keys. Left / Right a pixel of the track (Shift: ten),
 * Page Up / Down a tenth of the window, Home / End the ends of the flight.
 */
export function keyTime(key: string, shift: boolean, t: number, win: Span, width: number, [a, b]: Span): number | null {
  const px = ((win[1] - win[0]) / Math.max(1, width)) * (shift ? 10 : 1), page = (win[1] - win[0]) / 10;
  const by = ({ ArrowLeft: -px, ArrowDown: -px, ArrowRight: px, ArrowUp: px, PageDown: -page, PageUp: page } as Record<string, number>)[key];
  const to = key === 'Home' ? a : key === 'End' ? b : by === undefined ? null : t + by;
  return to === null ? null : Math.max(a, Math.min(b, to));
}

/** The window's box on the overview strip is never narrower than this, px: it must be seen, and taken with a mouse. */
export const MIN_BOX = 10;

/**
 * The window's box on the overview strip, px, as it is drawn and grabbed. One that is drawn wider than its part of the
 * flight goes the way that is left to it, as the thumb of a scroll bar does: at the ends of the flight it is at the ends
 * of the strip, and never beyond.
 */
export function overviewBox(win: Span, [a, b]: Span, width: number): { x: number; w: number } {
  const span = win[1] - win[0], w = Math.min(width, Math.max(MIN_BOX, (span / (b - a)) * width));
  return { x: b - a > span ? ((win[0] - a) / (b - a - span)) * (width - w) : 0, w };
}

/** The window, as wide as it is, whose box has its left edge at x; the box stops at the strip's ends. */
export function overviewWindow(x: number, win: Span, [a, b]: Span, width: number): [number, number] {
  const span = win[1] - win[0], way = width - overviewBox(win, [a, b], width).w;
  const w0 = way > 0 ? a + (x / way) * (b - a - span) : a;
  return clampWindow(w0, w0 + span, a, b);
}
