/**
 * Turns a patched-conic design (historical-design.ts) into a plan flown by the
 * real N-body physics: a vehicle launch into the parking plane that holds the
 * departure asymptote, the liquid upper stage's departure burn and the solid
 * kick stage burned to depletion, then one spacecraft burn per leg (the
 * design's DSM, or a small trajectory correction) corrected with the planning
 * corrector so the next flyby has the design's B-plane point at its
 * historical periapsis time. Advisory code; used by
 * test/historical-solve.test.ts (SOLVE_HISTORICAL=1) to write the shipped plans.
 */
import { J2000_BODIES } from '../../src/physics/solar-system';
import type { Burn } from '../../src/physics/types';
import { propagate } from '../../src/planning/propagator';
import type { CompleteMission } from '../../src/mission/objectives';
import type { MissionPlan, Stage } from '../../src/mission/plan';
import { bForPeriapsis, correctBurn, type BPlaneTarget } from '../../src/planning/corrector';
import { bPlane as bPlaneOf, flyToTarget, osculatingVInf, planDeparture } from '../../src/planning/departure';
import { solveLambert } from '../../src/planning/lambert';
import { cross, dot, norm, unit, ECLIPTIC_POLE_ICRF, type Vec3 } from '../../src/planning/kepler';
import { asymptotePlaneNormals, launchSite, planeCrossings } from '../../src/mission/launch';
import { ascentFor, bodyIdx, burnTime, eph, insertion, launchForAsymptote, launchPlan, planBurn, refRadius, replay, stateAt, type LaunchChoice } from './campaign-solver';
import iauRotation from '../../src/data/iau-rotation.json' with { type: 'json' };

export const DAY = 86400;
const G0 = 9.80665;

export function pseudoMission(id: string, lowerStages: Stage[], spacecraft: Stage): CompleteMission {
  return { id, spacecraft, rules: { vehicle: { lowerStages, altitude: [180e3, 1000e3] } } } as unknown as CompleteMission;
}

const flow = (s: Stage) => s.engines.reduce((a, e) => a + e.thrust / (e.isp * G0), 0);
const thrust = (s: Stage) => s.engines.reduce((a, e) => a + e.thrust, 0);

/**
 * Departure: launch so the parking plane holds vInf, liquid upper stage
 * (index L) burns, separates, the solid kick stage (L+1) burns to depletion,
 * separates; a few fixed-point passes on the liquid burn match the osculating
 * v-infinity two days out.
 */
