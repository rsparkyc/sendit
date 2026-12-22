import { describe, expect, it } from 'vitest';
import { afterEdit, arrow, cleanLocks, clearOf, follow, identify, inside, whichOne, type Lock, type LockPoint } from './locks';

const pt = (kind: LockPoint['kind'], t: number, body = 'earth'): LockPoint => ({ kind, body, t });
/** Apsides every 50 s from `from`: Pe, Ap, Pe, ... */
const orbit = (from: number, to: number, half = 50) => Array.from({ length: Math.floor((to - from) / half) }, (_, i) => pt(i % 2 ? 'apoapsis' : 'periapsis', from + (i + 1) * half));
/** Burns of 2 s, by ignition. */
const B = (...starts: number[]) => starts.map((start) => ({ start, end: start + 2 }));
const at = (x: ReturnType<typeof follow>) => (typeof x === 'string' ? x : x.at.t);
const lock = (points: LockPoint[], starts: number[], p: LockPoint): Lock => ({ ...identify(points, B(...starts), p), x: 0, y: 0 });

describe('which point a lock follows', () => {
  const points = orbit(0, 1000);
  it('the one it was made on, by leg and order', () => {
    for (const starts of [[], [220], [220, 610]]) for (const p of points) expect(at(follow(lock(points, starts, p), points, B(...starts)))).toBe(p.t);
  });

  it('stays on that revolution while the leg’s period changes, not on whichever is nearest', () => {
    const l = lock(points, [220], pt('periapsis', 450));
    expect([l.leg, l.order]).toEqual([1, 2]);
    const longer = [...orbit(0, 220), ...orbit(220, 1000, 90)];
    expect(at(follow(l, longer, B(220)))).toBe(220 + 5 * 90);
  });

  it('waits for a preview that has not got there yet, and says so when there is none', () => {
    const l = lock(points, [220], pt('apoapsis', 400));
    expect(follow(l, points, B(220), 380)).toBe('pending');
    expect(at(follow(l, points, B(220), 400))).toBe(400);
    // An escape: no apoapsis after the burn; and back.
    const escape = points.filter((p) => p.t < 220 || p.kind === 'periapsis');
    expect(follow(l, escape, B(220))).toBe('none');
    expect(at(follow(l, points, B(220)))).toBe(400);
    // Its leg ends before the preview does.
    expect(follow(l, points, B(220, 300), 380)).toBe('none');
  });

  it('a closest approach stays the same body’s when it becomes a periapsis inside its sphere', () => {
    const l = lock([pt('closest', 500, 'moon')], [100], pt('closest', 500, 'moon'));
    expect(at(follow(l, [...points, pt('periapsis', 520, 'moon')], B(100, 200)))).toBe(520);
    expect(follow(l, points, B(100))).toBe('none');
  });
});

describe('burns added and removed', () => {
  const points = orbit(0, 1000);
  const moved = (p: LockPoint, before: number[], after: number[]) => {
    const l = afterEdit(lock(points, before, p), points, B(...before), B(...after));
    return at(follow(l, points, B(...after)));
  };
  it('it stays with its point', () => {
    for (const p of points) for (const [a, b] of [[[], [220]], [[220], []], [[220], [120, 220]], [[220], [220, 610]], [[120, 220], [220]], [[120, 220, 610], [120, 610]], [[220], [110, 220, 410]]]) {
      expect(moved(p, a, b), `${p.kind} ${p.t} ${a} -> ${b}`).toBe(p.t);
    }
  });
  it('a node before the locked point takes the lock onto its leg, so dragging it moves the label', () => {
    const l = afterEdit(lock(points, [], pt('apoapsis', 300)), points, B(), B(280));
    expect([l.leg, l.order]).toEqual([1, 0]);
    // A burn centered on it: the first one after that burn.
    const on = afterEdit(lock(points, [], pt('apoapsis', 300)), points, B(), [{ start: 290, end: 310 }]);
    expect(at(follow(on, points, [{ start: 290, end: 310 }]))).toBe(400);
    expect(afterEdit(lock(points, [], pt('apoapsis', 300)), points, B(), B(310)).leg).toBe(0);
  });
});

it('says which one it is only when there are several', () => {
  const name = (i: number) => `Burn ${i + 1}`;
  const l = (leg: number, order: number) => ({ kind: 'apoapsis' as const, body: 'earth', leg, order });
  expect(whichOne(l(0, 0), [pt('apoapsis', 5)], B(), name)).toBe('');
  expect(whichOne(l(0, 0), orbit(0, 400), B(), name)).toBe('first');
  expect(whichOne(l(0, 1), orbit(0, 400), B(), name)).toBe('2nd');
  expect(whichOne(l(1, 0), orbit(0, 400), B(120), name)).toBe('after Burn 1');
  expect(whichOne(l(0, 2), orbit(0, 400), B(320), name)).toBe('3rd before Burn 1');
});

describe('on the screen', () => {
  const area = { x: 0, y: 50, w: 800, h: 400 };
  const box = { x: 100, y: 100, w: 80, h: 20 };
  it('stays inside the map, and clear of the others', () => {
    expect(inside({ ...box, x: 790, y: 0 }, area)).toMatchObject({ x: 720, y: 50 });
    const q = clearOf(box, [box], area);
    expect(Math.abs(q.y - box.y) >= box.h || Math.abs(q.x - box.x) >= box.w).toBe(true);
  });
  it('the arrow ends on the point, or at the edge toward it', () => {
    expect(arrow(box, { x: 400, y: 110 }, area)).toEqual({ x0: 180, y0: 110, x1: 400, y1: 110, off: false });
    expect(arrow(box, { x: 1200, y: 110 }, area)).toMatchObject({ x1: 800, y1: 110, off: true });
    expect(arrow(box, null, area, { x: 0, y: 1 })).toMatchObject({ x1: 140, off: true });
    expect(arrow(box, null, area, { x: 0, y: 1 })!.y1).toBeCloseTo(450, 6);
    expect(arrow(box, { x: 140, y: 112 }, area)).toBeNull();
  });
});

it('ignores unusable saved locks', () => {
  const l = { kind: 'apoapsis', body: 'earth', leg: 1, order: 0, t: 5, x: 1, y: 2 };
  expect(cleanLocks([l, { ...l, kind: 'x' }, { ...l, leg: -1 }, { ...l, x: null }, null, 3])).toEqual([l]);
  expect(cleanLocks({})).toEqual([]);
});
