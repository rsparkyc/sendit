/**
 * One leg of a flyby chain, from after a flyby to the pass of the next stop (#317): the correction burn that takes the
 * least, over when it fires, which way it points and, as far as the next stop allows, when the ship arrives.
 *
 * Why not the corrector of planner-core.ts, which refines a burn already chosen (its time, and the planned arrival date):
 *  - On a return to the same body after whole years, the ship is back where it began however it left: only its period
 *    counts, and of the rest of a burn there is nothing left at the end. A burn soon after the flyby can then shift the
 *    pass along one line of the B-plane and no further; what lies across that line takes hundreds of m/s, or cannot be
 *    solved. A burn a good part of a revolution away from the return can do both. So several times are tried.
 *  - A chain meets the centers of the planets, without their pull. Jupiter's makes the real ship arrive weeks early, and
 *    holding the chain's date costs hundreds of m/s. So the date is free, at a price where another stop follows.
 *
 * The aim is first the chain's own line of approach, where the planet's pull begins, then the B-plane there, days and hours
 * before the pass. A trial flight that ends in a body is a failed trial, and no more.
 */
import { aimDistance, aimPoint, periapsisRadius, type AimPoint, type Vec3 } from './pass';
import { leastNorm, norm3 } from './newton';
import type { Burn, sourcedEphemeris } from './physics';
import { flyToTarget, propagate } from './planning-layer';
import { bPlaneAim, sideOf, stagingOffsets } from './transfer';

type Ephemeris = ReturnType<typeof sourcedEphemeris>;
const DAY = 86400;
const G0 = 9.80665;

export interface LegStart {
  /** State before the burn, coasting: barycentric, with the mass; and its time, s TDB. */
  y: ArrayLike<number>;
  t: number;
}

export interface LegGoal {
  /** Body index, its gm, radius and sphere of influence, m. */
  body: number;
  mu: number;
  radius: number;
  soi: number;
  /** Radius to pass at, m, and on which side (deg; null: the nearest). */
  rp: number;
  theta: number | null;
  /** The chain's arrival: date, and v-infinity, m/s. */
  t: number;
  vInf: Vec3;
  /** Date of the stop after it: being late, or early, is then made up on that leg. Null: there is none. */
  next: number | null;
  /** What being a second late or early counts for, m/s, in place of what `next` gives. */
  late?: number;
  /** What a day is in the chain's system, s (planning/system.ts). */
  tick?: number;
}

export interface LegBurn {
  /** Middle of the burn, s TDB, and its delta-v in `frame`, m/s. */
  t: number;
  dv: Vec3;
  /** The unknowns it comes from. */
  x: Vec3;
  /** Closest approach: radius and time. */
  rp: number;
  tPass: number;
  side: number;
}

/**
 * A burn that follows right on another that is worked out with it (the two parts of a departure, planner-core.ts split): what
 * three unknowns of about 1 m/s each make of both. It begins a second after the state it starts from, however long it is.
 */
export type Following = (x: ArrayLike<number>) => { from: LegStart; dv: Vec3 };

/** `cost`: its delta-v, m/s, before `refine` closes in on the pass. */
export type LegSolution = LegBurn & { cost: number; refine(): LegBurn | null };

export interface LegEngine {
  thrust: number;
  isp: number;
}

/** The finite burn of delta-v `dv`, centered on `t`. */
export function burnAt(t: number, dv: ArrayLike<number>, mass: number, e: LegEngine, frame: Burn['frame']): Burn {
  const n = Math.hypot(dv[0], dv[1], dv[2]);
  const ve = e.isp * G0;
  const duration = ((mass * ve) / e.thrust) * (1 - Math.exp(-n / ve));
  return { tStart: t - duration / 2, duration, thrust: e.thrust, isp: e.isp, direction: n > 0 ? [dv[0] / n, dv[1] / n, dv[2] / n] : [1, 0, 0], frame };
}

