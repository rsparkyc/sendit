/**
 * The map's color and shape system, in one place (scene.ts, main.ts markers,
 * timeline.ts, the panels' stage chips and the legend all read it). Dark
 * background; every kind differs by shape or text as well as color, so a
 * color-blind player (or a gray-scale screenshot) can still tell them apart.
 *
 *  Trajectory   thin lines (ahead.ts; after Principia, history green and
 *               prediction magenta): green up to now, as flown;
 *               purple (a pinkish one: a bluer purple is the planned blue to a
 *               color-blind eye) on from there with no further burns; blue from
 *               the first burn ahead on, as planned, inside its error band in a
 *               lighter blue. Far revolutions are faint in the same color, flown ones less so. No
 *               hue is used by a stage, so the trajectory never reads as a burn
 *               (launch sites are green too but drawn as squares, never lines).
 *               The flight as planned, where the present one has left it: a thin gray
 *               line under all of them, its passes gray rings, and where it is at the cursor a gray dot on a line to the ship (profile-map.ts); gray is
 *               for what the craft is not on.
 *               While a gizmo handle is held, a faint gray line: the orbit after the burn as it was at the grab.
 *  Burns        thick line (4.5 px, three times the coast) in the color of the
 *               stage that flies it; its node, ignition and cutoff markers carry
 *               the stage tag in text ("B1 · S2"); timeline spans are striped in
 *               the stage color with the tag written on them.
 *  Stages       S1 taupe, S2 yellow, S3 periwinkle, S4 white; the spacecraft
 *               (SC) orange. S1 is muted on purpose: a vehicle launch spends it in
 *               the computed ascent, so it hardly ever flies a burn (ΔE ≥ 37 from
 *               S4, ≥ 27 from the gray ghost line). No stage is green, purple or the plan's blue
 *               (protan / deutan / tritan simulation: the three trajectory
 *               colors stay apart from each other, CIE76 ΔE ≥ 17, and from the
 *               stages', ΔE ≥ 13). The tag is always written.
 *  Bodies       their orbit paths in each body's own color, thin and at 45 %
 *               opacity: always fainter and thinner than the trajectory.
 *  Markers      events: blue diamonds, plain text; closest approach: amber
 *               diamond; failure: red, bold; maneuver nodes: round dot in the
 *               stage color, boxed bold text; burn ignition ▶ / cutoff ■;
 *               separations: teal ✂ with "S1 → S2"; plane AN / DN: violet
 *               triangles up / down; a body where it is passed: its outline in its own color,
 *               and dashed gray where that was planned (body-shadows.ts); the target: four violet corners around it.
 *  Virtual      orbit and its craft: a thick dashed cyan line (no other line is dashed),
 *               a ring of the same color. Where the map turns the dashes are
 *               its path and the ellipse a thin faint ring; over one place on
 *               the ground, a thin line down to it. Its handles are rounded squares: the
 *               gizmo's radial ones are nearly the same cyan, but round.
 *  Launch sites mint squares (the selected one larger, ringed, white text on
 *               green).
 *  Overlays     equator disc pale blue, target plane amber, spin axis red (N)
 *               and blue (S) with N / S labels.
 *  Selection    a white ring (dots) or a white outline (timeline spans).
 */

import { el } from './dom';

/** Per-stage colors, by stage index from the bottom (S1 = 0). The spacecraft has its own. */
const STAGE_COLORS = ['#a8967f', '#ffe14d', '#8fa2ff', '#f4f7fb'];
export const SPACECRAFT_COLOR = '#ff8a3d';

export const MAP = {
  /** Trajectory ahead of the cursor with no further burns. */
  coast: 0xff4fd8,
  /** Trajectory already flown (Principia's "history"). */
  coastPast: 0x5fe08a,
  /** Trajectory from the first burn ahead on, as planned. */
  planned: 0x2f7dff,
  site: '#7dffb0',
  event: '#9fc6ff',
  closest: '#ffd36b',
  failure: '#ff4d4d',
  separation: '#3fd0c0',
  planeNode: '#c9a2ff',
  /** The virtual orbit (virtual-map.ts), thick and dashed. Only the gizmo's radial handles are near it (CIE76 7; the next is 24). */
  virtual: '#00e5ff',
  /** Lagrange points L1–L5. */
  lagrange: '#ffb070',
  /** The orbit as it was when a gizmo handle was grabbed, during the drag. */
  ghost: 0xc4cedf,
  /** The flight as planned (profile.ts), and what joins its passes to the ones expected now. */
  profile: 0xe3dccb,
  /** The error band around the planned trajectory (lines and fill). */
  band: 0x6aaeff,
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

