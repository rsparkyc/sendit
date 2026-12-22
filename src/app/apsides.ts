/**
 * Which apoapses and periapses of a flight the map marks (issue #234). Pure.
 *
 * A flight can have hundreds, two each revolution. Always marked, however many there are:
 *  - the next apoapsis and periapsis after the time cursor. While the cursor is inside a burn, the first ones after the burn:
 *    the orbit it leads to, not the one passing by under thrust. Past the last ones, the last ones of the orbit the cursor is on;
 *  - the first ones after each burn still to be flown, and after the selected burn;
 *  - the selected one and the locked ones (`pinned`).
 * These are taken from those of the body whose sphere the craft is in (`main`): in orbit around the Moon, the Moon's.
 *
 * The rest fill in while the flight lists few events: all of them up to ALL_UP_TO, then two fewer for each event more, the last ones of
 * the flight first, and none from NONE_FROM on. So a drag that changes the number of revolutions adds or takes away a few at
 * a time at the far end, never all at once, and never one of the above.
 */

export interface Apsis {
  /** Index into result.events. */
  index: number;
  t: number;
  kind: 'periapsis' | 'apoapsis';
}

export interface BurnTimes {
  /** Ignition and cutoff, absolute s. */
  start: number;
  end: number;
  /** Still to be flown, or being flown. */
  planned: boolean;
}

/** Why one is marked: 'edited' (first after the selected burn), 'next' (after the cursor), 'after' (another burn), 'pinned', 'rest'. */
export type ApsisWhy = 'edited' | 'next' | 'after' | 'pinned' | 'rest';

export interface ApsisChoice {
  /** By event index. */
  why: Map<number, ApsisWhy>;
  /** The choice is the same for a cursor in [from, to). */
  from: number;
  to: number;
}

/** Listed events up to which every apsis is marked, and from which on only the chosen ones are. */
export const ALL_UP_TO = 40;
export const NONE_FROM = 60;

export function chooseApsides(o: {
  /** By time. */
  apsides: readonly Apsis[];
  burns: readonly BurnTimes[];
  cursor: number;
  /** The selected burn, or null. */
  selected: number | null;
  /** Events the flight lists, of every kind. */
  count: number;
  pinned?: readonly number[];
  /** Whether an apsis is one of the body that holds the craft then. */
  main?: (a: Apsis) => boolean;
}): ApsisChoice {
  const { apsides, burns, cursor } = o;
  const main = o.main ?? (() => true);
  const why = new Map<number, ApsisWhy>();
  const mark = (a: Apsis | undefined, w: ApsisWhy) => { if (a && !why.has(a.index)) why.set(a.index, w); };
  const kinds = ['periapsis', 'apoapsis'] as const;
  const first = (kind: Apsis['kind'], after: number) => apsides.find((a) => a.kind === kind && a.t > after && main(a));

  const sel = o.selected === null ? undefined : burns[o.selected];
  if (sel) for (const k of kinds) mark(first(k, sel.end), 'edited');

  const inside = burns.find((b) => b.start <= cursor && cursor < b.end);
  const after = inside ? inside.end : cursor;
  const passed = (kind: Apsis['kind']) => apsides.filter((a) => a.kind === kind && a.t <= cursor && a.t > leg).reverse().find(main);
  const leg = Math.max(-Infinity, ...burns.filter((b) => b.end <= cursor).map((b) => b.end));
  for (const k of kinds) mark(first(k, after) ?? (inside ? undefined : passed(k)), 'next');

  for (const b of burns) if (b.planned) for (const k of kinds) mark(first(k, b.end), 'after');
  const pinned = new Set(o.pinned);
  for (const a of apsides) if (pinned.has(a.index)) mark(a, 'pinned');

  let room = o.count <= ALL_UP_TO ? Infinity : Math.max(0, (ALL_UP_TO / (NONE_FROM - ALL_UP_TO)) * (NONE_FROM - o.count));
  for (const a of apsides) {
    if (room <= 0) break;
    if (why.has(a.index)) continue;
    why.set(a.index, 'rest');
    room--;
  }

  let from = -Infinity, to = Infinity;
  const edge = (t: number) => { if (t <= cursor) from = Math.max(from, t); else to = Math.min(to, t); };
  for (const a of apsides) edge(a.t);
  for (const b of burns) { edge(b.start); edge(b.end); }
  return { why, from, to };
}