export function departure(m: CompleteMission, site: string, vInf: Vec3, tDep: number, log: (s: string) => void, liftoff?: number): { plan: MissionPlan; l: LaunchChoice; tFree: number } {
  const stages = [...(m.rules.vehicle!.lowerStages as Stage[]), m.spacecraft];
  const l = liftoff ? launchNear(site, vInf, liftoff) : launchForAsymptote(site, vInf, tDep, 185e3);
  if (liftoff) tDep = l.t + 3600;
  const asc = ascentFor(m, l);
  const L = asc.upperStage;
  if (L !== stages.length - 3) throw new Error(`upper stage at insertion is ${L}`);
  const K = L + 1;
  const ins = insertion(launchPlan(m, l, [], 1), m);
  const sL = stages[L];
  const sK = stages[K];
  const eL = { thrust: thrust(sL), isp: thrust(sL) / flow(sL) / G0 };
  const dep = planDeparture(eph, J2000_BODIES, { departure: 'earth', vInf, tDep, parking: ins.y, t0: ins.t, engine: eL });
  const mK = sK.wetMass + m.spacecraft.wetMass;
  const propK = sK.wetMass - sK.dryMass;
  const veK = (thrust(sK) / flow(sK));
  const dvK = veK * Math.log(mK / (mK - propK));
  const durK = propK / flow(sK);
  const veL = eL.isp * G0;
  let dvL = dep.dvMag - dvK;
  let dir = unit(dep.burn.direction);
  const tc = dep.burn.tStart + dep.burn.duration / 2;
  const build = (): MissionPlan => {
    const durL = (asc.massAtInsertion * (1 - Math.exp(-dvL / veL))) / flow(sL);
    if (durL * flow(sL) > asc.upperPropellant) throw new Error(`departure needs ${(durL * flow(sL)).toFixed(0)} kg of the upper stage, it has ${asc.upperPropellant.toFixed(0)}`);
    const t0 = tc - (durL + 1 + durK) / 2 - l.t;
    const frame = { kind: 'orbital' as const, body: 'earth' };
    const d: [number, number, number] = [dir[0], dir[1], dir[2]];
    const burns = [
      { start: t0, duration: durL, engine: 0, stage: L, direction: d, frame },
      { start: t0 + durL + 1, duration: durK, engine: 0, stage: K, direction: d, frame },
    ];
    const separations = [{ time: t0 + durL + 0.5 }, { time: t0 + durL + 1 + durK + 60 }];
    return { ...launchPlan(m, l, burns, 3 * DAY, separations), rtol: 1e-11 };
  };
  let plan = build();
  for (let it = 0; it < 12; it++) {
    const tq = l.t + 2 * DAY;
    const y = stateAt(plan, tq);
    const o = osculatingVInf(eph, bodyIdx('earth'), tq, y);
    const got: Vec3 = [o.dir[0] * o.vinf, o.dir[1] * o.vinf, o.dir[2] * o.vinf];
    const err: Vec3 = [vInf[0] - got[0], vInf[1] - got[1], vInf[2] - got[2]];
    log(`  departure pass ${it}: v-inf error ${norm(err).toFixed(1)} m/s (|vinf| ${o.vinf.toFixed(0)} want ${norm(vInf).toFixed(0)})`);
    if (norm(err) < 2) break;
    // Speed error to the liquid burn; the direction error rotates the burn (in its orbital frame,
    // approximated by mapping the inertial error through the burn's own frame at the centre).
    // d(vinf)/d(dv) at perigee is vp / vinf: scale the speed error back to burn delta-v.
    const vp = Math.sqrt(o.vinf * o.vinf + (2 * eph.gm[bodyIdx('earth')]) / 6.6e6);
    dvL += (o.vinf > 0 ? norm(vInf) - o.vinf : 0) * (o.vinf / vp);
    const yc = stateAt({ ...plan, burns: [], separations: [] }, Math.min(tc, l.t + plan.burns[0].start));
    const e = new Float64Array(6);
    eph.bodyState(bodyIdx('earth'), Math.min(tc, l.t + plan.burns[0].start), e);
    const r: Vec3 = [yc[0] - e[0], yc[1] - e[1], yc[2] - e[2]];
    const v: Vec3 = [yc[3] - e[3], yc[4] - e[4], yc[5] - e[5]];
    const pg = unit(v), nm = unit(cross(r, v)), ro = cross(pg, nm);
    const errPerp: Vec3 = [0, 1, 2].map((i) => err[i] - dot(err, unit(got)) * unit(got)[i]) as Vec3;
    const local: Vec3 = [dot(errPerp, pg), dot(errPerp, nm), dot(errPerp, ro)];
    const total = dvL + dvK;
    const g = 0.5 * (o.vinf / vp);
    dir = unit([dir[0] + (g * local[0]) / total, dir[1] + (g * local[1]) / total, dir[2] + (g * local[2]) / total]);
    plan = build();
  }
  const last = plan.separations![plan.separations!.length - 1].time;
  return { plan, l, tFree: l.t + last + 60 };
}

/** Distance at which an osculating B-plane about `body` is meaningful (inside its sphere of influence). */
function nearEpochOffset(body: string, vinf: number): number {
  const soi: Record<string, number> = { mercury: 112e6, venus: 616e6, earth: 925e6 };
  return Math.min(0.5 * DAY, (0.3 * (soi[body] ?? 1e9)) / vinf);
}

