/**
 * The campaign solver's strategies: each builds, for any launch site, the plan a player could fly for one
 * type of mission on its launch vehicle (vehicle launch, staged burns, separations). A mission file names its
 * strategy and the parameters (`solver`, checked by src/mission/mission-solver.ts, described in
 * docs/mission-format.md), so a new mission of a known type needs no code here. Used by
 * test/campaign-solve.test.ts. Advisory code: ordinary Math, results depend on it, so the solutions are kept
 * as literals (test/fixtures/campaign-solutions.json) and only those are checked on every run.
 *
 * Every solution: the parking altitude is chosen by `bestParkingAltitude`
 * (ascent delta-v plus an analytic estimate of the flight's cost; the band's
 * floor for every mission except where the solver says otherwise), the upper
 * stage flies the departure (if it runs dry the spacecraft finishes the same
 * burn after a separation, `appendLeg`), the upper stage is dropped 600 s
 * after the departure, and the spacecraft flies everything after that.
 *
 * Strategies design burns for a flight without execution errors (`solveMission` flies them exactly) and then
 * get the trims that make the plan succeed with its burns' errors (dispersion-repair.ts). Those are this physics
 * model's errors, their seeds a hash of each burn's values (hash-seeds.ts), so that solving again gives the same plan.
 * (`geostationary-passes` designs each burn on the flight as it went so far instead, under the same errors.)
 * The plan is scored as a finished flight of the current model with the hashes as its seeds.
 */
import { asymptotePlaneNormals, azimuthForInclination, launchSite, orbitNormalOf, planeCrossings } from '../../src/mission/launch';
import type { CompleteMission } from '../../src/mission/objectives';
import type { SolverSpec, StrategyName, StrategyParameters } from '../../src/mission/mission-solver';
import type { MissionPlan, PlanBurn } from '../../src/mission/plan';
import { J2000_BODIES } from '../../src/physics/solar-system';
import { optimizeChain } from '../../src/planning/flyby';
import { keplerPropagate } from '../../src/planning/kepler';
import type { PorkchopPoint, PorkchopSpec } from '../../src/planning/porkchop';
import {
  DAY, MU_EARTH, appendLeg, bAngleFor, bestParkingAltitude, bodyIdx, burnTime, chainPoint, closest, cross, departureDv, dot, eph, fly, insertion,
  launchForAsymptote, launchPlan, matchVelocity, nelderMead, norm, poleAt, porkchopBest, refRadius, relState, REPLAY_SAMPLE_STRIDE, coreReplay, replay, replayMission, scIndex, separateAfter, solveDeparture, solveTcm,
  stageDvLeft, toOrbital, unitv, type LaunchChoice,
} from './campaign-solver';
import { flownToEnd } from './hash-seeds';
import { highApogeeTransfer } from './high-apogee';
import { chainNearDates, referenceChainCost } from './chain-flight';
import { asFlown, exactly, repairUntilOk } from './dispersion-repair';
import { coreEngine } from './real-world';
import { missionById } from '../../src/app/missions';

const PRO: [number, number, number] = [1, 0, 0];
const RE = refRadius('earth');
const C3_LUNAR = -1.9e6;

/** Lowest inclination the site's corridor reaches, with the azimuth (prograde first). */
export function lowestInclination(site: string): { inc: number; az: number } {
  const s = launchSite(site);
  for (let inc = 0; inc <= 180; inc += 0.05) {
    const a = azimuthForInclination(s, inc);
    if (!a) continue;
    if (a.northerlyAllowed) return { inc, az: a.northerly };
    if (a.southerlyAllowed) return { inc, az: a.southerly };
  }
  throw new Error('no inclination');
}

/** Equator crossing (ascending if asc) of an Earth orbit after `after`; NaN for an equatorial orbit. */
export function nodeTime(plan: MissionPlan, after: number, asc: boolean): number {
  // The old helper ran this test on 8 dense-output points per step (replay onStep); the core's
  // replay gives the same points as samples (core/src/mission/engine.rs replay_with_samples).
  const { samples } = coreReplay(plan, undefined, 8);
  const es = new Float64Array(6);
  let prev = NaN;
  let tp0 = NaN;
  for (let o = 0; o + REPLAY_SAMPLE_STRIDE <= samples.length; o += REPLAY_SAMPLE_STRIDE) {
    const ti = samples[o];
    eph.bodyState(bodyIdx('earth'), ti, es);
    const pole = poleAt('earth', ti);
    const z = (samples[o + 1] - es[0]) * pole[0] + (samples[o + 2] - es[1]) * pole[1] + (samples[o + 3] - es[2]) * pole[2];
    if (ti > after && (asc ? prev < 0 && z >= 0 : prev * z <= 0)) return tp0 + (ti - tp0) * (prev / (prev - z));
    prev = z;
    tp0 = ti;
  }
  return NaN;
}

function moonDir(t: number): number[] {
  const mo = new Float64Array(6);
  const e = new Float64Array(6);
  eph.bodyState(bodyIdx('moon'), t, mo);
  eph.bodyState(bodyIdx('earth'), t, e);
  return [mo[0] - e[0], mo[1] - e[1], mo[2] - e[2]];
}

/** With the parking altitude chosen for the mission (ascent + flightDv minimum). */
function withAltitude(m: CompleteMission, l: LaunchChoice, flightDv: (h: number) => number): LaunchChoice {
  return { ...l, alt: bestParkingAltitude(m, l, flightDv).alt };
}

/**
 * Lunar launch from any site: into the Moon's orbital plane when the corridor
 * allows it, else into the lowest reachable prograde plane containing the
 * Moon's position about four days after liftoff.
 */
