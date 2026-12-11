/**
 * Patched-conic design of a historical gravity-assist tour with FIXED encounter
 * dates (MGA with one deep-space manoeuvre per leg): the first guess that
 * test/historical-solve.test.ts turns into a plan flown by the real N-body
 * physics. Advisory code (ordinary Math is fine).
 *
 * Model. The spacecraft leaves Earth at t0 with excess velocity vInf0. Each leg
 * k runs from encounter k to encounter k+1 (fixed dates): it coasts on a
 * Keplerian arc about the Sun to the leg's DSM time, then a Lambert arc (any
 * number of revolutions, the cheapest branch) reaches the next body at its
 * date; the DSM is the velocity jump. Each flyby is unpowered: the outgoing
 * excess velocity is the incoming one turned by the angle a periapsis radius
 * rp gives, in the B-plane direction beta (ecliptic-referenced B-plane, the
 * convention of planning/departure.ts bPlane).
 */
import { solveLambert } from '../../src/planning/lambert';
import { cross, dot, keplerPropagate, norm, unit, ECLIPTIC_POLE_ICRF, type Vec3 } from '../../src/planning/kepler';
import { bodyIdx, eph } from './campaign-solver';

const SUN = bodyIdx('sun');
export const MU_SUN = eph.gm[SUN];

/** Heliocentric state of a body at t. */
export function helio(body: string, t: number): { r: Vec3; v: Vec3 } {
  const b = new Float64Array(6);
  const s = new Float64Array(6);
  eph.bodyState(bodyIdx(body), t, b);
  eph.bodyState(SUN, t, s);
  return { r: [b[0] - s[0], b[1] - s[1], b[2] - s[2]], v: [b[3] - s[3], b[4] - s[4], b[5] - s[5]] };
}

export interface Encounter {
  body: string;
  t: number;
  /** Periapsis radius (m) a flyby uses; unused for the last encounter. */
  rp: number;
}

export interface Leg {
  /** DSM time (absolute TDB s), between the leg's two encounters. */
  tDsm: number;
}

export interface Design {
  vInf0: Vec3;
  /** B-plane angle of each intermediate flyby (encounters 1..n-2). */
  beta: number[];
}

export interface FlybyOut {
  body: string;
  t: number;
  vInfIn: Vec3;
  vInfOut: Vec3;
  rp: number;
  beta: number;
}

export interface Evaluated {
  ok: boolean;
  dsm: { t: number; dv: Vec3; mag: number; revs: number }[];
  flybys: FlybyOut[];
  /** Excess velocity at the last encounter. */
  vInfArrive: Vec3;
  /** Heliocentric velocity after the last flyby (when the last encounter is flown by). */
  dsmTotal: number;
}

/** Outgoing excess velocity of an unpowered flyby. */
export function turn(vIn: Vec3, rp: number, mu: number, beta: number): Vec3 {
  const v = norm(vIn);
  const S = unit(vIn);
  const T = unit(cross(S, ECLIPTIC_POLE_ICRF));
  const R = cross(S, T);
  const B: Vec3 = [0, 1, 2].map((i) => Math.cos(beta) * T[i] + Math.sin(beta) * R[i]) as Vec3;
  const d = 2 * Math.asin(1 / (1 + (rp * v * v) / mu));
  return [0, 1, 2].map((i) => v * (Math.cos(d) * S[i] - Math.sin(d) * B[i])) as Vec3;
}

export function gmOf(body: string): number {
  return eph.gm[bodyIdx(body)];
}

/**
 * Evaluate a design. Lambert legs take the cheapest DSM over 0..maxRevs
 * revolutions (both branches), prograde.
 */
