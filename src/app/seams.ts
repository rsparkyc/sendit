/**
 * Where a drawn line goes over from one flight to another. While a burn is dragged the line is put together from the flights of
 * several edits: the newest one's orbit after the burn, and past that what there is of earlier ones. At the same time those are at
 * different places, so nothing goes from one to the other: no line is drawn there, and no place read (#394). Pure.
 *
 * A seam is a time: the last sample at or before it is of one flight, the next one of another.
 */

/** A piece of the line, from `from` (absolute s) to the next one, and whose flight it is of. `on`: it goes on from the piece before it. */
export interface Piece<R> { readonly from: number; readonly run: R; readonly on: boolean }

/** The line of one flight, or one put together before, with these seams: `run`'s up to the first, and past each one some other's. */
export const piecesOf = <R>(run: R, other: (k: number) => R, seams: readonly number[] = []): Piece<R>[] => [{ from: -Infinity, run, on: true }, ...seams.map((from, k) => ({ from, run: other(k), on: false }))];

/** The pieces after the stretch between two times is replaced with `run`'s (to: Infinity, nothing is left past it). `on`: it goes on from the line's first piece, if that is what is before it. */
export function putPiece<R>(pieces: readonly Piece<R>[], run: R, from: number, to: number, on = false): Piece<R>[] {
  const before = pieces.filter((p) => p.from < from), out = [...before];
  const last = before[before.length - 1];
  if (last?.run !== run) out.push({ from, run, on: !last || (on && last === pieces[0]) });
  if (to < Infinity) {
    const after = [...pieces].reverse().find((p) => p.from <= to);
    if (after && after.run !== run) out.push({ from: to, run: after.run, on: false });
    // (A piece that began at `to` or before is what was just added.)
    out.push(...pieces.filter((p) => p.from > to));
  }
  return out;
}

/** The seams between them, in order. */
export const seamsOf = (pieces: readonly Piece<unknown>[]): number[] => pieces.filter((p) => !p.on).map((p) => p.from);

/** Whether there is a seam between a sample at `a` and the next one at `b`. */
export function seamBetween(seams: readonly number[] | undefined, a: number, b: number): boolean {
  if (seams) for (const s of seams) if (a <= s && s < b) return true;
  return false;
}

/** The vertices (ascending times) from which no line goes to the next one. */
export function gapsAt(times: ArrayLike<number>, seams: readonly number[] | undefined): number[] {
  const out: number[] = [];
  for (const s of seams ?? []) {
    let lo = 0, hi = times.length;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (times[m] <= s) lo = m + 1;
      else hi = m;
    }
    if (lo > 0 && lo < times.length && out[out.length - 1] !== lo - 1) out.push(lo - 1);
  }
  return out;
}