function lunarLaunch(m: CompleteMission, site: string, t0: number): LaunchChoice {
  const s = launchSite(site);
  const n = orbitNormalOf(eph, J2000_BODIES, 'moon', t0 + 4 * DAY);
  const c = planeCrossings(s, n, t0, t0 + DAY).find((x) => x.azimuthAllowed);
  const fin = (l: LaunchChoice) => withAltitude(m, l, (h) => departureDv(h, C3_LUNAR));
  if (c) return fin({ site, t: c.t, az: c.azimuthDeg, alt: 200e3 });
  let tl = t0 + 0.5 * DAY;
  let best: LaunchChoice | null = null;
  for (let iter = 0; iter < 4; iter++) {
    best = null;
    const d = moonDir(tl + 3.8 * DAY);
    for (let inc = Math.ceil(Math.abs(s.latDeg)) + 0.5; inc < 90 && !best; inc += 0.5) {
      for (const nn of asymptotePlaneNormals(d, inc, tl)) {
        if (nn[2] <= 0) continue;
        const cs = planeCrossings(s, nn, t0, t0 + 1.5 * DAY).filter((x) => x.azimuthAllowed);
        const pick = cs.sort((a, b) => Math.abs(a.t - tl) - Math.abs(b.t - tl))[0];
        if (pick && (!best || Math.abs(pick.t - tl) < Math.abs(best.t - tl))) best = { site, t: pick.t, az: pick.azimuthDeg, alt: 200e3 };
      }
    }
    if (!best) throw new Error('no lunar launch plane');
    if (Math.abs(best.t - tl) < 60) break;
    tl = best.t;
  }
  return fin(best!);
}

/** The injection leg: start (s after liftoff), delta-v, normal component; flown by the active stage, split if it runs dry. */
const injectionPlan = (m: CompleteMission, l: LaunchChoice, x: number[], duration: number): MissionPlan =>
  appendLeg(m, launchPlan(m, l, [], duration), l.t + x[0], x[1], [1, x[2], 0], 'earth', { center: false });

/** Scan the injection start over one parking orbit for the closest lunar approach, then tune [start, delta-v, normal]. */
function tuneInjection(m: CompleteMission, l: LaunchChoice, dv0: number, cost: (x: number[]) => number): number[] {
  let bestStart = 0;
  let bestD = Infinity;
  for (let st = 1200; st < 1200 + 5400; st += 120) {
    const p = closest(replay(injectionPlan(m, l, [st, dv0, 0], 5 * DAY)), 'moon');
    if (p && p.distance < bestD) { bestD = p.distance; bestStart = st; }
  }
  let x = [bestStart, dv0, 0];
  for (let k = 0; k < 3; k++) x = nelderMead(cost, x, [40, 20, 0.01], 120, 1e-9).x;
  return x;
}

/** The injection whose pass of the Moon is nearest `altitude`, and that pass. */
function injectionToPass(m: CompleteMission, l: LaunchChoice, dv0: number, altitude: number) {
  const pass = (x: number[]) => closest(replay(injectionPlan(m, l, x, 5 * DAY)), 'moon');
  const x = tuneInjection(m, l, dv0, (x) => { const p = pass(x); return p ? Math.abs(p.altitude - altitude) : 1e12; });
  return { x, pass: () => pass(x)! };
}

/** Searches that do not depend on the launch site, kept between a mission's sites. */
const searches = new Map<string, unknown>();
function once<T>(key: unknown, search: () => T): T {
  const k = JSON.stringify(key);
  if (!searches.has(k)) searches.set(k, search());
  return searches.get(k) as T;
}

/** The cheapest transfer from Earth on a porkchop grid: by departure C3 for a flyby, by total delta-v for a capture. */
function transfer(body: string, p: StrategyParameters<'planetary-flyby'>['porkchop'], arrivalOrbit: PorkchopSpec['arrivalOrbit'] = { kind: 'flyby' }): PorkchopPoint {
  return once(['porkchop', body, p, arrivalOrbit], () => porkchopBest({
    departure: 'earth', arrival: body,
    departureTimes: { start: p.departures[0], end: p.departures[1], count: p.departureSteps },
    flightTimes: { start: p.flightTimes[0], end: p.flightTimes[1], count: p.flightTimeSteps },
    arrivalOrbit,
  }, arrivalOrbit?.kind === 'capture' ? 'dvTotal' : 'c3'));
}

/** Launch into the departure asymptote's plane at the parking altitude the departure favors. */
function asymptoteLaunch(m: CompleteMission, site: string, p: PorkchopPoint): LaunchChoice {
  const c3 = p.vInfDepVec[0] ** 2 + p.vInfDepVec[1] ** 2 + p.vInfDepVec[2] ** 2;
  const l0 = launchForAsymptote(site, p.vInfDepVec as number[], p.tDep, 200e3);
  const alt = bestParkingAltitude(m, l0, (h) => departureDv(h, c3)).alt;
  return launchForAsymptote(site, p.vInfDepVec as number[], p.tDep, alt);
}

/** An interplanetary departure plan: the solved departure burn(s) and separation. */
function departurePlan(m: CompleteMission, l: LaunchChoice, s: ReturnType<typeof solveDeparture>, duration: number): MissionPlan {
  return { ...launchPlan(m, l, s.burns, duration, s.separations), rtol: 1e-11 };
}

