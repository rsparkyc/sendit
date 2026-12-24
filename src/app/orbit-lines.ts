/**
 * Which bodies' orbit lines (paths) are drawn. Each body has a mode: 'show',
 * 'hide' or 'auto'; 'auto' follows the rule in autoPaths. Pure.
 *
 * The auto rule, for a frame centered on body C (the root, the Sun, for the
 * barycentric frame):
 *  1. The mission's bodies are drawn: the bodies its objectives name, the
 *     bodies the trajectory approaches (non-distant events), the start body and
 *     the focused body and the target, each with its ancestors below C (the Moon's path in a
 *     heliocentric view needs Earth's to make sense).
 *  2. C's parent is drawn: it moves around C in this frame (the Earth seen
 *     from the Moon).
 *  3. C's own children are drawn when C is not above the mission: C is the
 *     common ancestor of the mission's bodies or lies inside that system, or
 *     there is no objective (sandbox). In a heliocentric view of an Earth–Moon
 *     mission the common ancestor is Earth, so the Sun's other children (Mars
 *     … Neptune) stay hidden; for a Mars mission the common ancestor is the
 *     Sun and every planet is drawn.
 */

export type PathMode = 'auto' | 'show' | 'hide';

export interface AutoPathInputs {
  /** Parent index of every body (-1 for the root). */
  readonly parents: readonly number[];
  /** Frame center, or null for the barycenter (treated as the root). */
  readonly center: number | null;
  /** Bodies the objectives name. Empty: sandbox. */
  readonly named: readonly number[];
  /** Bodies the trajectory approaches and the start body. */
  readonly approached: readonly number[];
  /** Focused body, or null (the spacecraft). */
  readonly focus: number | null;
  /** The target (target.ts), or null: its orbit is what the player's is compared with. */
  readonly target?: number | null;
}

function ancestors(parents: readonly number[], i: number): number[] {
  const out: number[] = [];
  for (let p = parents[i]; p >= 0; p = parents[p]) out.push(p);
  return out;
}

/** Lowest common ancestor-or-self of a set of bodies, or -1 if empty. */
export function commonAncestor(parents: readonly number[], bodies: readonly number[]): number {
  if (!bodies.length) return -1;
  let chain = [bodies[0], ...ancestors(parents, bodies[0])];
  for (const b of bodies.slice(1)) {
    const mine = new Set([b, ...ancestors(parents, b)]);
    chain = chain.filter((x) => mine.has(x));
  }
  return chain.length ? chain[0] : -1;
}

/** Auto visibility of every body's path (the frame center is never drawn). */
export function autoPaths(inp: AutoPathInputs): boolean[] {
  const { parents } = inp;
  const n = parents.length;
  const root = parents.indexOf(-1);
  const c = inp.center ?? root;
  const out = new Array<boolean>(n).fill(false);
  const inRange = (i: number) => i >= 0 && i < n;
  const mission = [...inp.named, ...inp.approached].filter(inRange);
  const withChain = (b: number) => {
    // b and its ancestors up to, not including, the center; nothing if b is the center.
    for (let i = b; i >= 0 && i !== c; i = parents[i]) out[i] = true;
  };
  for (const b of mission) withChain(b);
  for (const b of [inp.focus, inp.target ?? null]) if (b !== null && inRange(b)) withChain(b);
  if (inRange(c) && parents[c] >= 0) out[parents[c]] = true;
  const lca = commonAncestor(parents, mission);
  const centerAbove = inp.named.length > 0 && lca >= 0 && lca !== c && ancestors(parents, lca).includes(c);
  if (!centerAbove) for (let i = 0; i < n; i++) if (parents[i] === c) out[i] = true;
  if (inRange(c)) out[c] = false;
  return out;
}

/** Final visibility: the override where set, else auto. */
export function resolvePaths(ids: readonly string[], modes: Readonly<Record<string, PathMode>>, auto: readonly boolean[]): boolean[] {
  return ids.map((id, i) => {
    const m = modes[id];
    return m === 'show' ? true : m === 'hide' ? false : auto[i];
  });
}

/** Drop unknown values from a persisted override map. */
export function cleanPathModes(v: unknown): Record<string, PathMode> {
  const out: Record<string, PathMode> = {};
  if (v && typeof v === 'object') for (const [k, m] of Object.entries(v)) if (m === 'show' || m === 'hide') out[k] = m;
  return out;
}