/** The leg for a burn at `t`, or null when none was found. `x0`: where to begin, m/s; `near`: it is a solution for almost the same goal. */
export function solveLeg(ephem: Ephemeris, start: LegStart, t: number, engine: LegEngine, frame: Burn['frame'], goal: LegGoal, rtol: number, x0: readonly number[] = [0, 0, 0], following: Following | null = null, near = false): LegSolution | null {
  const { mu, soi, tick = DAY } = goal;
  const startOf = (x: ArrayLike<number>): LegStart => following?.(x).from ?? start;
  const speed = norm3(goal.vInf);
  // The search needs no more than its steps can tell; closing in on the pass gets the full accuracy.
  let tol0 = following ? rtol : Math.max(rtol, 1e-9);
  const s = new Float64Array(6);
  const burns = (x: ArrayLike<number>): Burn[] => {
    if (following) {
      const { from, dv } = following(x);
      return [{ ...burnAt(t, dv, from.y[6], engine, frame), tStart: from.t + 1 }];
    }
    return Math.hypot(x[0], x[1], x[2]) > 1e-9 ? [burnAt(t, x, start.y[6], engine, frame)] : [];
  };
  const about = (x: ArrayLike<number>, tq: number): { r: Vec3; v: Vec3 } => {
    const b = burns(x);
    const from = startOf(x);
    if (b.length && !(b[0].tStart > from.t && b[0].tStart + b[0].duration < tq)) throw new Error('no room for so long a burn');
    const y = propagate(ephem, from.y, from.t, tq, b, { rtol: tol0 }).y;
    ephem.bodyState(goal.body, tq, s);
    return { r: [y[0] - s[0], y[1] - s[1], y[2] - s[2]], v: [y[3] - s[3], y[4] - s[4], y[5] - s[5]] };
  };
  /** The aim point at tb. (A flight past the body by then, or on its way elsewhere, is none: the pass it goes by is long gone.) */
  const point = (x: ArrayLike<number>, tb: number): AimPoint => {
    const { r, v } = about(x, tb);
    const p = aimPoint(r, v, mu);
    if (!(p.dtPeri > 0) || Math.abs(tb + p.dtPeri - goal.t) > Math.max(60 * tick, 0.3 * (goal.t - t))) throw new Error('not on its way to a pass');
    return p;
  };
  /** What arriving a second off the plan takes to make up on the way to the next stop, m/s; at the last stop nothing. */
  // (A departure in two parts keeps the chain's date, within hours, as the corrector of a whole one does: a flight that gets
  // there weeks early may be cheaper, but the flyby then no longer turns it where the chain goes.)
  let late = goal.late ?? (following ? (30 * speed) / (goal.t - t) : goal.next !== null ? speed / (goal.next - goal.t) : 0);
  /** Difference step, m/s. (From low orbit a flight's own small errors have grown by the pass.) */
  const h = following ? 0.1 : 0.01;

  /** The aim point at tb: at the distance that gives the pass, on the side asked for, or on any (theta null). A fourth unknown, what being late costs, goes with a next stop. */
  const aim = (tb: number, from: readonly number[], theta: number | null, tol: number, b?: number) => {
    let last: { key: string; p: AimPoint } | null = null;
    const f = (z: number[]): number[] => {
      const key = `${z[0]},${z[1]},${z[2]}`;
      if (last?.key !== key) last = { key, p: point(z, tb) };
      const { p } = last;
      const want = b ?? aimDistance(goal.rp, p, mu);
      const off = theta === null ? [Math.hypot(p.bt, p.br) - want] : (({ bt, br }) => [p.bt - bt, p.br - br])(bPlaneAim(want, theta));
      return late ? [...off, speed * (tb + p.dtPeri - goal.t - z[3] / late)] : off;
    };
    const z0 = late ? [from[0], from[1], from[2], from[3] ?? late * (tb + point(from, tb).dtPeri - goal.t)] : from.slice(0, 3);
    return leastNorm(f, z0, tol, [h, h, h, 0.01].slice(0, z0.length));
  };

  // Where the planet's pull begins (for Jupiter 100 days out), but on the leg's second half.
  const lead = Math.min(Math.max(soi / speed, 5 * tick), 0.4 * (goal.t - t));
  const coarse = (from: readonly number[]) => {
    let z = from;
    let T = goal.t;
    let best: ReturnType<typeof aim> = null;
    for (const off of [lead, stagingOffsets(soi, speed).first]) {
      if (off > lead) continue;
      for (let k = 0; k < 4; k++) {
        const tb = Math.max(T - off, t + 0.5 * (T - t));
        const r = aim(tb, z, goal.theta, off === lead ? 1e6 : 1e4);
            // (Not all the way, but near: from closer in it often gets there.)
        if (!r || !(r.miss < 0.5 * soi)) return null;
        z = r.x;
        best = r;
        const t1 = tb + point(z, tb).dtPeri;
        const moved = Math.abs(t1 - T);
        T = t1;
        if (moved < 0.2 * off) break;
      }
    }
    return best && best.miss < 0.05 * goal.rp + 1e5 ? { z, T } : null;
  };
  const attempt = (f: () => ReturnType<typeof coarse>) => { try { return f(); } catch { return null; } };
  /** Onto the chain's line of approach. */
  const line = () => {
    const tq = goal.t - lead;
    const r = leastNorm((x) => about(x, tq).r.map((q, k) => q + goal.vInf[k] * lead), x0.slice(0, 3), soi / 20, [h, h, h], 300, 25);
    return r && r.miss < soi ? coarse(r.x) : null;
  };
  const cost = (q: { z: readonly number[] }) => Math.hypot(q.z[0], q.z[1], q.z[2]);
  const search = () => {
    const c = attempt(() => coarse(x0));
    if (c && (near || cost(c) < 5)) return c;
    // What it costs depends on where it began, when it is far.
    const other = attempt(line);
    return other && (!c || cost(other) < cost(c)) ? other : c;
  };
  let c = search();
  if (!c && !late) {
    // A date quite free can run away from a dear leg: tie it to the plan's.
    late = speed / (goal.t - t);
    c = search();
  }
  if (!c) return null;
  const { z, T } = c;
  const close = stagingOffsets(soi, speed);

  /** The pass a flight makes. */
  const pass = (x: ArrayLike<number>, tPass: number): { rp: number; t: number } => {
    try {
      const from = startOf(x);
      const e = flyToTarget(ephem, goal.body, from.y, from.t, tPass + Math.min(close.first, 0.05 * (tPass - t)), tPass, burns(x), { rtol, searchFrom: tPass - close.first });
      if (Number.isFinite(e.closest)) return { rp: e.closest, t: e.tClosest };
    } catch { /* it ends in the body: the pass it would have made */ }
    const tb = tPass - close.second;
    const p = point(x, tb);
    return { rp: periapsisRadius([p.w * Math.hypot(p.bt, p.br), 0, 0], p.e, mu), t: tb + p.dtPeri };
  };
  const of = (x: ArrayLike<number>, q: { rp: number; t: number }, side: number): LegBurn => ({ t, dv: following?.(x).dv ?? [x[0], x[1], x[2]], x: [x[0], x[1], x[2]], rp: q.rp, tPass: q.t, side });
  const p0 = point(z, T - close.first < t ? T - 0.5 * (T - t) : T - close.first);
  const side = goal.theta ?? sideOf(p0.bt, p0.br);
  return {
    ...of(z, { rp: goal.rp, t: T }, side),
    cost: cost(c),
    /** Hours out, and the distance of the aim point until the flight passes as asked. */
    refine: () => {
      tol0 = rtol;
      try {
        const tb = Math.max(T - close.second, t + 0.5 * (T - t));
        let x: readonly number[] = z;
        let b: number | undefined;
        const tried: { b: number; x: readonly number[]; q: { rp: number; t: number } }[] = [];
        for (let k = 0; k < 7; k++) {
          const r = aim(tb, x, side, 200, b);
          if (!r || r.miss > 5e3) break;
          x = r.x;
          const p = point(x, tb);
          tried.push({ b: Math.hypot(p.bt, p.br), x, q: pass(x, tb + p.dtPeri) });
          tried.sort((u, w) => Math.abs(u.q.rp - goal.rp) - Math.abs(w.q.rp - goal.rp));
          const [a0, a1] = tried;
          if (Math.abs(a0.q.rp - goal.rp) < 1000) break;
          const slope = a1 && a1.q.rp !== a0.q.rp ? (a1.b - a0.b) / (a1.q.rp - a0.q.rp) : a0.b / a0.q.rp;
          b = Math.max(0.2 * a0.b, Math.min(5 * a0.b, a0.b - slope * (a0.q.rp - goal.rp)));
          x = a0.x;
        }
        const a = tried[0];
        return a ? of(a.x, a.q, side) : null;
      } catch {
        return null;
      }
    },
  };
}