/** Burn (orbital frame) at a node that raises apogee from a circular orbit of radius r1 to ra and turns the plane by `turn` degrees. */
function turningTransfer(r1: number, ra: number, turn: number, ascending: boolean): number[] {
  const v1 = Math.sqrt(MU_EARTH / r1), vp = Math.sqrt(MU_EARTH * (2 / r1 - 2 / (r1 + ra))), x = (turn * Math.PI) / 180;
  return [vp * Math.cos(x) - v1, (ascending ? -1 : 1) * vp * Math.sin(x), 0];
}

/** Osculating orbit about the Earth of a state relative to it: apsis radii, inclination (degrees), and the next apogee: the time to it and the state there. */
function orbitOf(rel: number[], pole: number[]) {
  const r = rel.slice(0, 3), v = rel.slice(3, 6), h = cross(r, v), rn = norm(r), hn = norm(h);
  const a = 1 / (2 / rn - dot(v, v) / MU_EARTH), p = (hn * hn) / MU_EARTH, e = Math.sqrt(Math.max(0, 1 - p / a));
  const nu = Math.atan2((dot(r, v) * hn) / MU_EARTH / rn, p / rn - 1);
  const E = 2 * Math.atan(Math.sqrt((1 - e) / (1 + e)) * Math.tan(nu / 2));
  const M = (E - e * Math.sin(E) + 2 * Math.PI) % (2 * Math.PI);
  const ra = a * (1 + e), out = unitv(cross(v, h).map((x, i) => r[i] / rn - x / MU_EARTH)).map((x) => x * ra);
  return { a, rp: a * (1 - e), ra, atApogee: [...out, ...cross(h, out).map((x) => x / ra ** 2)], inc: (Math.acos(dot(h, pole) / hn) * 180) / Math.PI, toApogee: ((3 * Math.PI - M) % (2 * Math.PI)) * Math.sqrt(a ** 3 / MU_EARTH) };
}

/** A burn in the orbital frame about a point-mass Earth: the state relative to it afterwards (RK4, steps of about two minutes). */
function twoBodyBurn(rel: number[], mass: number, thrust: number, ve: number, duration: number, dir: readonly number[]): number[] {
  const steps = Math.ceil(duration / 120), h = duration / steps;
  const f = (y: number[], t: number): number[] => {
    const r = y.slice(0, 3), v = y.slice(3), g = -MU_EARTH / norm(r) ** 3, a = thrust / (mass - (thrust / ve) * t);
    const pro = unitv(v), nrm = unitv(cross(r, v)), out = cross(pro, nrm);
    return [...v, ...r.map((x, i) => g * x + a * (dir[0] * pro[i] + dir[1] * nrm[i] + dir[2] * out[i]))];
  };
  const add = (y: number[], k: number[], q: number) => y.map((x, i) => x + q * k[i]);
  let y = rel;
  for (let i = 0; i < steps; i++) {
    const t = i * h, a = f(y, t), b = f(add(y, a, h / 2), t + h / 2), c = f(add(y, b, h / 2), t + h / 2), d = f(add(y, c, h), t + h);
    y = y.map((x, j) => x + (h / 6) * (a[j] + 2 * b[j] + 2 * c[j] + d[j]));
  }
  return y;
}

/** Launch into the lowest inclination and raise apogee to `RG` at the equator crossing with the upper stage, then drop it. `a`: the first apogee, over the equator. */
function geoTransfer(m: CompleteMission, RG: number, site: string) {
  const low = lowestInclination(site);
  // Flight cost from a circular orbit at h: Hohmann to GEO, the launch inclination removed at apogee.
  const flight = (h: number) => {
    const r1 = RE + h;
    const at = (r1 + RG) / 2;
    const vp = Math.sqrt(MU_EARTH * (2 / r1 - 1 / at));
    const va = Math.sqrt(MU_EARTH * (2 / RG - 1 / at));
    const vg = Math.sqrt(MU_EARTH / RG);
    const di = (low.inc * Math.PI) / 180;
    return vp - Math.sqrt(MU_EARTH / r1) + Math.sqrt(va * va + vg * vg - 2 * va * vg * Math.cos(di));
  };
  const l = withAltitude(m, { site, t: m.epoch, az: low.az, alt: 200e3 }, flight);
  const base = launchPlan(m, l, [], 3 * 3600);
  let tNode = low.inc < 0.5 ? NaN : nodeTime(base, insertion(base).t + 600, false);
  if (Number.isNaN(tNode)) tNode = insertion(base).t + 1500;
  const raise = (dv: number) => appendLeg(m, { ...base, duration: DAY }, tNode, dv, PRO);
  const apo = (dv: number) => replay(raise(dv)).events.find((e) => e.body === 'earth' && e.kind === 'apoapsis' && e.t > tNode + 600);
  let lo = 2000;
  let hi = 2800;
  for (let k = 0; k < 40; k++) {
    const mid = (lo + hi) / 2;
    const a = apo(mid);
    if (!a || a.distance > RG) hi = mid;
    else lo = mid;
  }
  const a = apo(lo)!;
  const pole = poleAt('earth', a.t);
  const raised = separateAfter(m, { ...raise(lo), duration: m.maxDuration });
  return { plan: raised, a, pole, base, tNode, inc: low.inc };
}

