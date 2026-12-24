/** The windows' pure geometry, placement and persistence. */
import { describe, expect, it } from 'vitest';
import { DEFAULT_OPACITY, EDGE, FLOAT_MIN_H, FLOAT_MIN_W, GAP, OPACITY_MIN, PLACE_VERSION, clampRect, isBuried, parseArrangement, placeRect, placesFromTabs, roomySize, type Rect } from './float-geom';

describe('floating window geometry', () => {
  it('keeps a window wholly inside the viewport', () => {
    const r = clampRect({ x: 1500, y: -50, w: 400, h: 300 }, 1280, 720);
    expect(r).toEqual({ x: 1280 - EDGE - 400, y: EDGE, w: 400, h: 300 });
    const l = clampRect({ x: -900, y: 9000, w: 400, h: 300 }, 1280, 720);
    expect(l.x).toBe(EDGE);
    expect(l.y + l.h).toBe(720 - EDGE);
  });
  it('shrinks a window larger than the viewport rather than pushing it off-screen', () => {
    const r = clampRect({ x: 100, y: 100, w: 2000, h: 1500 }, 1000, 600);
    expect(r).toEqual({ x: EDGE, y: EDGE, w: 1000 - 2 * EDGE, h: 600 - 2 * EDGE });
  });
  it('never below the minimum size (when the viewport allows it)', () => {
    const r = clampRect({ x: 10, y: 10, w: 20, h: 20 }, 1280, 720);
    expect(r.w).toBe(FLOAT_MIN_W);
    expect(r.h).toBe(FLOAT_MIN_H);
  });
  it('a collapsed window may sit lower: only its title bar must fit', () => {
    const r = clampRect({ x: 10, y: 700, w: 300, h: 400 }, 1280, 720, 34);
    expect(r.y).toBe(720 - EDGE - 34);
    expect(r.h).toBe(400);
  });
  it('a window with a minimum of its own keeps to it', () => {
    const r = clampRect({ x: 10, y: 10, w: 20, h: 20 }, 1280, 720, undefined, { w: 340, h: 300 });
    expect([r.w, r.h]).toEqual([340, 300]);
  });
});

const free = { left: 0, top: 60, right: 1140, bottom: 600 };
const hit = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

