import { describe, expect, it } from 'vitest';
import { gapsAt, piecesOf, putPiece, seamBetween, seamsOf, type Piece } from './seams';

type P = readonly Piece<string>[];
const start = (seams?: number[]): P => piecesOf('was', (k) => `other ${k}`, seams);
/** Whose the line is at a time. */
const at = (p: P, t: number) => p.filter((x) => x.from <= t).pop()!.run;

describe('a line put together from several flights', () => {
  it('has a seam where an edit has been flown to, and none where it goes on from the burn', () => {
    let p = putPiece(start(), 'a', 100, 200, true);
    expect(seamsOf(p)).toEqual([200]);
    // More of the same edit moves it; the end of the flight leaves none.
    p = putPiece(p, 'a', 200, 500);
    expect(seamsOf(p)).toEqual([500]);
    expect(seamsOf(putPiece(p, 'a', 500, Infinity))).toEqual([]);
  });

  it('keeps every one: a newer orbit after the burn, on the rest of an older edit, on a still older one', () => {
    let p = putPiece(putPiece(start(), 'a', 100, 200, true), 'a', 200, 500);
    p = putPiece(p, 'b', 100, 200, true);
    expect(seamsOf(p)).toEqual([200, 500]);
    // An edit's rest that is not the one's whose orbit is drawn.
    p = putPiece(p, 'c', 200, 300);
    expect(seamsOf(p)).toEqual([200, 300, 500]);
    expect([50, 150, 250, 400, 600].map((t) => at(p, t))).toEqual(['was', 'b', 'c', 'a', 'was']);
    p = putPiece(p, 'd', 100, 350, true);
    expect(seamsOf(p)).toEqual([350, 500]);
    expect(at(p, 400)).toBe('a');
    expect(seamsOf(putPiece(p, 'e', 100, Infinity, true))).toEqual([]);
  });

  it('follows a burn that is moved in time', () => {
    let p = putPiece(start(), 'a', 100, 200, true);
    // Earlier: the new orbit goes on from the flight that was grabbed.
    p = putPiece(p, 'b', 80, 180, true);
    expect(seamsOf(p)).toEqual([180, 200]);
    // Later: that flight is put back up to there first.
    p = putPiece(putPiece(p, 'was', 80, 120), 'c', 120, 220, true);
    expect(seamsOf(p)).toEqual([220]);
    expect([90, 150, 300].map((t) => at(p, t))).toEqual(['was', 'c', 'was']);
  });

  it('takes over those of the line that was there', () => {
    const p = start([300, 700]);
    expect(seamsOf(p)).toEqual([300, 700]);
    expect(seamsOf(putPiece(p, 'a', 100, 200, true))).toEqual([200, 300, 700]);
    // It goes on only from the flight that was grabbed.
    expect(seamsOf(putPiece(p, 'a', 400, 500, true))).toEqual([300, 400, 500, 700]);
  });

  it('is between the last sample at a seam or before it and the next one', () => {
    const t = [0, 10, 20, 30, 40];
    expect(gapsAt(t, [10, 25])).toEqual([1, 2]);
    expect(gapsAt(t, [11, 19])).toEqual([1]);
    // None past either end.
    expect(gapsAt(t, [-5, 40, 99])).toEqual([]);
    expect(gapsAt(t, undefined)).toEqual([]);
    for (let i = 0; i < 4; i++) expect(seamBetween([10, 25], t[i], t[i + 1])).toBe([1, 2].includes(i));
  });
});