/** Circular and equatorial at the apogee `a` of `raised`: the last burn, and `stay` after it. */
function geoInsertion(m: CompleteMission, raised: MissionPlan, a: { t: number }, pole: number[], RG: number, stay: number): MissionPlan {
  const plan = matchVelocity(m, raised, 'earth', a.t, circularEquatorial(pole));
  // The combined circularisation and plane change is a long finite burn: tune it on the replay.
  const ib = plan.burns.length - 1;
  const b0 = plan.burns[ib];
  const mk = (x: number[]): MissionPlan => ({ ...plan, duration: a.t - plan.epoch + 1.2 * DAY, burns: plan.burns.map((b, i) => (i !== ib ? b : { ...b0, start: b0.start + x[0], duration: b0.duration * x[1], direction: [b0.direction[0] * (1 + x[2]), b0.direction[1] + x[3] * norm(b0.direction), b0.direction[2] + x[4] * norm(b0.direction)] })) });
  const cost = (x: number[]): number => {
    const r = replay(mk(x));
    const ex = r.events.filter((e) => e.body === 'earth' && (e.kind === 'periapsis' || e.kind === 'apoapsis') && e.t > a.t + 2 * 3600).slice(0, 3);
    if (ex.length < 2) return 1e12;
    let c = 0;
    for (const e of ex) {
      const h = cross(e.rel.slice(0, 3), e.rel.slice(3, 6));
      const inc = Math.acos(dot(h, pole) / norm(h)) / (Math.PI / 180);
      c += Math.abs(e.distance - RG) + 1e5 * Math.max(0, inc - 0.3);
    }
    return c;
  };
  let x = [0, 1, 0, 0, 0];
  if (cost(x) > 30e3) for (let k = 0; k < 4; k++) x = nelderMead(cost, x, [10, 0.01, 0.01, 0.01, 0.01], 300, 1e-10).x;
  return { ...mk(x), duration: a.t - plan.epoch + stay };
}

/** Velocity of the circular equatorial orbit through a state. */
const circularEquatorial = (pole: number[]) => (rel: number[]): number[] => {
  const e = unitv(cross(pole, rel.slice(0, 3)));
  const vc = Math.sqrt(MU_EARTH / norm(rel.slice(0, 3)));
  return e.map((x) => x * vc);
};

/** A plan flown up to the end of its last burn: burns so far with the errors they have in the reference (`flownToEnd`'s), later ones as commanded. */
function flown(plan: MissionPlan): MissionPlan {
  const last = plan.burns[plan.burns.length - 1];
  return { ...flownToEnd(plan), now: last.start + last.duration };
}

/** A strategy's plan that already makes up for its burns' errors: it gets no trims. */
interface Corrected { corrected: MissionPlan }

type Strategies = { [K in StrategyName]: (m: CompleteMission, p: StrategyParameters<K>, site: string) => MissionPlan | Corrected | Promise<MissionPlan> };

