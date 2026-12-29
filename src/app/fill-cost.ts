/**
 * What the error band's fill (paths.ts coneFill) costs to draw. Its triangles are blended, each over the ones before it. From
 * inside a cone, as from beside the Earth when the legs of a flight to Jupiter go by, hundreds of its slices cover the whole
 * map: 1,460 layers on every pixel, and 8 frames a second (#373). So before it is drawn its size on the screen is estimated;
 * the pieces that are too much are drawn coarsely (scene.ts CoarseFill). Pure.
 */

/** Triangles looked at per piece, spread evenly over it. */
const LOOKED_AT = 240;
/** The piece's share of a view, clipped: at most 3 corners and one more for each of 5 planes. */
const poly = new Float64Array(4 * 8), next = new Float64Array(4 * 8);

/** Area on the screen (1: all of it) of the triangle in poly (clip coordinates), clipped to the view. */
function areaInView(): number {
  let n = 3, a = poly, b = next;
  // In front of the camera first, so that what is behind it is not mirrored into view.
  for (let side = 0; side < 5; side++) {
    let m = 0;
    const d = (i: number): number => (side === 0 ? a[4 * i + 3] - 1e-9 : side < 3 ? a[4 * i + 3] + (side === 1 ? 1 : -1) * a[4 * i] : a[4 * i + 3] + (side === 3 ? 1 : -1) * a[4 * i + 1]);
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n, di = d(i), dj = d(j);
      if (di >= 0) { for (let k = 0; k < 4; k++) b[4 * m + k] = a[4 * i + k]; m++; }
      if (di >= 0 !== dj >= 0) {
        const f = di / (di - dj);
        for (let k = 0; k < 4; k++) b[4 * m + k] = a[4 * i + k] + f * (a[4 * j + k] - a[4 * i + k]);
        m++;
      }
    }
    if (m < 3) return 0;
    [a, b, n] = [b, a, m];
  }
  let twice = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    twice += (a[4 * i] / a[4 * i + 3]) * (a[4 * j + 1] / a[4 * j + 3]) - (a[4 * j] / a[4 * j + 3]) * (a[4 * i + 1] / a[4 * i + 3]);
  }
  return Math.abs(twice) / 8; // half of it, of a screen 2 by 2
}

/** How many layers a piece puts on the screen, on average over all of its pixels. `m`: from its vertices to clip space, column by column. */
export function fillLayers(verts: ArrayLike<number>, index: ArrayLike<number>, m: ArrayLike<number>): number {
  const n = Math.floor(index.length / 3);
  if (!n) return 0;
  const step = Math.max(1, n / LOOKED_AT);
  let sum = 0, seen = 0;
  for (let x = 0; x < n; x += step) {
    const f = Math.floor(x);
    for (let c = 0; c < 3; c++) {
      const v = 3 * index[3 * f + c], X = verts[v], Y = verts[v + 1], Z = verts[v + 2];
      for (let k = 0; k < 4; k++) poly[4 * c + k] = m[k] * X + m[4 + k] * Y + m[8 + k] * Z + m[12 + k];
    }
    sum += areaInView();
    seen++;
  }
  return (sum / seen) * n;
}

/** Most fragments (pixels shaded) in a frame by the pieces drawn as they are, and by the coarse picture. */
export const SHARP_FRAGMENTS = 120e6, COARSE_FRAGMENTS = 250e6;

export interface FillPlan {
  /** Which pieces go into the coarse picture. */
  coarse: boolean[];
  /** Its size as a share of the map's in CSS px (0: there is none). */
  scale: number;
}

/**
 * How to draw the pieces, given the layers of each on a map of `w` by `h` CSS px at `ratio` device px each. The smallest are
 * drawn as they are while all of those together stay within SHARP_FRAGMENTS. The others go into a picture just small enough
 * for COARSE_FRAGMENTS, however many layers they are: this is what bounds the cost for any camera and any number of legs.
 * `was` (the frame before) keeps a view that is on a limit from going back and forth between two looks.
 */
export function fillPlan(layers: readonly number[], w: number, h: number, ratio: number, was: FillPlan | null = null): FillPlan {
  const pixels = w * h;
  const coarse = layers.map(() => false);
  let sharp = 0, deep = 0;
  for (const i of layers.map((_, k) => k).sort((a, b) => layers[a] - layers[b])) {
    const f = layers[i] * pixels * ratio * ratio;
    coarse[i] = sharp + f > (was?.coarse[i] ? SHARP_FRAGMENTS / 2 : SHARP_FRAGMENTS);
    if (coarse[i]) deep += layers[i] * pixels;
    else sharp += f;
  }
  if (!deep) return { coarse, scale: 0 };
  // Sizes a factor of √2 apart (each half the pixels of the one before), from full size in CSS px.
  const kept = was?.scale ? was.scale * was.scale * deep : 0;
  if (was && kept <= COARSE_FRAGMENTS && (was.scale === 1 || kept > 0.35 * COARSE_FRAGMENTS)) return { coarse, scale: was.scale };
  return { coarse, scale: 2 ** (-Math.max(0, Math.ceil(Math.log2(deep / COARSE_FRAGMENTS))) / 2) };
}
