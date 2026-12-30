/**
 * Sliding a maneuver node along the drawn trajectory (pure).
 *
 * A click picks whichever trajectory point is nearest the pointer. A drag must not: where revolutions of a
 * precessing orbit are drawn close together or cross (an edge-on view), the nearest point can sit on another
 * revolution, and the node would leap a whole orbit. During a drag the search is confined to the stretch of
 * path around the node's current sample, walking outward in both directions only as far as `maxArc` px of
 * drawn (screen) path. The node therefore moves continuously; reaching the next revolution means dragging it
 * all the way round. When the pointer wanders far from the path the node stays at the best point in reach.
 */

/** Projected sample: screen position, or null where it is not drawn / not hit-testable (behind a body, off camera). */
export type ScreenPt = { x: number; y: number } | null;

/** Index of the sample at or just before time t in ascending `times` (0 if t precedes them all). */
export function sampleIndexAt(times: ArrayLike<number>, t: number): number {
  let lo = 0, hi = times.length - 1;
  if (hi < 0) return -1;
  if (t <= times[0]) return 0;
  if (t >= times[hi]) return hi;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (times[m] <= t) lo = m;
    else hi = m;
  }
  return t - times[lo] <= times[hi] - t ? lo : hi;
}

/**
 * The sample a drag moves to: the one nearest (px, py) among those reachable from `from` along at most `maxArc`
 * px of drawn path (summed screen distance between successive drawn samples). Hidden samples are passed over
 * (they add no arc, but cannot be chosen); a run of more than `maxHidden` hidden samples ends the walk, so a
 * node does not tunnel through a body to the far side. Returns `from` when nothing in reach is drawn.
 */
export function dragSampleIndex(pts: (i: number) => ScreenPt, count: number, from: number, px: number, py: number, maxArc: number, maxHidden = 64): number {
  if (count <= 0) return -1;
  from = Math.max(0, Math.min(count - 1, from));
  let best = from;
  let bestD = Infinity;
  const p0 = pts(from);
  if (p0) bestD = (p0.x - px) ** 2 + (p0.y - py) ** 2;
  for (const step of [1, -1]) {
    let prev = p0;
    let arc = 0;
    let hidden = 0;
    for (let i = from + step; i >= 0 && i < count; i += step) {
      const p = pts(i);
      if (!p) {
        if (++hidden > maxHidden) break;
        continue;
      }
      hidden = 0;
      if (prev) arc += Math.hypot(p.x - prev.x, p.y - prev.y);
      prev = p;
      if (arc > maxArc) break;
      const d = (p.x - px) ** 2 + (p.y - py) ** 2;
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
  }
  return best;
}

/**
 * How far along the drawn path a step of a slow drag reaches, px. Successive samples drawn farther apart than this are slid
 * between, as no step would get from one to the next (#231); closer ones are picked whole.
 */
export const LONG_SEGMENT = 48;

/**
 * How far along the drawn path one drag step may reach, px: `min` plus twice the pointer's movement since the
 * previous step, so a quick flick still follows while a revolution drawn right next to the node (a whole orbit's
 * drawn length away along the path) stays out of reach. Measured from the previous pointer, not the node, so a
 * pointer wandering far from the path does not widen the reach.
 */
export function dragReach(prevX: number, prevY: number, px: number, py: number, min = LONG_SEGMENT): number {
  return min + 2 * Math.hypot(px - prevX, py - prevY);
}

/**
 * Where a drag stands around sample `i`, as a fractional sample index: `i` itself, or a point between it and a
 * neighbor when the line between them is drawn longer than `long` px. With the camera close the samples lie farther
 * apart than a drag step reaches (dragReach), and a node that could only sit on samples would not move at all.
 * `pts` takes fractional indices, on the straight line drawn between two samples.
 */
export function slideFromSample(pts: (f: number) => ScreenPt, count: number, i: number, px: number, py: number, long = LONG_SEGMENT): number {
  const p = pts(i);
  if (!p) return i;
  const d2 = (f: number): number => {
    const q = pts(f);
    return q ? (q.x - px) ** 2 + (q.y - py) ** 2 : Infinity;
  };
  let best = i;
  let bestD = d2(i);
  for (const j of [i - 1, i + 1]) {
    const q = j >= 0 && j < count ? pts(j) : null;
    if (!q || Math.hypot(q.x - p.x, q.y - p.y) <= long) continue;
    // Along a straight line the distance to the pointer falls, then rises, whatever the perspective.
    let lo = Math.min(i, j), hi = Math.max(i, j);
    for (let k = 0; k < 40; k++) {
      const a = lo + (hi - lo) / 3, b = hi - (hi - lo) / 3;
      if (d2(a) <= d2(b)) hi = b;
      else lo = a;
    }
    const f = (lo + hi) / 2;
    const d = d2(f);
    if (d < bestD) {
      bestD = d;
      best = f;
    }
  }
  return best;
}