export function evaluateDesign(enc: readonly Encounter[], legs: readonly Leg[], d: Design, maxRevs = 6, lastFlyby?: { rp: number; beta: number }): Evaluated & { vOutLast?: Vec3 } {
  const dsm: Evaluated['dsm'] = [];
  const flybys: FlybyOut[] = [];
  let p = helio(enc[0].body, enc[0].t);
  let v: Vec3 = [p.v[0] + d.vInf0[0], p.v[1] + d.vInf0[1], p.v[2] + d.vInf0[2]];
  let r = p.r;
  let t = enc[0].t;
  let total = 0;
  let vInfArrive: Vec3 = [0, 0, 0];
  for (let k = 0; k < legs.length; k++) {
    const tD = legs[k].tDsm;
    const a = keplerPropagate(r, v, tD - t, MU_SUN);
    const nxt = enc[k + 1];
    const q = helio(nxt.body, nxt.t);
    const sols = solveLambert(a.r, q.r, nxt.t - tD, MU_SUN, { maxRevs });
    let best: { dv: Vec3; mag: number; v2: Vec3; revs: number } | null = null;
    for (const s of sols) {
      const dv: Vec3 = [s.v1[0] - a.v[0], s.v1[1] - a.v[1], s.v1[2] - a.v[2]];
      const mag = norm(dv);
      if (Number.isFinite(mag) && (best === null || mag < best.mag)) best = { dv, mag, v2: s.v2, revs: s.revs };
    }
    if (!best) return { ok: false, dsm, flybys, vInfArrive, dsmTotal: Infinity };
    dsm.push({ t: tD, dv: best.dv, mag: best.mag, revs: best.revs });
    total += best.mag;
    const vIn: Vec3 = [best.v2[0] - q.v[0], best.v2[1] - q.v[1], best.v2[2] - q.v[2]];
    const isLast = k === legs.length - 1;
    if (isLast && !lastFlyby) {
      vInfArrive = vIn;
      break;
    }
    const rp = isLast ? lastFlyby!.rp : nxt.rp;
    const beta = isLast ? lastFlyby!.beta : d.beta[k];
    const vOut = turn(vIn, rp, gmOf(nxt.body), beta);
    flybys.push({ body: nxt.body, t: nxt.t, vInfIn: vIn, vInfOut: vOut, rp, beta });
    r = q.r;
    v = [q.v[0] + vOut[0], q.v[1] + vOut[1], q.v[2] + vOut[2]];
    t = nxt.t;
    vInfArrive = vIn;
  }
  const out: Evaluated & { vOutLast?: Vec3 } = { ok: true, dsm, flybys, vInfArrive, dsmTotal: total };
  if (lastFlyby) out.vOutLast = v;
  return out;
}

/** Perihelion radius of a heliocentric state. */
export function perihelion(r: Vec3, v: Vec3): number {
  const h = norm(cross(r, v));
  const e2 = 1 + (dot(v, v) - (2 * MU_SUN) / norm(r)) * (h * h) / (MU_SUN * MU_SUN);
  const p = (h * h) / MU_SUN;
  return p / (1 + Math.sqrt(Math.max(0, e2)));
}

/**
 * Re-plan the B-plane angle of flyby `j` once its real incoming excess
 * velocity is known: minimise the rest of the tour (remaining DSMs plus
 * `terminal`) over that angle and the later ones, from `betas` (one per later
 * flyby, then the last encounter's if `lastRp` is given).
 */
export function replanBeta(enc: readonly Encounter[], legs: readonly Leg[], j: number, vInfIn: Vec3, betas: number[], terminal: (r: Evaluated & { vOutLast?: Vec3 }) => number, lastRp?: number, minimise: (f: (x: number[]) => number, x0: number[], step: number[]) => { x: number[]; f: number } = () => { throw new Error('no minimiser'); }, rpFloor?: number): { beta: number; cost: number; rp: number } {
  const E = enc.slice(j);
  const L = legs.slice(j);
  const free = rpFloor !== undefined;
  const rpOf = (x: number[]) => (free ? Math.max(rpFloor!, E[0].rp * Math.exp(x[1])) : E[0].rp);
  const cost = (x: number[]): number => {
    const vOut = turn(vInfIn, rpOf(x), gmOf(E[0].body), x[0]);
    const rest = x.slice(free ? 2 : 1);
    const pen = free ? 30 * x[1] * x[1] : 0;
    const r = evaluateDesign(E, L, { vInf0: vOut, beta: rest }, 6, lastRp !== undefined ? { rp: lastRp, beta: rest[rest.length - 1] } : undefined);
    return r.ok ? r.dsmTotal + terminal(r) + pen : 1e9;
  };
  let best = { x: [0, ...betas], f: Infinity };
  for (let i = 0; i < 16; i++) {
    const x0 = free ? [(i / 16) * 2 * Math.PI, 0, ...betas] : [(i / 16) * 2 * Math.PI, ...betas];
    let r = minimise(cost, x0, x0.map(() => 0.3));
    r = minimise(cost, r.x, r.x.map(() => 0.03));
    if (r.f < best.f) best = r;
  }
  return { beta: best.x[0], cost: best.f, rp: rpOf(best.x) };
}