const STRATEGIES: Strategies = {
  // Launch along the mission's azimuth (the corridor's edge) and turn the plane at the ascending node, in the same burn as the climb from a lower orbit.
  // Launching low and turning in the circularization beats launching straight to the target altitude (campaign.ts).
  'plane-change': (m, p, site) => {
    const l = { site, t: m.epoch, az: launchAzimuth(m), alt: p.parkingAltitude };
    const mu = MU_EARTH;
    const inc = (p.inclinationDeg * Math.PI) / 180;
    const R = RE + p.altitude;
    const base = launchPlan(m, l, [], 3 * 3600);
    const target = (pole: number[]) => (rel: number[]) => {
      const r = rel.slice(0, 3);
      const e = unitv(cross(pole, r));
      const n = cross(unitv(r), e);
      // Circular at the target altitude from wherever the burn is (j2-mean radius differs by a few km).
      const vc = Math.sqrt(mu / norm(r));
      return e.map((x, k) => vc * (Math.cos(inc) * x + Math.sin(inc) * n[k]));
    };
    if (p.parkingAltitude >= p.altitude - 50e3) {
      const tNode = nodeTime(base, insertion(base).t, true);
      return separateAfter(m, matchVelocity(m, { ...base, duration: 0.4 * DAY }, 'earth', tNode, target(poleAt('earth', tNode))));
    }
    // From a lower orbit: a prograde burn at the descending node puts apogee (the target altitude) at the ascending node, where the plane turn and circularization are one burn.
    const tDn = nodeTime(base, insertion(base).t, false);
    const apo = (dv: number) => replay(appendLeg(m, { ...base, duration: 0.3 * DAY }, tDn, dv, PRO)).events.find((e) => e.body === 'earth' && e.kind === 'apoapsis' && e.t > tDn + 600);
    let lo = 0;
    let hi = 300;
    for (let k = 0; k < 40; k++) {
      const mid = (lo + hi) / 2;
      const a = apo(mid);
      if (!a || a.distance > R) hi = mid;
      else lo = mid;
    }
    const raised = appendLeg(m, { ...base, duration: 0.4 * DAY }, tDn, lo, PRO);
    const a = apo(lo)!;
    return separateAfter(m, matchVelocity(m, raised, 'earth', a.t, target(poleAt('earth', a.t))));
  },

  // Transfer at the equator crossing; at apogee one burn circularizes and removes the inclination. From the sites of
  // `highApogee`, by way of a higher apogee instead (high-apogee.ts).
  geostationary: (m, p, site) => {
    const { plan, a, pole, base, tNode } = geoTransfer(m, p.radius, site);
    if (p.highApogee?.sites.includes(site)) {
      const goal = m.objectives.find((o) => o.kind === 'orbit')!;
      const high = highApogeeTransfer(m, base, tNode, p.highApogee.radius, p.radius, 0.85 * goal.inclination![1]);
      return { ...high, duration: high.duration + p.stay };
    }
    return geoInsertion(m, plan, a, pole, p.radius, p.stay);
  },

  // The same for a small engine, for the least delta-v: the insertion is split into burns at successive apogees, about
  // `longestBurn` long at most. Searched together: how high the upper stage goes and how far it turns the plane; and, for the
  // last burn and for those before it, how much lies before apogee, the length, and how far it points from the velocity
  // change still to make. It ends well inside the goal's bands. The search flies a two-body Earth, which is quick, and is made again before each burn on the
  // flight as it went so far, errors included, as a player does with half a day or more between burns; the last burn is
  // then tuned on the replay. So no trims are added afterwards.
  'geostationary-passes': (m, p, site) => {
    const t = geoTransfer(m, p.radius, site);
    const goal = m.objectives.find((o) => o.kind === 'orbit')!;
    const target = circularEquatorial(t.pole);
    const e = m.spacecraft.engines[0], ve = e.isp * 9.80665, flow = e.thrust / ve;
    const spent = (m0: number, time: number) => ve * Math.log(m0 / (m0 - flow * time));
    const atNode = relState({ ...t.base, duration: DAY }, 'earth', t.tNode);
    const r1 = norm(atNode.slice(0, 3)), ascending = dot(atNode.slice(3), t.pole) > 0;
    const transfer = (ra: number, turn: number) => turningTransfer(r1, ra * p.radius, turn, ascending);
    const room = stageDvLeft(m, t.base, t.tNode);
    const endOf = (q: MissionPlan) => Math.max(...q.burns.map((b) => b.start + b.duration), ...(q.separations ?? []).map((x) => x.time)) + 5;
    const massNow = (q: MissionPlan) => m.spacecraft.wetMass - flow * q.burns.reduce((sum, b) => sum + (b.stage === scIndex(m) ? b.duration : 0), 0);

    interface Leg { start: number; duration: number; direction: [number, number, number] }
    /** A burn near the next apogee of the orbit through `rel`. `x`: part of it before apogee, length s, yaw and pitch (degrees) from the velocity change still to make. `start` counts from `rel`. */
    const legAt = (rel: number[], mass: number, [part, time, yaw, pitch]: number[]): Leg | null => {
      const o = orbitOf(rel, t.pole), start = o.toApogee - part * time;
      if (!(time > 60) || !(start > 0) || mass - flow * time < m.spacecraft.dryMass) return null;
      const d = unitv(toOrbital(o.atApogee, target(o.atApogee).map((v, i) => v - o.atApogee[3 + i])));
      const az = Math.atan2(d[1], d[0]) + (yaw * Math.PI) / 180, el = Math.asin(d[2]) + (pitch * Math.PI) / 180;
      return { start, duration: time, direction: [Math.cos(el) * Math.cos(az), Math.cos(el) * Math.sin(az), Math.sin(el)] };
    };
    const flyLeg = (rel: number[], mass: number, l: Leg): number[] => {
      const at = keplerPropagate(rel.slice(0, 3) as [number, number, number], rel.slice(3, 6) as [number, number, number], l.start, MU_EARTH);
      return twoBodyBurn([...at.r, ...at.v], mass, e.thrust, ve, l.duration, l.direction);
    };
    // How far outside the bands' inner part, as m/s: several times what missing them by that much could save. The rest of the bands is for the days after it.
    const outside = (rel: number[]) => {
      const o = orbitOf(rel, t.pole);
      if (!(o.a > 0)) return 1e8;
      const over = (v: number, [lo, hi]: readonly [number, number]) => Math.max(0, Math.abs(v - (lo + hi) / 2) - 0.3 * (hi - lo));
      return (over(o.rp, goal.periapsis) + over(o.ra, goal.apoapsis)) / 5000 + 300 * Math.max(0, o.inc - 0.85 * goal.inclination![1]);
    };
    const lengthLeft = (rel: number[], mass: number) => { const o = orbitOf(rel, t.pole).atApogee; return burnTime(mass, norm(target(o).map((v, i) => v - o[3 + i])), e.thrust, e.isp); };
    /** A small burn at the next perigee, `time` s forward (or backward, if negative): what mends apogee most cheaply. */
    const mendAt = (rel: number[], time: number): Leg | null => {
      const o = orbitOf(rel, t.pole), period = 2 * Math.PI * Math.sqrt(o.a ** 3 / MU_EARTH);
      const start = ((o.toApogee + period / 2) % period) - Math.abs(time) / 2;
      return start > 0 && Math.abs(time) < 600 ? { start, duration: Math.abs(time), direction: [Math.sign(time), 0, 0] } : null;
    };
    /** `n` burns at apogee from `rel`, the last like x[4..7], those before it like x[0..3], and one of x[8] s at the perigee after the first `mend` of them (none if NaN): the first burn and what they cost. */
    const insert = (rel: number[], mass: number, n: number, mend: number, x: number[]): { first: Leg; cost: number } | null => {
      let first: Leg | null = null;
      const m0 = mass;
      const go = (l: Leg | null): boolean => {
        if (!l) return false;
        rel = flyLeg(rel, mass, l);
        mass -= flow * l.duration;
        first ??= l;
        return true;
      };
      for (let k = 0; k < n; k++) {
        if (k === mend && Math.abs(x[8]) > 1 && !go(mendAt(rel, x[8]))) return null;
        if (!go(legAt(rel, mass, k < n - 1 ? x.slice(0, 4) : x.slice(4, 8)))) return null;
      }
      return { first: first!, cost: ve * Math.log(m0 / mass) + outside(rel) };
    };
    // Simplex searches, each from the last one's best with other steps, from several starts: one alone can stall along the edge of a band.
    const search = (cost: (x: number[]) => number, starts: number[][], step: number[]) => {
      const safe = (x: number[]) => { const c = cost(x); return Number.isFinite(c) ? c : 1e9; };
      return starts.map((x0) => {
        let best = { x: x0, f: safe(x0) };
        for (let k = 0, stalled = 0; k < 120 && stalled < 7; k++) {
          const z = nelderMead(safe, best.x, step.map((s, i) => s * [1, -0.4, 0.15, -1.5, 0.5, -0.1, 0.03][k % 7] * (k % 3 === 1 && i % 2 ? -1 : 1)), 80 * x0.length, 1e-9);
          stalled = best.f - z.f < 0.01 ? stalled + 1 : 0;
          if (z.f < best.f) best = z;
        }
        return best;
      }).sort((a, b) => a.f - b.f)[0];
    };
    const PARTS = [0.4, 0.5, 0.6], step = [0.05, 100, 4, 4, 0.05, 100, 4, 4];

    // The whole flight, then what is left of it before each burn.
    const after = (dv: number[]) => { const u = unitv(atNode.slice(3)), h = unitv(cross(atNode.slice(0, 3), atNode.slice(3))); return [...atNode.slice(0, 3), ...atNode.slice(3).map((v, i) => v + dv[0] * u[i] + dv[1] * h[i])]; };
    const m0 = m.spacecraft.wetMass;
    const whole = lengthLeft(after(transfer(1, 0.05 * t.inc)), m0);
    const n = Math.ceil(whole / p.longestBurn);
    const best = search((y) => {
      const [ra, turn, ...z] = y;
      const dv = ra > 0.8 && ra < 1.5 ? transfer(ra, turn) : null;
      const q = dv && norm(dv) < room ? insert(after(dv), m0, n, NaN, z) : null;
      return q ? norm(dv!) + q.cost : 1e9;
    }, PARTS.map((part) => [0.99, 0.05 * t.inc, part, whole / n, 0, 0, part, whole / n, 0, 0]), [0.01, 0.5, ...step]);
    const [ra, turn, ...x0] = best.x;
    const dv = transfer(ra, turn);
    // The upper stage's burn is not an impulse: a little longer, until apogee is where the search wants it.
    const fired = (k: number) => separateAfter(m, { ...appendLeg(m, { ...t.base, duration: DAY }, t.tNode, k * norm(dv), dv), duration: m.maxDuration });
    const apogeeOf = (q: MissionPlan) => orbitOf(relState({ ...q, duration: endOf(q) + 10 }, 'earth', q.epoch + endOf(q)), t.pole).ra;
    let lo = 0.98, hi = 1.02;
    for (let k = 0; k < 25; k++) { const mid = (lo + hi) / 2; if (apogeeOf(fired(mid)) > ra * p.radius) hi = mid; else lo = mid; }
    const go = fired(lo);
    return { corrected: asFlown(() => {
      let plan = flown(go);
      let x = [...x0, 0];
      for (let left = n, mended = false; left > 0; left--) {
        let now = 0, rel: number[] = [], mass = 0;
        const look = () => { now = endOf(plan); rel = relState({ ...plan, duration: now + 10 }, 'earth', plan.epoch + now); mass = massNow(plan); };
        const fire = (l: Leg): MissionPlan => ({ ...plan, burns: [...plan.burns, { ...l, start: now + l.start, stage: scIndex(m), engine: 0, frame: { kind: 'orbital', body: 'earth' } }] });
        const planRest = (mend: number) => {
          const each = lengthLeft(rel, mass) / left;
          const starts = [x, ...PARTS.map((part) => [part, each, 0, 0, part, each, 0, 0, 0])];
          x = search((y) => insert(rel, mass, left, mend, y)?.cost ?? 1e9, starts, [...step, 20]).x;
        };
        look();
        // Apogee, which the upper stage's burn missed by a little, is mended at the perigee after the first burn.
        planRest(mended ? NaN : left === n ? 1 : 0);
        if (left < n && !mended) {
          mended = true;
          const l = Math.abs(x[8]) > 1 ? mendAt(rel, x[8]) : null;
          if (l) { plan = flown(fire(l)); look(); planRest(NaN); }
        }
        const flew = (y: number[]) => {
          const l = legAt(rel, mass, y);
          if (!l) return 1e9;
          const q = fire(l), end = endOf(q);
          return spent(mass, l.duration) + outside(relState({ ...q, duration: end + 10 }, 'earth', q.epoch + end));
        };
        const leg = left > 1 ? insert(rel, mass, left, NaN, x)?.first : legAt(rel, mass, search(flew, [x.slice(4, 8)], [0.01, 5, 0.5, 0.5]).x);
        if (!leg) throw new Error(`no insertion found with ${left} burn(s) left`);
        plan = flown(fire(leg));
      }
      return { ...plan, duration: endOf(plan) + p.stay };
    }) };
  },

  // Escape from Earth with a weak stage: the upper stage's kick, fixed kicks at perigee, and a last one that escapes.
  'perigee-kicks': (m, p, site) => {
    const goalIndex = m.objectives.findIndex((o) => o.kind === 'escape' && o.body === 'earth');
    const goal = m.objectives[goalIndex];
    if (goal?.kind !== 'escape') throw new Error(`${m.id}: perigee-kicks needs an objective to escape Earth`);
    const l = withAltitude(m, { site, t: m.epoch, az: lowestInclination(site).az, alt: 200e3 }, (h) => departureDv(h, goal.minSpeed ** 2));
    // The upper stage's whole reserve as the first perigee kick, then drop it.
    const base = launchPlan(m, l, [], DAY);
    let plan = appendLeg(m, base, l.t + 1000, stageDvLeft(m, base, l.t + 1000), PRO, 'earth', { center: false });
    plan = separateAfter(m, plan, 60);
    // Then the spacecraft: fixed kicks at the next perigees and a final one sized to escape.
    const kick = p.kickDuration;
    const pro = (start: number, duration: number) => ({ start, duration, stage: plan.lowerStages!.length, engine: 0, direction: PRO, frame: { kind: 'orbital' as const, body: 'earth' } });
    let burns = plan.burns.slice();
    for (let k = 0; k < p.kicks; k++) {
      const last = burns[burns.length - 1];
      const r = replay({ ...plan, burns, duration: last.start + last.duration + 2 * DAY });
      const pe = r.events.find((e) => e.body === 'earth' && e.kind === 'periapsis' && e.t > l.t + last.start + last.duration + 600)!;
      burns = [...burns, pro(pe.t - l.t - kick / 2, kick)];
    }
    const last = burns[burns.length - 1];
    const r = replay({ ...plan, burns, duration: last.start + last.duration + 2 * DAY });
    const pf = r.events.find((e) => e.body === 'earth' && e.kind === 'periapsis' && e.t > l.t + last.start + last.duration + 600)!;
    const fin = (d: number): MissionPlan => {
      const b = [...burns, pro(pf.t - l.t - d / 2, d)];
      return { ...plan, burns: b, duration: b[b.length - 1].start + d + DAY };
    };
    let lo = 50;
    let hi = 1500;
    for (let k = 0; k < 30; k++) {
      const mid = (lo + hi) / 2;
      if (fly(m, fin(mid)).ev.objectives[goalIndex].ok) hi = mid;
      else lo = mid;
    }
    return fin(hi);
  },

  'lunar-flyby': (m, p, site) => {
    const l = lunarLaunch(m, site, m.epoch);
    const { x, pass } = injectionToPass(m, l, p.injectionDeltaV, p.passAltitude);
    return separateAfter(m, injectionPlan(m, l, x, Math.ceil(pass().t - l.t + DAY)));
  },

  'lunar-free-return': (m, p, site) => {
    const l = lunarLaunch(m, site, m.epoch);
    const [lo, hi] = p.passBand;
    const f = (x: number[]) => {
      const r = replayMission(injectionPlan(m, l, x, m.maxDuration - DAY), m);
      const pm = closest(r, 'moon');
      if (!pm) return 1e12;
      const moonPen = pm.altitude < lo ? lo - pm.altitude : pm.altitude > hi ? pm.altitude - hi : 0;
      const last = r.events[r.events.length - 1];
      if (r.outcome === 'atmosphere' && last && last.body === 'earth' && last.t > pm.t) return 10 * moonPen + 100 * Math.max(0, last.speed - p.maxReentrySpeed);
      const pe = closest(r, 'earth', pm.t);
      return (pe ? Math.abs(pe.altitude - p.returnAltitude) : 1e9) + 10 * moonPen;
    };
    // The return corridor is narrow: start from the flyby solution, grid over start and delta-v, then tune.
    const { x: x0 } = injectionToPass(m, l, p.injectionDeltaV, p.passAltitude);
    let best = { x: x0, f: f(x0) };
    for (let ds = -300; ds <= 300; ds += 20) for (let dd = -40; dd <= 40; dd += 5) for (const dn of [-0.03, -0.02, -0.01, 0, 0.01, 0.02, 0.03]) {
      const x = [x0[0] + ds, x0[1] + dd, x0[2] + dn];
      const v = f(x);
      if (v < best.f) best = { x, f: v };
    }
    let x = best.x;
    for (let k = 0; k < 4; k++) x = nelderMead(f, x, [5, 3, 0.002], 200, 1e-12).x;
    if (f(x) > 0) {
      best = { x, f: f(x) };
      for (let ds = -300; ds <= 300; ds += 10) for (let dd = -40; dd <= 40; dd += 2.5) for (let dn = -0.03; dn <= 0.0301; dn += 0.005) {
        const y = [x0[0] + ds, x0[1] + dd, x0[2] + dn];
        const v = f(y);
        if (v < best.f) best = { x: y, f: v };
      }
      x = best.x;
      for (let k = 0; k < 4; k++) x = nelderMead(f, x, [5, 3, 0.002], 200, 1e-12).x;
    }
    return separateAfter(m, injectionPlan(m, l, x, m.maxDuration));
  },

  'lunar-orbit': (m, p, site) => {
    const l = lunarLaunch(m, site, m.epoch);
    const { x, pass } = injectionToPass(m, l, p.injectionDeltaV, p.passAltitude);
    const p0 = pass();
    const tli = separateAfter(m, injectionPlan(m, l, x, 5 * DAY));
    const tp = p0.t;
    const mk = (dv: number) => ({ ...appendLeg(m, tli, tp, dv, [-1, 0, 0], 'moon'), duration: tp - l.t + 1.5 * DAY });
    const apo = (dv: number) => replay(mk(dv)).events.find((e) => e.body === 'moon' && e.kind === 'apoapsis' && e.t > p0.t)?.altitude ?? Infinity;
    let lo = 100;
    let hi = 1500;
    for (let k = 0; k < 30; k++) {
      const mid = (lo + hi) / 2;
      if (apo(mid) > p.apoapsis) lo = mid;
      else hi = mid;
    }
    return mk(hi);
  },

  'planetary-flyby': (m, p, site) => {
    const t = transfer(p.body, p.porkchop);
    const l = asymptoteLaunch(m, site, t);
    const s = solveDeparture(m, l, t, p.body, p.passAltitude);
    return departurePlan(m, l, s, s.tClosest - l.t + DAY);
  },

  // Departure, a midcourse correction, and capture into an ellipse at periapsis.
  'planetary-orbit': (m, p, site) => {
    const t = transfer(p.body, p.porkchop, { kind: 'capture', ...p.captureOrbit });
    const l = asymptoteLaunch(m, site, t);
    const s = solveDeparture(m, l, t, p.body, p.departureAim);
    const tc = solveTcm(m, departurePlan(m, l, s, s.tClosest - l.t + p.stay), p.body, s.tClosest - p.correction.before, p.correction.altitude, s.tClosest);
    const mu = eph.gm[bodyIdx(p.body)];
    const ra = refRadius(p.body) + p.apoapsis;
    return matchVelocity(m, { ...tc.plan, duration: tc.tClosest - l.t + p.stay }, p.body, tc.tClosest, (rel) => {
      const r = norm(rel.slice(0, 3));
      return unitv(rel.slice(3)).map((x) => x * Math.sqrt(mu * (2 / r - 2 / (r + ra))));
    });
  },

  // One flyby turned as far toward the planet's motion as its lowest pass allows, then coast out of the solar system.
  'flyby-to-escape': (m, p, site) => {
    const t = transfer(p.body, p.porkchop);
    const vIn = t.vInfArrVec as number[];
    const J = new Float64Array(6);
    const S = new Float64Array(6);
    eph.bodyState(bodyIdx(p.body), t.tArr, J);
    eph.bodyState(bodyIdx('sun'), t.tArr, S);
    const vJ = [J[3] - S[3], J[4] - S[4], J[5] - S[5]];
    const mu = eph.gm[bodyIdx(p.body)];
    const RJ = refRadius(p.body);
    const v = norm(vIn);
    const dmax = 2 * Math.asin(1 / (1 + ((RJ + p.minPassAltitude) * v * v) / mu));
    const turn = Math.min(dmax, Math.acos(dot(unitv(vIn), unitv(vJ))));
    const u = unitv(vIn);
    const w = cross(unitv(cross(vIn, vJ)), u);
    const vOut = u.map((x, k) => v * (Math.cos(turn) * x + Math.sin(turn) * w[k]));
    const rp = (mu / (v * v)) * (1 / Math.sin(turn / 2) - 1);
    const l = asymptoteLaunch(m, site, t);
    const s = solveDeparture(m, l, t, p.body, rp - RJ, 1e-11, bAngleFor(vIn, vOut));
    return departurePlan(m, l, s, s.tClosest - l.t + p.coast);
  },

  // Earth, a flyby, a target: the best chain in the given windows, then a correction after the flyby.
  'flyby-chain': (m, p, site) => {
    const ch = once(['chain', p.bodies, p.windows, p.samples], () => optimizeChain(eph, J2000_BODIES, [...p.bodies], { windows: p.windows.map(([start, end]) => ({ start, end })), samples: p.samples, cost: referenceChainCost }));
    const f = ch.result.flybys[0];
    const t = chainPoint(ch.result);
    const l = asymptoteLaunch(m, site, t);
    const s = solveDeparture(m, l, t, p.bodies[1], f.rpBallistic - f.radius, 1e-11, bAngleFor(f.vInfIn, f.vInfOut));
    const tc = solveTcm(m, departurePlan(m, l, s, ch.times[2] - l.t + 30 * DAY), p.bodies[2], s.tClosest + p.correction.after, p.correction.altitude, ch.times[2]);
    return { ...tc.plan, duration: tc.tClosest - l.t + 2 * DAY };
  },

  // The same kind of chain near known dates, on the planner core as the game's planner makes it (chain-flight.ts): the
  // upper stage's departure is corrected to the chain's flyby, the spacecraft trims after it.
  'flyby-chain-near-dates': (m, p, site) => chainNearDates(coreEngine!, missionById(m.id)!, p, site),
};

