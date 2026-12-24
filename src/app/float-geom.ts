/**
 * Windows over the map: the pure parts (geometry, placement and persistence).
 * The DOM side is float-window.ts; layout.ts owns which windows there are.
 *
 * A window is kept wholly inside the viewport (`clampRect`), on drag, resize,
 * restore and when the browser window shrinks; its size is clamped first, so
 * a window larger than the viewport is shrunk rather than pushed off-screen.
 *
 * Until the player moves or resizes a window, `placeRect` puts it: in a column
 * down its own side of the map, clear of the body in focus and of the other
 * windows while there is room.
 */

export interface FloatState {
  x: number;
  y: number;
  w: number;
  h: number;
  collapsed: boolean;
  /** Background opacity, OPACITY_MIN..1 (the text stays opaque). */
  opacity: number;
  /** Stacking order: higher is in front. */
  z: number;
  /** As tall as its content (at most `h`), until the player sets a height. */
  fit: boolean;
}

export interface Rect { x: number; y: number; w: number; h: number }

export interface Bounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export const FLOAT_MIN_W = 240;
export const FLOAT_MIN_H = 140;
/** Smallest size a window may be given, px. */
export interface MinSize { w: number; h: number }
export const FLOAT_MIN: MinSize = { w: FLOAT_MIN_W, h: FLOAT_MIN_H };
export const OPACITY_MIN = 0.3;
export const DEFAULT_OPACITY = 0.95;
/** The default until the map's lines were found to disturb the text: as saved then, it is nobody's choice. */
const OLD_DEFAULT_OPACITY = 0.85;
/** Goes with every place saved since, so that an opacity that happens to be the old default stays a choice. */
export const PLACE_VERSION = 2;
/** Gap kept between a window and the viewport edge, px. */
export const EDGE = 4;
/** Gap between windows, and between a window and the edge of the free map, px. */
export const GAP = 8;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/**
 * Keep a window inside the viewport: size first (at least the minimum, at most
 * the viewport less the edge gaps), then position. `visibleH` is the height
 * on screen (the title bar alone when collapsed); the stored height is kept.
 */
export function clampRect<T extends { x: number; y: number; w: number; h: number }>(r: T, vw: number, vh: number, visibleH?: number, min: MinSize = FLOAT_MIN): T {
  const maxW = Math.max(120, vw - 2 * EDGE);
  const maxH = Math.max(60, vh - 2 * EDGE);
  const w = Math.round(clamp(r.w, Math.min(min.w, maxW), maxW));
  const h = Math.round(clamp(r.h, Math.min(min.h, maxH), maxH));
  const shown = visibleH === undefined ? h : Math.min(visibleH, maxH);
  const x = Math.round(clamp(r.x, EDGE, Math.max(EDGE, vw - EDGE - w)));
  const y = Math.round(clamp(r.y, EDGE, Math.max(EDGE, vh - EDGE - shown)));
  return { ...r, x, y, w, h };
}

/** Share of the free map's width kept clear on each side of its center, where the body in focus is drawn. */
const FOCUS_HALF = 0.1;

/** The size a window with a height of its own opens at: no wider than leaves the middle of the free map clear. */
export function roomySize(free: Bounds, max: MinSize, min: MinSize): MinSize {
  const W = free.right - free.left;
  return {
    w: Math.round(clamp(W * (0.5 - FOCUS_HALF) - GAP, min.w, max.w)),
    h: Math.round(clamp(free.bottom - free.top - 2 * GAP, min.h, max.h)),
  };
}

const overlap = (a: Rect, b: Rect) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));

/** A window opening where little height is left is cut to it (it scrolls), but not below this, px: rather over another window. */
const SQUEEZE_MIN = 180;

/**
 * Where a window opens: the first place, going down the column on its side of the free map, then the columns beside
 * the windows already there, then the other side, that covers no other window (`others`) and nothing the map must show
 * (`keep`: the body in focus). With no such place, the one that covers least. The height is cut to what is left
 * below it, down to `squeeze`. `stay`: rather cut like that than out of its own column.
 */
