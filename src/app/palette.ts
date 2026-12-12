/**
 * The map's color and shape system, in one place (scene.ts, main.ts markers,
 * timeline.ts, the panels' stage chips and the legend all read it). Dark
 * background; every kind differs by shape or text as well as color, so a
 * color-blind player (or a gray-scale screenshot) can still tell them apart.
 *
 *  Trajectory   after Principia's scheme (history green, prediction magenta):
 *               ahead of the cursor a magenta thin line; behind the cursor
 *               (already flown) green; far revolutions faint magenta. Neither
 *               hue is used by a stage or a body orbit, so the trajectory never
 *               reads as a burn or a body's path (launch sites are green too but
 *               drawn as squares, never lines).
 *  Burns        thick line (4.5 px, three times the coast) in the color of the
 *               stage that flies it; its node, ignition and cutoff markers carry
 *               the stage tag in text ("B1 · S2"); timeline spans are striped in
 *               the stage color with the tag written on them.
 *  Stages       S1 cyan, S2 yellow, S3 periwinkle, S4 white; the spacecraft
 *               (SC) orange. No stage is magenta or green, the trajectory's hues
 *               (checked for protan / deutan / tritan simulation: every pair of
 *               trajectory, stage and body-orbit colors stays apart, CIE76
 *               ΔE ≥ 19). The tag is always written.
 *  Bodies       their orbit paths in each body's own color, thin and at 45 %
 *               opacity: always fainter and thinner than the trajectory.
 *  Markers      events: blue diamonds, plain text; closest approach: amber
 *               diamond; failure: red, bold; maneuver nodes: round dot in the
 *               stage color, boxed bold text; burn ignition ▶ / cutoff ■;
 *               separations: teal ✂ with "S1 → S2"; plane AN / DN: violet
 *               triangles up / down.
 *  Launch sites mint squares (the selected one larger, ringed, white text on
 *               green).
 *  Overlays     equator disc pale blue, target plane amber, spin axis red (N)
 *               and blue (S) with N / S labels.
 *  Selection    a white ring (dots) or a white outline (timeline spans).
 */

import { el } from './dom';

/** Per-stage colors, by stage index from the bottom (S1 = 0). The spacecraft has its own. */
const STAGE_COLORS = ['#4fd6ff', '#ffe14d', '#8fa2ff', '#f4f7fb'];
export const SPACECRAFT_COLOR = '#ff8a3d';

export const MAP = {
  /** Trajectory ahead of the cursor (Principia's "prediction"). */
  coast: 0xff4fd8,
  /** Trajectory already flown (Principia's "history"). */
  coastPast: 0x5fe08a,
  coastFar: 0xff4fd8,
  /** Comparing (#144): where the craft goes with the applied plan (solid) and with the unapplied edits (dashed). */
  current: 0xa874ff,
  planned: 0x4fa8ff,
  site: '#7dffb0',
  event: '#9fc6ff',
  closest: '#ffd36b',
  failure: '#ff4d4d',
  separation: '#3fd0c0',
  planeNode: '#c9a2ff',
  /** Lagrange points L1–L5. */
  lagrange: '#ffb070',
} as const;

export interface StageStyle {
  /** CSS color. */
  color: string;
  /** The same as a number (three.js). */
  hex: number;
  /** "S1", "S2" or "SC". */
  tag: string;
}

/** Visual identity of a stage: `index` from the bottom, `isSpacecraft` for the top. */
export function stageStyle(index: number, isSpacecraft: boolean, tag?: string): StageStyle {
  const color = isSpacecraft ? SPACECRAFT_COLOR : STAGE_COLORS[Math.max(0, index) % STAGE_COLORS.length];
  return { color, hex: parseInt(color.slice(1), 16), tag: tag ?? (isSpacecraft ? 'SC' : `S${index + 1}`) };
}

/** A stage tag chip in the stage's color (palette.ts); the tag is the text cue, the color the second one. */
export function stageChip(index: number, isSpacecraft: boolean, tag: string, title = ''): HTMLElement {
  const c = el('span', { className: `nstage${isSpacecraft ? ' sc' : ''}`, textContent: tag, title });
  c.style.setProperty('--stage', stageStyle(index, isSpacecraft, tag).color);
  return c;
}

// --- Maneuver gizmo (issue #5) ---------------------------------------------
// Handles around the selected node: one color per axis pair (the "plus"
// handle filled, the "minus" one a ring, both labeled), and a white grip for
// the burn time. The text labels and the fill / ring shapes carry the meaning
// as well as the color.
export const GIZMO = {
  // Navball conventions: prograde / retrograde yellow-green, normal / anti-normal magenta, radial cyan.
  prograde: '#d4ef3a',
  normal: '#d860ff',
  radial: '#3fd8f0',
  time: '#ffffff',
} as const;

