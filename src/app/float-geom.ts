/**
 * Windows over the map: the pure parts (geometry and persistence). The DOM
 * side is float-window.ts; layout.ts owns which windows there are: dock panels
 * popped out, and features with a window of their own (the planner).
 *
 * Each panel (a section with its own header) floats on its own, keyed by its
 * panel key (the section's class: 'time', 'traj-view', 'craft', ...).
 *
 * A window is kept wholly inside the viewport (`clampRect`), on drag, resize,
 * restore and when the browser window shrinks; its size is clamped first, so
 * a window larger than the viewport is shrunk rather than pushed off-screen.
 * New windows open in the part of the map no dock, status bar or timeline
 * covers, cascaded by 28 px (`defaultRect`). A feature's window, bigger than a
 * panel, opens beside the body in focus instead (`besideFocusRect`).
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
}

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
export const DEFAULT_OPACITY = 0.85;
/** Gap kept between a window and the viewport edge, px. */
export const EDGE = 4;
const CASCADE = 28;

/** Preferred size per panel key (px), before clamping to the free area. */
const PREFERRED: Record<string, [number, number]> = {
  nodes: [380, 520],
  mission: [360, 380],
  start: [380, 480],
  vehicle: [400, 480],
  craft: [380, 420],
  events: [360, 400],
  results: [360, 440],
  leaderboard: [320, 200],
  orbit: [340, 380],
  time: [320, 280],
  view: [320, 300],
  'traj-view': [320, 440],
  info: [320, 260],
};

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

/** Where a newly undocked window opens: the free map area, the k-th window cascaded. */
export function defaultRect(key: string, k: number, free: Bounds): { x: number; y: number; w: number; h: number } {
  const [pw, ph] = PREFERRED[key] ?? [360, 420];
  const areaW = Math.max(FLOAT_MIN_W, free.right - free.left - 24);
  const areaH = Math.max(FLOAT_MIN_H, free.bottom - free.top - 24);
  const w = Math.min(pw, areaW);
  const h = Math.min(ph, areaH);
  // Cascade inside the free area; wrap back to the corner when the next step would leave it.
  const steps = Math.max(1, Math.floor(Math.min(areaW - w, areaH - h) / CASCADE) + 1);
  const off = (k % steps) * CASCADE;
  return { x: free.left + 12 + off, y: free.top + 12 + off, w, h };
}

/** Share of the free map's width kept clear on each side of its center, where the body in focus is drawn. */
const FOCUS_HALF = 0.1;

/**
 * Where a feature's window first opens: down the left side of the free map area, no wider than leaves the middle clear.
 * The camera centers the body in focus there, so it stays in view, with the map to its right.
 */
export function besideFocusRect(free: Bounds, max: MinSize, min: MinSize): { x: number; y: number; w: number; h: number } {
  const gap = 12;
  const W = free.right - free.left;
  const w = Math.round(clamp(W * (0.5 - FOCUS_HALF) - gap, min.w, max.w));
  const h = Math.round(clamp(free.bottom - free.top - 2 * gap, min.h, max.h));
  return { x: free.left + gap, y: free.top + gap, w, h };
}

/** Floating windows per layout mode that may float, per panel key. */
export type FloatModes = Record<'wide' | 'side', Record<string, FloatState>>;

export const emptyFloats = (): FloatModes => ({ wide: {}, side: {} });

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** A plausible panel key (a CSS class name): anything else in saved data is dropped. */
const KEY_RE = /^[a-z][a-z0-9-]{0,39}$/;

/**
 * Read saved windows by key, dropping anything malformed or for an unknown key (pure). `keys`: the known keys;
 * omitted, any plausible key is kept (the layout reads storage before main.ts has registered its panels, and
 * only makes windows for panels that exist).
 */
export function parseWindows(v: unknown, keys?: readonly string[]): Record<string, FloatState> {
  const out: Record<string, FloatState> = {};
  if (!v || typeof v !== 'object') return out;
  for (const [key, s] of Object.entries(v as Record<string, unknown>)) {
    if (!KEY_RE.test(key) || (keys && !keys.includes(key)) || !s || typeof s !== 'object') continue;
    const o = s as Record<string, unknown>;
    if (!num(o.x) || !num(o.y) || !num(o.w) || !num(o.h)) continue;
    out[key] = {
      x: o.x, y: o.y, w: o.w, h: o.h,
      collapsed: o.collapsed === true,
      opacity: num(o.opacity) ? clamp(o.opacity, OPACITY_MIN, 1) : DEFAULT_OPACITY,
      z: num(o.z) ? Math.round(o.z) : 0,
    };
  }
  return out;
}

/** Read the saved floating panels of each layout mode (parseWindows). */
export function parseFloats(v: unknown, keys?: readonly string[]): FloatModes {
  const m = v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
  return { wide: parseWindows(m.wide, keys), side: parseWindows(m.side, keys) };
}

/** Floating windows are offered on desktops and tablets in landscape, not on phone-sized screens. */
export function floatAllowed(mode: 'wide' | 'side' | 'sheet', w: number, h: number): mode is 'wide' | 'side' {
  return mode !== 'sheet' && w >= 900 && h >= 520;
}