export function placeRect(size: MinSize, side: 'left' | 'right', free: Bounds, others: readonly Rect[], keep: readonly Rect[] = [], { squeeze = SQUEEZE_MIN, stay = false }: { squeeze?: number; stay?: boolean } = {}): Rect {
  const w = Math.min(size.w, free.right - free.left - 2 * GAP);
  const L = free.left + GAP, R = free.right - GAP - w, T = free.top + GAP, B = free.bottom - GAP;
  const beside = others.flatMap((o) => (side === 'left' ? [o.x + o.w + GAP, o.x - GAP - w] : [o.x - GAP - w, o.x + o.w + GAP]));
  const xs = [side === 'left' ? L : R, ...beside, side === 'left' ? R : L].filter((x) => x >= L && x <= R);
  const ys = [T, ...others.map((o) => o.y + o.h + GAP).sort((a, b) => a - b)].filter((y) => y < B);
  let best: Rect | null = null;
  let least = Infinity;
  for (const x of xs.length ? xs : [L]) {
    for (const y of ys) {
      const h = Math.min(size.h, B - y);
      const r = { x, y, w, h };
      const cut = h < Math.min(size.h, squeeze) ? 1e7 : (size.h - h) * w * 0.02;
      const cost = others.reduce((c, o) => c + 100 * overlap(r, o), 0) + keep.reduce((c, k) => c + 200 * overlap(r, k), 0) + cut + (stay && x !== xs[0] ? 1e5 : 0);
      if (cost < least - 1e-6) { least = cost; best = r; }
    }
  }
  const r = best ?? { x: L, y: T, w, h: Math.min(size.h, B - T) };
  return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.w), h: Math.round(Math.max(60, r.h)) };
}

/** Is `r` (at stacking order z) covered in part by a window in front of it? */
export function isBuried(r: Rect, z: number, others: readonly { rect: Rect; z: number }[]): boolean {
  return others.some((o) => o.z > z && overlap(r, o.rect) > 0);
}

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** A plausible window key: anything else in saved data is dropped. */
const KEY_RE = /^[a-z][a-z0-9-]{0,39}$/;

/** A window as saved: open or not, and where the player put it (absent: never moved, so it is placed anew). */
export interface SavedWindow { open: boolean; z: number; place?: FloatState & { v?: number } }
export type Arrangement = Record<string, SavedWindow>;

function parsePlace(v: unknown): FloatState | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  if (!num(o.x) || !num(o.y) || !num(o.w) || !num(o.h)) return null;
  const chosen = num(o.opacity) && !(o.opacity === OLD_DEFAULT_OPACITY && o.v !== PLACE_VERSION);
  return {
    x: o.x, y: o.y, w: o.w, h: o.h,
    collapsed: o.collapsed === true,
    opacity: chosen ? clamp(o.opacity as number, OPACITY_MIN, 1) : DEFAULT_OPACITY,
    z: num(o.z) ? Math.round(o.z) : 0,
    fit: o.fit === true,
  };
}

/** Read a saved arrangement, dropping whatever is malformed; null when there is none (a first visit). */
export function parseArrangement(v: unknown): Arrangement | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const out: Arrangement = {};
  for (const [key, s] of Object.entries(v as Record<string, unknown>)) {
    if (!KEY_RE.test(key) || !s || typeof s !== 'object') continue;
    const o = s as Record<string, unknown>;
    const place = parsePlace(o.place);
    out[key] = { open: o.open === true, z: num(o.z) ? Math.round(o.z) : place?.z ?? 0, ...(place ? { place } : {}) };
  }
  return out;
}

/**
 * What is kept of a layout saved by the version with tabs and a dock (`sendit.layout.v1`): where the player had put
 * the planner. Its tabs, dock width and popped-out panels have no counterpart here.
 */
export function placesFromTabs(v: unknown): Arrangement {
  const place = v && typeof v === 'object' ? parsePlace(((v as Record<string, unknown>).windows as Record<string, unknown> | undefined)?.planner) : null;
  return place ? { planner: { open: false, z: place.z, place } } : {};
}
