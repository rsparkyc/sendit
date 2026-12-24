/**
 * Locked marker labels (issue #224): which point of the orbit each one follows, and where on the screen it sits. Pure.
 *
 * A lock names a kind of point (apoapsis of Earth, an ascending node), the leg it is on (0: until the first burn ends, k: from the
 * cutoff of burn k on, so an apsis inside a burn belongs to the leg it ends) and which one of that leg it is, counted from the leg's start. So it stays on the same revolution of the same leg while the
 * orbit is edited, and never hops to whichever happens to be nearest. When burns are added or removed it stays with the point it was on.
 *
 * Locks belong to the view: kept per mission in the browser, never in the plan, a link or a submission.
 */

/** 'asc' / 'desc': plane crossings. 'closest': the closest approach to a body from outside its sphere of influence, one per body. */
export type LockKind = 'periapsis' | 'apoapsis' | 'closest' | 'asc' | 'desc' | 'impact' | 'atmosphere-entry' | 'atmosphere-exit' | 'enter' | 'exit';
const KINDS: readonly string[] = ['periapsis', 'apoapsis', 'closest', 'asc', 'desc', 'impact', 'atmosphere-entry', 'atmosphere-exit', 'enter', 'exit'];

export interface Lock {
  kind: LockKind;
  /** Body id; '' for plane crossings. */
  body: string;
  leg: number;
  order: number;
  /** Mission time of the point when last seen, s. */
  t: number;
  /** Top left corner of the label on the map, px. */
  x: number;
  y: number;
}

/** A point a lock may follow: its mission time and what it is. */
export interface LockPoint {
  kind: LockKind;
  body: string;
  t: number;
}

/** A burn's ignition and cutoff, mission time. */
export interface Span { start: number; end: number }

export type Followed<P> = { at: P } | 'pending' | 'none';

/** The leg that mission time t is on. */
export const legAt = (burns: readonly Span[], t: number): number => burns.filter((b) => b.end <= t).length;

const legStart = (burns: readonly Span[], leg: number) => (leg > 0 ? burns[Math.min(leg, burns.length) - 1]?.end ?? -Infinity : -Infinity);
const same = (l: { kind: LockKind; body: string }, p: LockPoint) => l.kind === p.kind && l.body === p.body;

/** What identifies the point p among `points` (sorted by time). */
export function identify(points: readonly LockPoint[], burns: readonly Span[], p: LockPoint): Pick<Lock, 'kind' | 'body' | 'leg' | 'order' | 't'> {
  const leg = p.kind === 'closest' ? 0 : legAt(burns, p.t);
  const from = legStart(burns, leg);
  return { kind: p.kind, body: p.body, leg, order: p.kind === 'closest' ? 0 : points.filter((x) => same(p, x) && x.t >= from && x.t < p.t).length, t: p.t };
}

/**
 * The point a lock follows now. `fresh`: up to where the points are current (a drag's preview is flown a piece at a time); one that may
 * still turn up beyond it is 'pending', and the label then waits where it is rather than say there is none.
 */
export function follow<P extends LockPoint>(lock: Pick<Lock, 'kind' | 'body' | 'leg' | 'order'>, points: readonly P[], burns: readonly Span[], fresh = Infinity): Followed<P> {
  if (lock.kind === 'closest') {
    const mine = points.filter((p) => p.body === lock.body && p.t <= fresh);
    // Passing closer, it becomes a periapsis inside the sphere of influence: still the closest approach.
    const c = mine.find((p) => p.kind === 'closest') ?? mine.find((p) => p.kind === 'periapsis');
    return c ? { at: c } : fresh < Infinity ? 'pending' : 'none';
  }
  const from = legStart(burns, lock.leg);
  const to = lock.leg < burns.length ? burns[Math.max(0, lock.leg)].end : Infinity;
  const p = points.filter((x) => same(lock, x) && x.t >= from && x.t < to && x.t <= fresh)[lock.order];
  return p ? { at: p } : fresh < to ? 'pending' : 'none';
}

/** Two ignitions within this (s) are the same burn's. */
const SAME = 0.5;

/** The lock after burns were added or removed: with the point it was on. `points` are those of the flight before. */
export function afterEdit(lock: Lock, points: readonly LockPoint[], before: readonly Span[], after: readonly Span[]): Lock {
  if (lock.kind === 'closest' || before.length === after.length) return lock;
  const same1 = (a: Span, b: Span) => Math.abs(a.start - b.start) < SAME;
  // Its leg's own burn, or the last one before that is still there.
  let j = 0;
  for (let k = Math.min(lock.leg, before.length); k > 0 && !j; k--) j = after.findIndex((s) => same1(s, before[k - 1])) + 1;
  // Burns put in between that and the point (one put right on it, as at an apoapsis: the next one after the burn).
  while (j < after.length && after[j].start <= lock.t && !before.some((s) => same1(s, after[j]))) j++;
  const from = legStart(after, j);
  const order = points.filter((x) => same(lock, x) && x.t >= from && x.t < lock.t - 1e-3).length;
  return { ...lock, leg: j, order };
}