export interface Aim {
  body: string;
  /** Periapsis time, absolute TDB s. */
  t: number;
  rp: number;
  /** Design incoming v-infinity (for the B-plane frame) and B-plane angle. */
  vInfIn: Vec3;
  beta: number;
}

/** B-plane angle putting the approach hyperbola's plane through the body's pole (a polar orbit). */
export function polarBeta(body: string, t: number, vIn: Vec3): number {
  const S = unit(vIn);
  // The body's IAU pole at J2000 (its drift over the mission is negligible for choosing a plane).
  void t;
  const iau = (iauRotation as unknown as { bodies: Record<string, { ra: number[]; dec: number[] }> }).bodies[body];
  const ra = (iau.ra[0] * Math.PI) / 180, de = (iau.dec[0] * Math.PI) / 180;
  const p: Vec3 = [Math.cos(de) * Math.cos(ra), Math.cos(de) * Math.sin(ra), Math.sin(de)];
  const pp: Vec3 = unit([p[0] - dot(p, S) * S[0], p[1] - dot(p, S) * S[1], p[2] - dot(p, S) * S[2]]);
  const T = unit(cross(S, ECLIPTIC_POLE_ICRF));
  const R = cross(S, T);
  return Math.atan2(dot(pp, R), dot(pp, T));
}

/**
 * Append one spacecraft burn at tBurn (initial inertial delta-v guess dv0) to
 * `plan` and correct it so the flyby `aim` happens at aim.t with the aim's
 * B-plane point. The plan's state at t0 (< tBurn) is the corrector's start.
 */
