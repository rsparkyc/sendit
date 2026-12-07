/**
 * Which texture tier a body should show: pure functions (unit-tested in texture-tiers.test.ts) used by
 * body-visuals.ts, plus the manifest of the streamed tiers.
 *
 * TIERS. Every textured body bundles a 512-wide and a 1024/2048-wide map (src/assets/planets/). Larger
 * tiers (4096, 8192) are not in git: scripts/build-remote-textures.sh makes them into public/textures/
 * with content-hashed names and a manifest.json, which is baked into the bundle here at build time. The
 * deploy pipeline builds them before every deploy and uploads them under /textures/ (cached for a year).
 * Without the directory (CI, a fresh checkout) the manifest is empty and only the bundled tiers exist.
 *
 * SELECTION. px is the body's radius in device pixels (CSS pixels times the renderer's pixel ratio: a
 * retina screen draws twice as many pixels per CSS pixel, and the texture has to keep up with those) at the scale of its nearest surface point (R k / (d - R)
 * for a camera d from the centre, k = pixels per radian): far away that is its on-screen radius, and its
 * circumference spans 2 pi px pixels across the texture's width; close in, it tracks the altitude, as the
 * patch below fills the screen. A tier is sharp enough once width >= 2 pi px * SHARPNESS (one texel per
 * device pixel at the centre of the disc). The
 * wanted tier is the smallest one that is sharp enough, else the largest allowed. Allowed means: no wider
 * than the device's MAX_TEXTURE_SIZE or its width cap; on a phone the top tier (8192) also needs the
 * body to be very large on screen (PHONE_TOP_PX, in CSS pixels, so independent of the pixel ratio) and a
 * device with enough memory.
 */
export interface TierSpec {
  width: number;
  /** URL to fetch. */
  url: string;
  /** Download size, when known (manifest). */
  bytes?: number;
  /** Streamed from /textures/ rather than bundled. */
  remote: boolean;
}

export interface DeviceCaps {
  maxTextureSize: number;
  /** Small touch screen. */
  phone: boolean;
  /** navigator.deviceMemory (GB, rounded down by the browser), if the browser tells. */
  memoryGB: number | undefined;
  /** Device pixels per CSS pixel the scene is rendered at (renderer.getPixelRatio()). */
  pixelRatio: number;
}

/** Texels per device pixel (at the centre of the disc) a tier must reach to count as sharp. */
export const SHARPNESS = 1;
/** Phone: radius in CSS px from which the top tier may load (the body overflows the screen several times). */
export const PHONE_TOP_PX = 1400;
/** Desktop and phone width caps when memory is short or unknown. */
export const PHONE_CAP = 4096;
export const LOW_MEMORY_CAP = 2048;

export function deviceCaps(maxTextureSize: number, maxTouchPoints: number, screenMin: number, memoryGB: number | undefined, pixelRatio = 1): DeviceCaps {
  return { maxTextureSize, phone: maxTouchPoints > 0 && screenMin < 900, memoryGB, pixelRatio };
}

/** Widest texture the device may hold at all. */
export function widthCap(caps: DeviceCaps): number {
  let cap = caps.maxTextureSize;
  if (caps.memoryGB !== undefined && caps.memoryGB < 2) cap = Math.min(cap, LOW_MEMORY_CAP);
  else if (caps.phone && (caps.memoryGB === undefined || caps.memoryGB < 4)) cap = Math.min(cap, PHONE_CAP);
  else if (caps.memoryGB !== undefined && caps.memoryGB < 4) cap = Math.min(cap, PHONE_CAP);
  return cap;
}

/** GPU memory budget for all body textures (bytes). */
export function gpuBudget(caps: DeviceCaps): number {
  const MB = 1024 * 1024;
  if (caps.phone) return (caps.memoryGB !== undefined && caps.memoryGB >= 4 ? 200 : 64) * MB;
  if (caps.memoryGB !== undefined && caps.memoryGB < 4) return 128 * MB;
  return 384 * MB;
}

