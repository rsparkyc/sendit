/**
 * Sliding a maneuver node along the drawn way of its burn (pure).
 *
 * A click picks whichever trajectory point is nearest the pointer. A drag must not: where revolutions of a
 * precessing orbit are drawn close together or cross (an edge-on view), the nearest point can sit on another
 * revolution, and the node would leap a whole orbit. So a drag goes along the way from where the node is, to the first
 * place on it that is nearest the pointer, and at most `reach` px of drawn (screen) way at a step (`slideAlong`).
 *
 * Whether the way is seen there does not matter: a node behind a body slides on as one before it does. With both halves of an
 * orbit in play the pointer alone does not say which is meant: at the limb the two meet, and seen edge-on they are one
 * line. What tells is the way the node has been going (`Slide`): a pointer that turns back at the limb takes it on around it.
 */

/** Projected sample: screen position, or null where there is none (behind the camera). */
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
 * How far along the drawn path a step of a slow drag reaches, px. A place asked for between two
 * samples drawn farther apart than this is on the line between them (#231); closer ones are taken whole.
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

/** What a drag has done so far: the direction it goes along the way (1 on, -1 back, 0 not known yet), and how far it has gone against that since, px. */
export interface Slide {
  dir: -1 | 0 | 1;
  back: number;
}

/** Where the way bends back on itself, and getting there takes the node no more than this farther from the pointer, px, is a limb it may be meant to go around. */
const FOLD = 14;
/** Going back this far, px, with such a fold just ahead: the pointer has turned there, and is not only unsteady. */
const TURNED = 4;
/** Going back this far, px, and as far as the pointer is from it, the drag has changed direction (well inside an orbit the nearest place slips to and fro). */
const REVERSED = 12;
/** The other side of a fold is as good a place if it is no more than this farther from the pointer, px. */
const SIDE = 12;
/** A rise in the distance to the pointer no longer than this along the way, px, is not the end of a descent. */
const RIPPLE = 3;
/** A node farther than this from the pointer, px, goes on to the other side of its orbit when the pointer is there (across the body, or around it). */
const ACROSS = 40;
/** A run of more samples than this behind the camera ends the way. */
const MAX_GONE = 100;

type Place = { f: number; d: number; arc: number };

/**
 * Where a drag step takes the node from `from` (a fractional sample index, as the result), with the pointer at (px, py). `pts` takes
 * fractional indices, on the straight line drawn between two samples. `slide` is the drag's own, kept from step to step.
 *  - On, in the direction it is going, down to the first place nearest the pointer. Never over a stretch farther from it, which would be
 *    a leap to the other half of the orbit or to another revolution.
 *  - Back, when that is where the pointer is; but if it has turned at a fold just ahead (a limb), on around that.
 *  - Toward the other side of the orbit, when the pointer is far from here and near there.
 */
export function slideAlong(pts: (f: number) => ScreenPt, count: number, from: number, px: number, py: number, reach: number, slide: Slide): number {
  if (count <= 0) return -1;
  from = Math.max(0, Math.min(count - 1, from));
  const start = pts(from);
  if (!start) return from;
  const away = (p: { x: number; y: number }): number => Math.hypot(p.x - px, p.y - py);
  const here: Place = { f: from, d: away(start), arc: 0 };

  /** The way from the node in one direction: `visit` gets each piece of it, the nearest place on that (within `max` px of way) and its end. */
  const walk = (dir: 1 | -1, max: number, visit: (near: Place, end: Place, p: { x: number; y: number }) => boolean): void => {
    let prev = start, f = from, arc = 0, gone = 0;
    for (let i = dir > 0 ? Math.floor(from) + 1 : Math.ceil(from) - 1; i >= 0 && i < count; i += dir) {
      const p = pts(i);
      if (!p) {
        if (++gone > MAX_GONE) return;
        continue;
      }
      const dx = p.x - prev.x, dy = p.y - prev.y, l = Math.hypot(dx, dy), last = arc + l >= max;
      const to = last && l > 0 ? (max - arc) / l : 1;
      const u = l > 0 ? Math.max(0, Math.min(to, ((px - prev.x) * dx + (py - prev.y) * dy) / (l * l))) : 1;
      // (Over a gap behind the camera there is no line to be on: only its far end.)
      const place = (v: number): Place => ({ f: gone && v < 1 ? f : f + v * (i - f), d: away({ x: prev.x + v * dx, y: prev.y + v * dy }), arc: arc + v * l });
      if (!visit(place(u), place(to), p) || last) return;
      prev = p;
      f = i;
      arc += l;
      gone = 0;
    }
  };
  /** Down from the node to the first place nearest the pointer. */
  const down = (dir: 1 | -1): Place => {
    let best = here;
    walk(dir, reach, (near, end) => {
      if (near.d < best.d - 1e-6) best = near;
      return end.arc - best.arc <= RIPPLE;
    });
    return best;
  };
  /** On around a fold that is just ahead, down to the first place nearest the pointer; null: none there. */
  const around = (dir: 1 | -1): Place | null => {
    let top = here, best: Place | null = null;
    walk(dir, reach, (near, end) => {
      if (!best) {
        if (end.d >= top.d) {
          top = end;
          return top.d - here.d <= FOLD;
        }
        best = near.arc >= top.arc ? near : end;
      } else if (near.d < best.d - 1e-6) best = near;
      return end.arc - best.arc <= RIPPLE;
    });
    return best;
  };
  /** Whether the pointer is by the other side of the orbit: within a turn of the way on, a place is far nearer to it than `d`. */
  const across = (dir: 1 | -1, d: number): boolean => {
    let turned = 0, a: number | null = null, prev = start, found = false;
    walk(dir, Infinity, (near, _end, p) => {
      const b = Math.hypot(p.x - prev.x, p.y - prev.y) > 1e-3 ? Math.atan2(p.y - prev.y, p.x - prev.x) : a;
      if (a !== null && b !== null) turned += Math.abs(Math.atan2(Math.sin(b - a), Math.cos(b - a)));
      a = b;
      prev = p;
      found = near.d < d / 3;
      return !found && turned < 2 * Math.PI;
    });
    return found;
  };

  const dir = slide.dir || 1;
  let to = down(dir), way: 1 | -1 = dir;
  if (to === here) {
    const other = down(-dir as 1 | -1);
    if (other !== here) {
      const on = slide.dir !== 0 && slide.back + other.arc >= TURNED ? around(dir) : null;
      if (on && on.d <= other.d + SIDE) to = on;
      else {
        to = other;
        way = -dir as 1 | -1;
      }
    }
  }
  if (to.d > ACROSS && (way !== dir || to.arc < reach - 1) && across(dir, to.d)) {
    way = dir;
    walk(dir, reach, (_near, end) => { to = end; return true; });
  }
  if (to === here) return from;
  if (way === dir) slide.back = 0;
  else slide.back += to.arc;
  if (slide.dir === 0) slide.dir = way;
  else if (slide.back > REVERSED + to.d) slide.dir = way;
  if (slide.dir === way) slide.back = 0;

  // Along a line seen in perspective the place is not quite where it is on the screen's straight line (a sample may be far off).
  let lo = Math.floor(to.f), hi = Math.min(count - 1, lo + 1);
  if (hi === lo || to.f === lo || !pts(lo) || !pts(hi) || to.arc >= reach - 1) return to.f;
  if (from > lo && from < hi) {
    if (way > 0) lo = from;
    else hi = from;
  }
  const d = (f: number): number => away(pts(f)!);
  for (let k = 0; k < 40; k++) {
    const a = lo + (hi - lo) / 3, b = hi - (hi - lo) / 3;
    if (d(a) <= d(b)) hi = b;
    else lo = a;
  }
  return (lo + hi) / 2;
}