/** Whether both follow the same point. */
export const sameLock = (a: Pick<Lock, 'kind' | 'body' | 'leg' | 'order'>, b: Pick<Lock, 'kind' | 'body' | 'leg' | 'order'>): boolean => a.kind === b.kind && a.body === b.body && a.leg === b.leg && a.order === b.order;

const nth = (n: number) => `${n}${n % 100 > 10 && n % 100 < 14 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;

/** Which of several it is, or '' when there is only the one. `burn`: a burn's name by index. */
export function whichOne(lock: Pick<Lock, 'kind' | 'body' | 'leg' | 'order'>, points: readonly LockPoint[], burns: readonly Span[], burn: (i: number) => string): string {
  if (lock.kind === 'closest') return '';
  const all = points.filter((p) => same(lock, p));
  if (all.length < 2 && lock.order === 0) return '';
  const leg = !burns.length ? '' : lock.leg > 0 ? `after ${burn(Math.min(lock.leg, burns.length) - 1)}` : `before ${burn(0)}`;
  return [lock.order > 0 ? nth(lock.order + 1) : leg ? '' : 'first', leg].filter(Boolean).join(' ');
}

export interface Rect { x: number; y: number; w: number; h: number }

export const within = (r: Rect, x: number, y: number): boolean => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;

/** A w x h box at (x, y), moved to lie inside `area`. */
export function inside(b: Rect, area: Rect): Rect {
  return { ...b, x: Math.max(area.x, Math.min(area.x + area.w - b.w, b.x)), y: Math.max(area.y, Math.min(area.y + area.h - b.h, b.y)) };
}

/** Near where the box is, inside the area and clear of the others by `gap` px (as asked for if there is no such place within `reach` px). */
export function clearOf(b: Rect, others: readonly Rect[], area: Rect, gap = 4, reach = 192): Rect {
  const hits = (q: Rect) => others.some((o) => q.x < o.x + o.w + gap && o.x < q.x + q.w + gap && q.y < o.y + o.h + gap && o.y < q.y + q.h + gap);
  const start = inside(b, area);
  if (!hits(start)) return start;
  for (let r = 1; r <= reach / 12; r++) for (const [dx, dy] of [[0, -1], [0, 1], [1, 0], [-1, 0], [1, -1], [1, 1], [-1, -1], [-1, 1]]) {
    const q = inside({ ...b, x: b.x + dx * r * 12, y: b.y + dy * r * 12 }, area);
    if (!hits(q)) return q;
  }
  return start;
}

/**
 * The arrow from a label's box to its point, or null when the point is under the label. A point outside `area` (or behind the camera: `dir`
 * then says which way it is) gets an arrow to the area's edge, toward it.
 */
export function arrow(b: Rect, p: { x: number; y: number } | null, area: Rect, dir?: { x: number; y: number }): { x0: number; y0: number; x1: number; y1: number; off: boolean } | null {
  const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
  const far = 1e6;
  const l = dir ? Math.hypot(dir.x, dir.y) || 1 : 1;
  const q = p ?? (dir ? { x: cx + (dir.x / l) * far, y: cy + (dir.y / l) * far } : null);
  if (!q) return null;
  const dx = q.x - cx, dy = q.y - cy;
  // Shares of the way at which it leaves the label's box and the area.
  const out = Math.min(Math.abs(dx) > 0 ? b.w / 2 / Math.abs(dx) : Infinity, Math.abs(dy) > 0 ? b.h / 2 / Math.abs(dy) : Infinity);
  const edge = Math.min(dx > 0 ? (area.x + area.w - cx) / dx : dx < 0 ? (area.x - cx) / dx : Infinity, dy > 0 ? (area.y + area.h - cy) / dy : dy < 0 ? (area.y - cy) / dy : Infinity);
  const off = edge < 1;
  const end = Math.min(1, edge);
  if ((end - out) * Math.hypot(dx, dy) < 4) return null;
  return { x0: cx + dx * out, y0: cy + dy * out, x1: cx + dx * end, y1: cy + dy * end, off };
}

const KEY = 'sendit.locks.v1';
const MAX = 20;

export function cleanLocks(x: unknown): Lock[] {
  if (!Array.isArray(x)) return [];
  const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
  const whole = (v: unknown) => Number.isInteger(v) && (v as number) >= 0;
  return x.filter((l) => l && typeof l === 'object' && KINDS.includes(l.kind) && typeof l.body === 'string' && whole(l.leg) && whole(l.order) && num(l.t) && num(l.x) && num(l.y))
    .slice(0, MAX).map((l) => ({ kind: l.kind, body: l.body, leg: l.leg, order: l.order, t: l.t, x: l.x, y: l.y }));
}

function readAll(): Record<string, unknown> {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

export const loadLocks = (missionId: string): Lock[] => cleanLocks(readAll()[missionId]);

export function saveLocks(missionId: string, locks: readonly Lock[]): void {
  const all = readAll();
  if (locks.length) all[missionId] = locks;
  else delete all[missionId];
  try {
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    /* not persistent */
  }
}
