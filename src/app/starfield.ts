import * as THREE from 'three';

/**
 * A faint, static, screen-space starfield used as the scene background. Drawn once per size into a
 * canvas (seeded PRNG, so it never shifts between frames or resizes of the same size) and shown via
 * `scene.background`, which three.js draws as a full-screen quad behind everything else.
 * Deliberately sparse and dim: about one star per 9000 CSS px², mostly 1 px, grey, alpha 0.12 to 0.45.
 */
export const STAR_BG = '#05070b';
const PX_PER_STAR = 9000;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Paint the starfield into `ctx` at w×h device pixels; `dpr` scales star size, not count. */
export function drawStarfield(ctx: CanvasRenderingContext2D, w: number, h: number, dpr = 1): number {
  ctx.fillStyle = STAR_BG;
  ctx.fillRect(0, 0, w, h);
  const rnd = mulberry32(0x5e9d17);
  const n = Math.round((w * h) / (dpr * dpr) / PX_PER_STAR);
  const px = Math.max(1, Math.round(dpr));
  for (let i = 0; i < n; i++) {
    const x = Math.floor(rnd() * w);
    const y = Math.floor(rnd() * h);
    const r = rnd();
    const a = 0.12 + 0.33 * r * r; // most stars at the dim end
    const s = r > 0.97 ? px + Math.max(1, Math.round(px / 2)) : px; // a few slightly larger
    ctx.fillStyle = `rgba(220,228,240,${a.toFixed(3)})`;
    ctx.fillRect(x, y, s, s);
  }
  return n;
}

export class Starfield {
  private readonly canvas = document.createElement('canvas');
  readonly texture = new THREE.CanvasTexture(this.canvas);

  constructor() {
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.minFilter = THREE.NearestFilter;
    this.texture.magFilter = THREE.NearestFilter;
    this.texture.generateMipmaps = false;
  }

  resize(w: number, h: number, dpr: number): void {
    const cw = Math.max(1, Math.round(w * dpr));
    const ch = Math.max(1, Math.round(h * dpr));
    if (cw === this.canvas.width && ch === this.canvas.height) return;
    this.canvas.width = cw;
    this.canvas.height = ch;
    const ctx = this.canvas.getContext('2d');
    if (!ctx) return;
    drawStarfield(ctx, cw, ch, dpr);
    this.texture.dispose(); // size changed: reallocate GPU texture
    this.texture.needsUpdate = true;
  }
}