export function aimLeg(plan: MissionPlan, scStage: number, t0: number, tBurn: number, dv0: Vec3, aim: Aim, log: (s: string) => void, revs?: number): { plan: MissionPlan; tClosest: number; alt: number; dv: number; burnStart: number } {
  const y0 = stateAt(plan, t0);
  const sc = plan.spacecraft.engines[0];
  const ti = bodyIdx(aim.body);
  const mu = eph.gm[ti];
  const R = refRadius(aim.body);
  const vinf = norm(aim.vInfIn);
  const b = bForPeriapsis(aim.rp, vinf, mu);
  const bt = b * Math.cos(aim.beta);
  const br = b * Math.sin(aim.beta);
  const S = unit(aim.vInfIn);
  const T = unit(cross(S, ECLIPTIC_POLE_ICRF));
  const Rv = cross(S, T);
  const Bvec: Vec3 = [0, 1, 2].map((i) => bt * T[i] + br * Rv[i]) as Vec3;
  if (revs !== undefined) {
    lambertLog.length = 0;
    const g = lambertGuess(plan, t0, tBurn, aim.body, aim.t, revs, norm(dv0));
    log(`  Lambert candidates (design revs ${revs}): ${lambertLog.join(' ')}`);
    if (g) { log(`  Lambert guess ${norm(g.dv).toFixed(1)} m/s (design ${norm(dv0).toFixed(1)})`); dv0 = g.dv; }
  }
  const mag = Math.max(norm(dv0), 3);
  const dir0 = norm(dv0) > 0.5 ? unit(dv0) : unit([y0[3], y0[4], y0[5]]);
  const dur = burnTime(y0[6], mag, sc.thrust, sc.isp);
  let burn: Burn = { tStart: tBurn - dur / 2, duration: dur, thrust: sc.thrust, isp: sc.isp, direction: dir0, frame: { kind: 'inertial' } };
  const rtol = 1e-11;
  const fd = { fdDuration: Math.min(0.01, dur / 100) };
  // Coarse: position on the incoming asymptote a few days out (smooth while far), then the B-plane.
  const first = flyToTarget(eph, ti, y0, t0, aim.t + 5 * DAY, aim.t, [burn], { searchFrom: aim.t - 10 * DAY, rtol });
  log(`  first guess: closest ${((first.closest - R) / 1e3).toFixed(0)} km`);
  if (first.closest > 10 * aim.rp) {
    // Aim at the B-plane point at the periapsis time, ignoring the body's pull (smooth, and the
    // propagation stops before any trial can pass through the body).
    const t1 = Date.now();
    // Newton on the burn's delta-v vector (well conditioned for small burns, unlike direction + duration).
    const tc = burn.tStart + burn.duration / 2;
    const ve = sc.isp * G0;
    const mk = (dv: Vec3): Burn => {
      const m = norm(dv);
      const d = (y0[6] * ve / sc.thrust) * (1 - Math.exp(-m / ve));
      return { ...burn, tStart: tc - d / 2, duration: d, direction: unit(dv) };
    };
    const tb = new Float64Array(6);
    eph.bodyState(ti, aim.t, tb);
    const miss = (dv: Vec3): Vec3 => {
      const y = propagate(eph, y0, t0, aim.t, [mk(dv)], { rtol }).y;
      return [y[0] - tb[0] - Bvec[0], y[1] - tb[1] - Bvec[1], y[2] - tb[2] - Bvec[2]];
    };
    let dv: Vec3 = [0, 1, 2].map((k) => burn.direction[k] * mag) as Vec3;
    try {
      let f = miss(dv);
      for (let it = 0; it < 10 && norm(f) > 0.2 * b; it++) {
        const h = 0.01;
        const J = [0, 1, 2].map((j) => { const d2 = dv.slice() as Vec3; d2[j] += h; const fj = miss(d2); return fj.map((v, i) => (v - f[i]) / h); });
        const A = [0, 1, 2].map((r) => [J[0][r], J[1][r], J[2][r]]);
        const step = solve3(A, f.map((v) => -v));
        let k = Math.min(1, 30 / norm(step));
        for (let q = 0; q < 10; q++) {
          const dn = [0, 1, 2].map((m) => dv[m] + k * step[m]) as Vec3;
          let fn: Vec3 | null = null;
          try { fn = miss(dn); } catch { fn = null; }
          if (fn && norm(fn) < norm(f)) { dv = dn; f = fn; break; }
          k /= 2;
        }
        log(`    position ${it}: miss ${(norm(f) / 1e3).toFixed(0)} km, dv ${norm(dv).toFixed(1)} m/s`);
      }
      burn = mk(dv);
    } catch (e) { log(`  position stage failed: ${(e as Error).message}`); }
    log(`  position stage ${((Date.now() - t1) / 1000).toFixed(0)} s`);
  }
  let bNow = b;
  const tgt = (epoch: number): BPlaneTarget => ({ body: ti, bt: bNow * Math.cos(aim.beta), br: bNow * Math.sin(aim.beta), epoch, tPeri: aim.t });
  const measureVinf = (epoch: number): number => {
    const y = propagate(eph, y0, t0, epoch, [burn], { rtol }).y;
    const tb2 = new Float64Array(6);
    eph.bodyState(ti, epoch, tb2);
    return bPlaneOf([y[0] - tb2[0], y[1] - tb2[1], y[2] - tb2[2]], [y[3] - tb2[3], y[4] - tb2[4], y[5] - tb2[5]], mu).vinf;
  };
  let enc = flyToTarget(eph, ti, y0, t0, aim.t + 5 * DAY, aim.t, [burn], { searchFrom: aim.t - 10 * DAY, rtol });
  for (let k = 0; k < 8; k++) {
    const off = nearEpochOffset(aim.body, vinf);
    const vNow = measureVinf(enc.tClosest - off);
    if (Number.isFinite(vNow)) bNow = bForPeriapsis(aim.rp, vNow, mu);
    const r = correctBurn(eph, y0, t0, burn, tgt(enc.tClosest - off), { tolerance: 200, rtol, ...fd });
    burn = r.burn;
    enc = flyToTarget(eph, ti, y0, t0, aim.t + 5 * DAY, aim.t, [burn], { searchFrom: aim.t - 10 * DAY, rtol });
    const altErr = Math.abs(enc.closest - aim.rp);
    log(`  aim ${aim.body} pass ${k}: alt ${((enc.closest - R) / 1e3).toFixed(1)} km (want ${((aim.rp - R) / 1e3).toFixed(1)}), t err ${((enc.tClosest - aim.t) / 60).toFixed(1)} min, burn ${burn.duration.toFixed(1)} s`);
    if (altErr < 5e3 && Math.abs(enc.tClosest - aim.t) < 120) break;
  }
  const pb = planBurn(plan.epoch, burn, 0, scStage);
  const burns = [...plan.burns, pb].sort((a, c) => a.start - c.start);
  const ve = sc.isp * G0;
  const dv = ve * Math.log(y0[6] / (y0[6] - (sc.thrust / ve) * burn.duration));
  void propagate;
  return { plan: { ...plan, burns }, tClosest: enc.tClosest, alt: enc.closest - R, dv, burnStart: pb.start };
}