describe('where a window opens', () => {
  it('a window told to stay is cut to its own column', () => {
    const top = placeRect({ w: 280, h: 170 }, 'right', free, []);
    expect(placeRect({ w: 280, h: 500 }, 'right', free, [top]).x).not.toBe(top.x);
    expect(placeRect({ w: 280, h: 500 }, 'right', free, [top], [], { stay: true })).toMatchObject({ x: top.x, y: top.y + top.h + GAP });
  });
  it('rather over another window than cut below what it needs', () => {
    const there = [{ x: 8, y: 68, w: 380, h: 520 }, { x: 832, y: 68, w: 300, h: 170 }];
    expect(placeRect({ w: 440, h: 500 }, 'left', free, there).h).toBeLessThan(400);
    expect(placeRect({ w: 440, h: 500 }, 'left', free, there, [], { squeeze: 375 }).h).toBeGreaterThanOrEqual(375);
  });
  it('in the top corner of its side, inside the free map', () => {
    expect(placeRect({ w: 300, h: 200 }, 'left', free, [])).toEqual({ x: GAP, y: 60 + GAP, w: 300, h: 200 });
    expect(placeRect({ w: 300, h: 200 }, 'right', free, [])).toEqual({ x: 1140 - GAP - 300, y: 60 + GAP, w: 300, h: 200 });
  });
  it('under a window already there, then beside it when the column is full', () => {
    const top = placeRect({ w: 300, h: 200 }, 'right', free, []);
    const under = placeRect({ w: 300, h: 250 }, 'right', free, [top]);
    expect(under).toMatchObject({ x: top.x, y: top.y + top.h + GAP });
    const third = placeRect({ w: 300, h: 250 }, 'right', free, [top, under]);
    expect(third.x).toBe(top.x - GAP - 300);
    for (const o of [top, under]) expect(hit(third, o)).toBe(false);
  });
  it('clear of the body in focus and of the other windows while there is room', () => {
    const body: Rect = { x: 470, y: 230, w: 200, h: 200 };
    const placed: Rect[] = [];
    for (const [w, h, side] of [[300, 180, 'right'], [300, 300, 'right'], [380, 500, 'left']] as const) {
      const r = placeRect({ w, h }, side, free, placed, [body]);
      expect(hit(r, body)).toBe(false);
      for (const o of placed) expect(hit(r, o)).toBe(false);
      placed.push(r);
    }
  });
  it('is cut to the height left rather than leaving the map, and always lands somewhere', () => {
    const r = placeRect({ w: 360, h: 760 }, 'left', free, []);
    expect(r.y + r.h).toBe(600 - GAP);
    const all = [{ x: 0, y: 0, w: 2000, h: 2000 }];
    const crowded = placeRect({ w: 360, h: 760 }, 'left', free, all, all);
    expect(crowded.x).toBeGreaterThanOrEqual(0);
    expect(crowded.x + crowded.w).toBeLessThanOrEqual(1140);
  });
  it('a large window leaves the middle of the map clear, down to its smallest size', () => {
    expect(roomySize(free, { w: 460, h: 740 }, { w: 340, h: 300 })).toEqual({ w: 448, h: 524 });
    expect(roomySize({ ...free, right: 600 }, { w: 460, h: 740 }, { w: 340, h: 300 }).w).toBe(340);
  });
  it('is buried only under a window in front that covers part of it', () => {
    const r = { x: 0, y: 0, w: 100, h: 100 };
    expect(isBuried(r, 1, [{ rect: { x: 50, y: 50, w: 100, h: 100 }, z: 2 }])).toBe(true);
    expect(isBuried(r, 3, [{ rect: { x: 50, y: 50, w: 100, h: 100 }, z: 2 }])).toBe(false);
    expect(isBuried(r, 1, [{ rect: { x: 100, y: 0, w: 100, h: 100 }, z: 2 }])).toBe(false);
  });
});

describe('saved windows', () => {
  const place = { x: 10, y: 20, w: 300, h: 200, collapsed: true, opacity: 0.6, z: 4, fit: false };
  it('nothing saved, or nonsense, is a first visit', () => {
    for (const v of [null, undefined, 3, 'x', []]) expect(parseArrangement(v)).toBeNull();
  });
  it('comes back as it was saved, without what is malformed', () => {
    const saved = { burn: { open: true, z: 4, place }, map: { open: false, z: 1 } };
    expect(parseArrangement(JSON.parse(JSON.stringify(saved)))).toEqual(saved);
    expect(parseArrangement({ ...saved, 'Bad key!': { open: true }, orbit: 7, results: { open: 'yes', place: { x: 'a' } } })).toEqual({ ...saved, results: { open: false, z: 0 } });
  });
  it('an opacity out of range or missing is put right', () => {
    const o = (opacity: unknown) => parseArrangement({ burn: { open: true, z: 1, place: { ...place, opacity } } })!.burn.place!.opacity;
    expect([o(0), o(5), o(undefined)]).toEqual([OPACITY_MIN, 1, DEFAULT_OPACITY]);
  });

  it('the opacity windows used to have by themselves becomes the one they have now, unless it was chosen since', () => {
    const o = (more: object) => parseArrangement({ burn: { open: true, z: 1, place: { ...place, ...more } } })!.burn.place!.opacity;
    expect(o({ opacity: 0.85 })).toBe(DEFAULT_OPACITY);
    expect(o({ opacity: 0.85, v: PLACE_VERSION })).toBe(0.85);
    expect(o({ opacity: 0.8 })).toBe(0.8);
  });
  it('of the layout with tabs only the planner keeps its place, closed', () => {
    const old = { v: 1, tab: 'orbit', dockR: 460, floats: { wide: { nodes: place } }, windows: { planner: { ...place, open: true } } };
    expect(placesFromTabs(old)).toEqual({ planner: { open: false, z: 4, place } });
    for (const v of [null, 'x', {}, { windows: 3 }, { windows: { planner: { x: 1 } } }]) expect(placesFromTabs(v)).toEqual({});
  });
});
