/**
 * Where on its orbit a body is passed: shadows of it on the map of its parent (a planet's in the Sun's frame, a moon's in its
 * planet's), one where it will be when the ship comes by, and one where it was planned to be then. The second is what to match, and
 * the way between them along the orbit is how early or late the ship is.
 *
 * TRUE PLACES, NEVER TRUE SIZES FROM FAR OFF. Each is where the ephemeris has the body at that time, in the frame at that time, as the
 * flight's own line is. An outline is as large as the body, but never smaller than a mark that can be seen; so from far off two that are
 * hours apart lie on each other. They are then one mark, whose name goes on saying how late the ship is.
 *
 * In every other frame there is nothing to show: in the body's own it does not move, and in one further out it moves with its parent.
 */
import { frameCenter, newFrameState, toFrame, type FrameSpec } from './frames';
import { frameAt, type FrameContext } from './paths';

/** A pass and where the body is to be shown: absolute times, s; null: no such pass. */
export interface ShadowPass {
  /** The planned pass it is (its number); null without one. */
  pair: number | null;
  body: number;
  now: number | null;
  planned: number | null;
  /** "9 h late"; null when it is on time, or there is nothing to be late for. */
  late: string | null;
  /** Of the pass itself: drawn, but named only when it is the one that matters. */
  named: boolean;
}

/** With one of a body's passes named, only that one: a planet passed again a year later is at nearly the same place, and would be taken for it. */
export const uncrowded = (passes: readonly ShadowPass[]): ShadowPass[] => passes.filter((p) => p.named || !passes.some((q) => q.named && q.body === p.body));

export interface Shadow extends ShadowPass {
  /** Places in the frame, m. */
  nowAt: Float64Array | null;
  plannedAt: Float64Array | null;
}

/** Smallest outline, px across. */
export const LEAST_PX = 20;

/** Whether `frame` is centered on what the body goes around. `parents`: each body's, by number; null for the one everything goes around. */
export function parentFrame(frame: FrameSpec, body: number, parents: readonly (number | null)[]): boolean {
  const c = frameCenter(frame);
  return c !== null && c >= 0 && parents[body] === c;
}

/** Where a body is at t in the frame at t; null without the bodies' places then. */
export function bodyAt(ctx: FrameContext, frame: FrameSpec, body: number, t: number): Float64Array | null {
  const s = { pos: new Float64Array(3 * ctx.count), vel: new Float64Array(3 * ctx.count), fs: newFrameState() };
  const f = frameAt(ctx, frame, t, s);
  if (!f) return null;
  const q = new Float64Array(3);
  toFrame(f, s.pos, 3 * body, q, 0);
  return q;
}

/** The shadows' places, worked out again only when the passes, the frame or the ephemeris that has come are other ones. */
export class BodyShadows {
  shown: readonly Shadow[] = [];
  private key: readonly unknown[] = [];
  private lacks = false;
  private coverage = -1;

  update(ctx: FrameContext, frame: FrameSpec, passes: readonly ShadowPass[], parents: readonly (number | null)[], coverage: number): readonly Shadow[] {
    const mine = passes.filter((p) => parentFrame(frame, p.body, parents));
    const key = [frame, ...mine.flatMap((p) => [p.pair, p.body, p.now, p.planned, p.late, p.named])];
    if (key.length === this.key.length && key.every((x, i) => x === this.key[i]) && !(this.lacks && coverage !== this.coverage)) return this.shown;
    this.key = key;
    this.coverage = coverage;
    this.shown = mine.map((p) => ({ ...p, nowAt: p.now === null ? null : bodyAt(ctx, frame, p.body, p.now), plannedAt: p.planned === null ? null : bodyAt(ctx, frame, p.body, p.planned) }));
    this.lacks = this.shown.some((s) => (s.now !== null && !s.nowAt) || (s.planned !== null && !s.plannedAt));
    return this.shown;
  }
}

/** An outline on the screen: its center and how large it is across, px. */
export interface Outline { x: number; y: number; d: number }

/** Two outlines that lie on each other are one mark: there would be no telling them apart. */
export const oneMark = (a: Outline, b: Outline): boolean => Math.hypot(a.x - b.x, a.y - b.y) < (a.d + b.d) / 2;

export const shadowName = (kind: 'now' | 'planned', name: string, late: string | null): string =>
  kind === 'planned' ? `${name} as planned` : `${name} when you pass${late ? ` · ${late}` : ''}`;

export const explainShadow = (kind: 'now' | 'planned' | 'both', name: string, late: string | null): string =>
  kind === 'planned' ? `Where ${name} is at the time planned for this pass. Bring the two shadows of it together to be there on time.`
  : `Where ${name} will be when the ship comes closest to it.${late ? ` That is ${late}: ${kind === 'both' ? 'where it was planned to be lies too near to tell apart from here' : 'the gray outline is where it was planned to be'}.` : ''}`;