/** Full replay as the app runs it. */
export function flyAll(plan: MissionPlan) {
  return replay(plan);
}

/**
 * Refine burn `index` of `plan` on the replay itself (the plan as the app
 * flies it, one integration from launch): Newton on its direction and
 * duration so the osculating B-plane near `aim` and the periapsis time match.
 * aimLeg's corrector restarts the integration at the leg's start, which can
 * differ from the full replay by enough to matter after close passes.
 */
export function polishLeg(plan: MissionPlan, index: number, aim: Aim, log: (s: string) => void): MissionPlan {
  const ti = bodyIdx(aim.body);
  const mu = eph.gm[ti];
  const vinf = norm(aim.vInfIn);
  const b = bForPeriapsis(aim.rp, vinf, mu);
  const tE = aim.t - nearEpochOffset(aim.body, vinf);
  const b0 = plan.burns[index];
  const d0 = unit(b0.direction as Vec3);
  const e1 = unit(cross(d0, Math.abs(d0[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]));
  const e2 = cross(d0, e1);
  const make = (u: number[]): MissionPlan => {
    const d = unit([d0[0] + u[0] * e1[0] + u[1] * e2[0], d0[1] + u[0] * e1[1] + u[1] * e2[1], d0[2] + u[0] * e1[2] + u[1] * e2[2]]);
    const burns = plan.burns.slice();
    burns[index] = { ...b0, direction: [d[0], d[1], d[2]], duration: Math.max(0.1, b0.duration + u[2]) };
    return { ...plan, burns };
  };
  const tb = new Float64Array(6);
  eph.bodyState(ti, tE, tb);
  const res = (u: number[]): number[] => {
    const y = stateAt(make(u), tE);
    const r = bPlaneOf([y[0] - tb[0], y[1] - tb[1], y[2] - tb[2]], [y[3] - tb[3], y[4] - tb[4], y[5] - tb[5]], mu);
    // B magnitude for the wanted periapsis at the excess speed actually flown.
    const bb = Number.isFinite(r.vinf) ? bForPeriapsis(aim.rp, r.vinf, mu) : b;
    return [r.bt - bb * Math.cos(aim.beta), r.br - bb * Math.sin(aim.beta), r.vinf * (tE + r.dtPeri - aim.t)];
  };
  let u = [0, 0, 0];
  let f = res(u);
  const h = [1e-6, 1e-6, Math.max(1e-3, b0.duration * 1e-5)];
  for (let it = 0; it < 8; it++) {
    const miss = Math.hypot(...f);
    log(`  polish ${aim.body} ${it}: miss ${(miss / 1e3).toFixed(2)} km`);
    if (!(miss > 300)) break;
    const J = [0, 1, 2].map((j) => { const up = u.slice(); up[j] += h[j]; const fj = res(up); return fj.map((v, i) => (v - f[i]) / h[j]); });
    // Solve J^T columns: f + sum_j J[j] du_j = 0.
    const A = [0, 1, 2].map((i) => [J[0][i], J[1][i], J[2][i]]);
    const du = solve3(A, f.map((v) => -v));
    let step = 1;
    for (let k = 0; k < 6; k++) {
      const un = u.map((v, j) => v + step * du[j]);
      let fn: number[];
      try { fn = res(un); } catch { fn = [NaN]; }
      if (Math.hypot(...fn) < miss) { u = un; f = fn; break; }
      step /= 2;
    }
  }
  return make(u);
}

function solve3(A: number[][], bv: number[]): number[] {
  const det = (m: number[][]) => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
  const D = det(A);
  return [0, 1, 2].map((j) => det(A.map((row, i) => row.map((v, k) => (k === j ? bv[i] : v)))) / D);
}

/** A launch whose parking plane holds vInf, lifting off as close as possible to `target` (any prograde inclination). */
export function launchNear(site: string, vInf: Vec3, target: number): LaunchChoice {
  const s = launchSite(site);
  let best: LaunchChoice | null = null;
  for (let inc = Math.ceil(Math.abs(s.latDeg)) + 0.5; inc < 60; inc += 0.5) {
    for (const n of asymptotePlaneNormals(vInf, inc, target)) {
      if (n[2] <= 0) continue;
      for (const c of planeCrossings(s, n, target - 4 * 3600, target + 4 * 3600, 120)) {
        if (!c.azimuthAllowed) continue;
        if (!best || Math.abs(c.t - target) < Math.abs(best.t - target)) best = { site, t: c.t, az: c.azimuthDeg, alt: 185e3 };
      }
    }
  }
  if (!best) throw new Error('no launch near the target time');
  return best;
}

/**
 * From the plan's real state: the cheapest heliocentric Lambert arc (any of
 * 0..8 revolutions, preferring the design's count) from the craft's position
 * at tBurn (coasting from t0) to `body` at tArr. Returns the burn and the
 * arrival excess velocity, or null if nothing is within reach of the design.
 */
export const lambertLog: string[] = [];
export function lambertGuess(plan: MissionPlan, t0: number, tBurn: number, body: string, tArr: number, revs: number, designDv: number): { dv: Vec3; vInfIn: Vec3 } | null {
  const y0 = stateAt(plan, t0);
  const yb = propagate(eph, y0, t0, tBurn, [], { rtol: 1e-11 }).y;
  const sun = bodyIdx('sun');
  const S0 = new Float64Array(6);
  eph.bodyState(sun, tBurn, S0);
  const P = new Float64Array(6);
  const S1 = new Float64Array(6);
  eph.bodyState(bodyIdx(body), tArr, P);
  eph.bodyState(sun, tArr, S1);
  const r1: Vec3 = [yb[0] - S0[0], yb[1] - S0[1], yb[2] - S0[2]];
  const v1: Vec3 = [yb[3] - S0[3], yb[4] - S0[4], yb[5] - S0[5]];
  const r2: Vec3 = [P[0] - S1[0], P[1] - S1[1], P[2] - S1[2]];
  const vp: Vec3 = [P[3] - S1[3], P[4] - S1[4], P[5] - S1[5]];
  let best: { dv: Vec3; vInfIn: Vec3; cost: number } | null = null;
  for (const x of solveLambert(r1, r2, tArr - tBurn, eph.gm[sun], { maxRevs: 8 })) {
    const d: Vec3 = [x.v1[0] - v1[0], x.v1[1] - v1[1], x.v1[2] - v1[2]];
    const cost = norm(d) + (x.revs === revs ? 0 : 30);
    if (!best || cost < best.cost) best = { dv: d, vInfIn: [x.v2[0] - vp[0], x.v2[1] - vp[1], x.v2[2] - vp[2]], cost };
    lambertLog.push(`${x.revs}${x.branch[0]}:${norm(d).toFixed(0)}`);
  }
  if (!best || norm(best.dv) > designDv + 400) return null;
  return { dv: best.dv, vInfIn: best.vInfIn };
}