/** The azimuth a mission opens with. */
function launchAzimuth(m: CompleteMission): number {
  if (m.start.kind !== 'launch') throw new Error(`${m.id}: not a launch mission`);
  return m.start.azimuthDeg;
}

/**
 * A mission solved from one site: its strategy's plan, designed and flown without execution errors, then with
 * the trims that make it succeed under the errors every flight has. `log` gets what the trims did.
 */
export async function solveMission(m: CompleteMission, spec: SolverSpec, site: string, log: string[] = []): Promise<MissionPlan> {
  const strategy = STRATEGIES[spec.strategy] as (m: CompleteMission, p: SolverSpec['parameters'], site: string) => MissionPlan | Corrected | Promise<MissionPlan>;
  const plan = await exactly<MissionPlan | Corrected>(() => strategy(m, spec.parameters, site));
  if ('corrected' in plan) {
    const { now: _now, ...p } = plan.corrected;
    void _now;
    return { ...p, burns: p.burns.map(({ seed: _seed, ...b }) => { void _seed; return b; }) };
  }
  return repairUntilOk(m, plan, log).plan;
}

/** A solved plan as the literal the campaign tests keep, scored as the finished flight it is submitted as (flownToEnd). */
export function solutionLiteral(m: CompleteMission, plan: MissionPlan) {
  const x = fly(m, flownToEnd(plan));
  const s = plan.start;
  const goalsOk = x.ev.objectives.filter((o) => o.objective.kind !== 'max-delta-v' && o.objective.kind !== 'max-time').every((o) => o.ok);
  return {
    ok: goalsOk && (x.ev.ruleViolations ?? []).length === 0,
    lit: { params: s.kind === 'launch' ? s.params.slice(0, 3) : [], duration: plan.duration, rtol: plan.rtol, burns: plan.burns, separations: plan.separations ?? [] },
    dv: x.ev.deltaV, ascent: x.ev.ascentDeltaV, flight: x.ev.flightDeltaV, time: x.ev.missionTime, x,
  };
}