/** Is this tier allowed on this device at this on-screen radius (device px)? */
export function allowed(t: TierSpec, tiers: readonly TierSpec[], caps: DeviceCaps, px: number): boolean {
  if (t.width > widthCap(caps)) return false;
  const top = Math.max(...tiers.map((x) => x.width));
  if (caps.phone && t.remote && t.width === top && t.width > PHONE_CAP && px / caps.pixelRatio < PHONE_TOP_PX) return false;
  return true;
}

/**
 * Index (into tiers, sorted by width ascending) of the tier the body should show at radius px, or -1 for
 * none (not on screen). px in device pixels; minPx: radius below which nothing is wanted.
 */
export function wantedTier(tiers: readonly TierSpec[], caps: DeviceCaps, px: number, inView: boolean, minPx = 6): number {
  if (!(px >= minPx)) return -1;
  // Out of view: the base tier only (it keeps the body coloured when it comes back).
  if (!inView) return tiers.length ? 0 : -1;
  const need = 2 * Math.PI * Math.min(px, 1e6) * SHARPNESS;
  let best = -1;
  for (let i = 0; i < tiers.length; i++) {
    if (!allowed(tiers[i], tiers, caps, px)) continue;
    best = i;
    if (tiers[i].width >= need) break;
  }
  return best;
}

/**
 * Should a fetch for tier `loading` be abandoned? Only when the body no longer wants it even with some
 * slack (HYSTERESIS on the radius), so a camera hovering at a threshold does not start and cancel the
 * same download repeatedly.
 */
export const HYSTERESIS = 1.5;
export function shouldCancel(tiers: readonly TierSpec[], caps: DeviceCaps, loading: number, px: number, inView: boolean): boolean {
  if (!inView) return tiers[loading].remote;
  return wantedTier(tiers, caps, px * HYSTERESIS, true) < loading;
}

interface Manifest {
  version: number;
  tiers: Record<string, { width: number; file: string; bytes: number }[]>;
}
const MANIFESTS = import.meta.glob('../../public/textures/manifest.json', { eager: true, import: 'default' }) as Record<string, Manifest>;
const MANIFEST: Manifest | undefined = Object.values(MANIFESTS)[0];

/** Streamed tiers for a body (`earth`, `earth-night`, ...), ascending by width; empty without a manifest. */
export function remoteTiers(id: string, base = import.meta.env.BASE_URL): TierSpec[] {
  const list = MANIFEST?.version === 1 ? MANIFEST.tiers[id] ?? [] : [];
  return list
    .map((t) => ({ width: t.width, url: `${base}textures/${t.file}`, bytes: t.bytes, remote: true }))
    .sort((a, b) => a.width - b.width);
}

/**
 * CLOUDS (Earth's cloud layer, body-visuals.ts). Cosmetic and optional: devices that report under
 * CLOUD_MIN_MEMORY_GB of memory get no cloud layer at all (the atmosphere stays).
 */
export const CLOUD_MIN_MEMORY_GB = 2;
export function cloudsEnabled(caps: DeviceCaps): boolean {
  return !(caps.memoryGB !== undefined && caps.memoryGB < CLOUD_MIN_MEMORY_GB);
}

/**
 * Index of the cloud tier to show (tiers ascending by width), or -1 for no clouds: the widest tier no wider
 * than the day map Earth shows (dayWidth, 0 while flat-coloured) and the device's width cap, never below
 * the base tier. Streamed tiers only after the page has gone idle, and never on a phone (it keeps the
 * small bundled tier).
 */
export function cloudTier(tiers: readonly TierSpec[], caps: DeviceCaps, dayWidth: number, idle: boolean): number {
  if (!tiers.length || dayWidth <= 0 || !cloudsEnabled(caps)) return -1;
  let want = 0;
  for (let i = 1; i < tiers.length; i++) {
    const t = tiers[i];
    if (t.width > dayWidth || t.width > widthCap(caps)) break;
    if (t.remote && (!idle || caps.phone)) break;
    want = i;
  }
  return want;
}
