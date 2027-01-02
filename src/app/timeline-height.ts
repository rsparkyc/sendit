/**
 * How tall the timeline is, and what its marks do with the room (timeline.ts). Pure: no DOM. Lengths are px.
 *
 * The ruler and the line over the marks (✂, the stage tags, "Now") keep their size at any height. The rest is the marks':
 * they get larger, and what stands too close together for one row goes to rows above it.
 */

/** As tall as it has always been: the usual height, and the least. */
export const USUAL = 42;
/** The most, as a part of the browser window's height. */
export const MOST = 0.25;
/** The line above the marks, and the ruler below them. */
const ABOVE = 12, RULER = 22;
/** Marks in a row with others closer than this are drawn as one. */
const JOIN = 5;
const KEY = 'sendit.timeline.height.v1';

/** The most it can be in a browser window this tall. */
export const mostHeight = (windowHeight: number): number => Math.max(USUAL, Math.floor(MOST * windowHeight));

/** The height the player gave it, from what was kept: anything but a height above the usual one is the usual one. */
export function parseHeight(kept: string | null): number {
  const h = Number(kept);
  return Number.isFinite(h) && h > USUAL ? h : USUAL;
}

export function readHeight(): number {
  try {
    return parseHeight(localStorage.getItem(KEY));
  } catch {
    return USUAL;
  }
}

export function keepHeight(h: number): void {
  try {
    if (h > USUAL) localStorage.setItem(KEY, String(Math.round(h)));
    else localStorage.removeItem(KEY);
  } catch { /* not persistent */ }
}

export interface MarkRows {
  /** How tall a burn is, and how large an event's mark. */
  burn: number;
  mark: number;
  rows: number;
  /** Where a row's marks stand, from the foot of the lane. The lowest is the burns' too; the others are clear of them. */
  foot(row: number): number;
}

/** What the marks make of a timeline `height` tall; `burns`: the plan has some. Without, the lowest row is like the others. */
export function markRows(height: number, burns = true): MarkRows {
  const room = Math.max(8, height - ABOVE - RULER), more = room - 8;
  // (A quarter of what is added is the burns', so that a timeline with few marks is not left empty either.)
  const mark = 8 + 6 * Math.min(1, more / 100), burn = burns ? 8 + more / 4 : mark, pitch = mark + 4;
  // (A node's tick is 2 px taller than its burn.)
  const first = burn + 4;
  return { burn, mark, rows: 1 + Math.max(0, Math.floor((room - first + 4) / pitch)), foot: (row) => (row ? first + (row - 1) * pitch : 0) };
}

/**
 * Put marks in rows: each in the lowest one with room for it, `apart` px from the one before. Where none has, in the
 * emptiest, and if it stands too close to be told apart there, in one with the mark before it. `taken`: what is in the way in
 * a row. Marks out of view go in too, so that a pan of the scale moves none to another row.
 */
export function packRows<T extends { x: number }>(marks: readonly T[], rows: number, apart: number, taken: (mark: T, row: number) => boolean = () => false): { row: number; marks: T[] }[] {
  const out: { row: number; marks: T[] }[] = [];
  const last: ({ x: number; marks: T[] } | undefined)[] = [];
  for (const mark of [...marks].sort((p, q) => p.x - q.x)) {
    let row = -1, room = -Infinity;
    for (let r = 0; r < rows && room < apart; r++) {
      if (taken(mark, r)) continue;
      const d = mark.x - (last[r]?.x ?? -Infinity);
      if (d > room) [row, room] = [r, d];
    }
    if (row < 0) [row, room] = [0, mark.x - (last[0]?.x ?? -Infinity)];
    const before = last[row];
    if (before && room < JOIN) {
      before.marks.push(mark);
      before.x = mark.x;
    } else {
      const g = { row, marks: [mark] };
      out.push(g);
      last[row] = { x: mark.x, marks: g.marks };
    }
  }
  return out;
}
