/**
 * View state in the URL: `&v=<view>` beside the plan's `#m=..&p=..` (share.ts).
 * It holds what the player is looking at, never anything the replay sees, so
 * the plan encoding, its hash and leaderboard verification are untouched.
 *
 * Format (version 1), fields joined by `~` (unreserved in URLs, so nothing is
 * escaped):
 *
 *   1~focus~frame~t~warp~paused~az~el~logDist~node~sep
 *
 * focus: body id or `sc`; frame: frameKey ("in:earth", "rot:earth:moon");
 * t: time cursor (TDB s, ms precision); warp: WARP_RATES index; paused: 1/0;
 * az, el: camera angles (rad, 4 decimals: ~0.006 degrees); logDist: natural
 * log of the camera distance (4 decimals: 0.01 %); node / sep: selected burn /
 * separation index, empty for none. Anything malformed, or another version,
 * decodes to null and the view is left alone.
 */

export interface UrlView {
  focus: string;
  frame: string;
  t: number;
  warp: number;
  paused: boolean;
  az: number;
  el: number;
  dist: number;
  node: number | null;
  sep: number | null;
}

const VERSION = '1';
const TAU = 2 * Math.PI;

function fixed(x: number, d: number): string {
  const s = x.toFixed(d).replace(/\.?0+$/, '');
  return s === '-0' ? '0' : s;
}

export function encodeView(v: UrlView): string {
  let az = v.az % TAU;
  if (az < 0) az += TAU;
  return [
    VERSION,
    v.focus,
    v.frame,
    fixed(v.t, 3),
    String(v.warp),
    v.paused ? '1' : '0',
    fixed(az, 4),
    fixed(v.el, 4),
    fixed(Math.log(v.dist), 4),
    v.node === null ? '' : String(v.node),
    v.sep === null ? '' : String(v.sep),
  ].join('~');
}

const NUM = /^-?\d+(\.\d+)?$/;
const ID = /^[a-z0-9:_-]+$/i;
const IDX = /^\d{1,4}$/;

export function decodeView(s: string | null): UrlView | null {
  if (!s) return null;
  const f = s.split('~');
  if (f[0] !== VERSION || f.length !== 11) return null;
  const [, focus, frame, t, warp, paused, az, el, ld, node, sep] = f;
  if (!ID.test(focus) || !ID.test(frame)) return null;
  if (![t, az, el, ld].every((x) => NUM.test(x)) || !IDX.test(warp) || (paused !== '0' && paused !== '1')) return null;
  if ((node !== '' && !IDX.test(node)) || (sep !== '' && !IDX.test(sep))) return null;
  const dist = Math.exp(Number(ld));
  if (!Number.isFinite(dist)) return null;
  return {
    focus,
    frame,
    t: Number(t),
    warp: Number(warp),
    paused: paused === '1',
    az: Number(az),
    el: Math.max(-1.55, Math.min(1.55, Number(el))),
    dist,
    node: node === '' ? null : Number(node),
    sep: sep === '' ? null : Number(sep),
  };
}
