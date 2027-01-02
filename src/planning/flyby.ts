/**
 * Flyby chaining aid: for a body sequence and encounter dates, solve the
 * zero-revolution Lambert legs (planet center to planet center, from the real
 * ephemeris) and judge each intermediate flyby.
 *
 * At each flyby body:
 *  - vInfIn / vInfOut: incoming and outgoing hyperbolic excess vectors;
 *  - mismatch = |vInfOut| - |vInfIn| (a ballistic flyby cannot change it);
 *  - turn angle between them;
 *  - rpBallistic: periapsis radius a ballistic flyby with |vInfIn| needs for
 *    that turn, sin(delta/2) = 1/(1 + rp vinf^2/mu);
 *  - rpPowered / periapsisDv: the standard powered-flyby model (turn =
 *    asin(1/e_in) + asin(1/e_out), impulse at periapsis to change the speed),
 *    which is what the mismatch costs, and what the chain's totals count;
 *  - flags when a radius is below the surface or the minimum flyby altitude
 *    (bodies.ts minFlybyAltitude).
 *
 * Legs are Lambert arcs (zero or N complete revolutions, `LegSpec.revs` and
 * `branch`) or resonant returns to the same body (`LegSpec.resonance`, see
 * `resonantLeg`), where Lambert is degenerate.
 *
 * `optimizeChain` searches encounter dates (deterministic; see its comment for
 * how good it is).
 */
import type { BodyData } from '../physics/solar-system';
import type { Ephemeris } from '../physics/types';
import { findBody, minFlybyAltitude, parkingAltitude } from './bodies';
import { bPlane } from './departure';
import { captureDv, cross, departureDv, dot, ECLIPTIC_POLE_ICRF, keplerPropagate, norm, scale, sub, unit, type ReadVec3, type Vec3 } from './kepler';
import { lambertInto, solveLambert } from './lambert';
import type { ArrivalOrbit } from './porkchop';
import { pairMu, systemOf } from './system';

export interface ChainOptions {
  /** What the chain goes around. Default: the body everything goes around. */
  central?: string;
  /** Departure parking orbit altitude, m. Default 200 km, or the lowest safe altitude if that is higher (bodies.ts). */
  parkingAltitude?: number;
  /** Final arrival. Default flyby (no burn). */
  arrivalOrbit?: ArrivalOrbit;
  /**
   * Per leg: 'short' (transfer angle under 180 deg, Type I) or 'long' (over
   * 180 deg, Type II) way round; 'auto' or missing: prograde about the
   * system's pole (system.ts), whichever angle that gives. Forcing the way that is not prograde
   * makes the leg retrograde.
   */
  legTypes?: readonly LegType[];
  /**
   * Per leg, everything about it (overrides `legTypes[i]` when its `type` is
   * set). Missing: a zero-revolution Lambert leg of `legTypes[i]`.
   */
  legs?: readonly (LegSpec | undefined)[];
  /**
   * The stops up to this one are met at the dates given, also after a resonant return (whose date otherwise follows from
   * its start): a flight on its way gets there hours sooner or later than two bodies would. Default: none.
   */
  held?: number;
  /**
   * Per stop, s: how much sooner than in a straight line at v-infinity the ship is at its closest approach, and again far
   * out, for the pull of the body (chain-rest.ts headStart). A leg then ends that long after `times` at the body, and the
   * next begins that long before it, where the asymptotes meet its center. Default: none.
   */
  headStart?: readonly number[];
}

export type LegType = 'auto' | 'short' | 'long';
/** Which of Izzo's two N-revolution Lambert solutions: 'best' tries both and keeps the cheaper chain. */
export type LegBranch = 'best' | 'left' | 'right';
/**
 * A resonant return to the same body: { m, n } is m body periods during n
 * spacecraft revolutions (a 2 pi return, spacecraft period m/n of the
 * body's); 'half' is a pi return half a body period later, on the far side.
 */
export type Resonance = { m: number; n: number } | 'half';

export interface LegSpec {
  type?: LegType;
  /** Complete revolutions of a Lambert leg (default 0). */
  revs?: number;
  /** N-revolution branch (default 'best'). Ignored with 0 revs. */
  branch?: LegBranch;
  /** A resonant return instead of a Lambert leg (the leg must go from a body back to the same body, after an incoming leg). */
  resonance?: Resonance;
  /**
   * Crank angle of the outgoing v-infinity for a { m, n } resonance, rad:
   * rotation about the body's velocity, 0 in the body's orbit plane on the
   * outward (away from the central body) side, +pi/2 toward the orbit normal
   * (north), pi on the side toward the central body. For 'half' the crank is fixed by the
   * geometry; only its sign is used (>= 0: the plane tilted north, < 0 south).
   */
  crank?: number;
}

/** A resonant leg's details. */
export interface ResonantLeg {
  /** "2:1" (m:n), or "half". */
  ratio: string;
  /** |v-infinity|, held fixed across the return, m/s. */
  vInf: number;
  /** Pump angle (between v-infinity and the body's velocity), rad. */
  pump: number;
  /** Crank angle (see LegSpec.crank), rad. */
  crank: number;
  /** The body's osculating period at the leg's start, s. */
  bodyPeriod: number;
  /** The spacecraft's period on the leg, s. */
  scPeriod: number;
  /**
   * Distance between the spacecraft (two-body arc) and the body (real
   * ephemeris) at the return, m. The return date is solved for the date the
   * body is back in the same direction (2 pi) or the opposite direction (pi)
   * from the central body, so this is the leftover from the body's orbit not
   * being a fixed ellipse (perturbations; for pi returns also its slight
   * motion out of its own starting plane).
   */
  returnError: number;
}

export interface ChainLeg {
  from: string;
  to: string;
  t0: number;
  t1: number;
  v1: Vec3;
  v2: Vec3;
  retrograde: boolean;
  /** Transfer angle within the last revolution, rad (0..2 pi); complete revolutions in `revs`. */
  transferAngle: number;
  /** Complete revolutions (Lambert N; m:n resonance: n; half: 0). */
  revs: number;
  /** Lambert branch used ('zero' with 0 revs); null for a resonant leg. */
  branch: 'zero' | 'left' | 'right' | null;
  resonant: ResonantLeg | null;
  /** Where its arc begins and how long it takes, s, when that is not at its body at `t0` and until `t1` (`ChainOptions.headStart`). */
  arc?: { r: Vec3; tof: number };
  /** Why the leg failed, when it did. */
  note?: string;
}

export interface FlybyReport {
  body: string;
  t: number;
  vInfIn: Vec3;
  vInfOut: Vec3;
  vInfInMag: number;
  vInfOutMag: number;
  /** |vInfOut| - |vInfIn|, m/s. */
  mismatch: number;
  /** Required turn, rad. */
  turnAngle: number;
  /** Periapsis radius for a ballistic flyby at |vInfIn|, m (0 if the turn is >= 180 deg). */
  rpBallistic: number;
  /** Periapsis radius in the powered-flyby model, m. */
  rpPowered: number;
  /** The burn at periapsis that makes the mismatch, m/s; of a flyby that is too low, at minRadius (see `flybyBurn`). */
  periapsisDv: number;
  /** Body radius and the minimum safe radius (radius + atmosphere), m. */
  radius: number;
  minRadius: number;
  ballisticBelowSurface: boolean;
  ballisticBelowMin: boolean;
  poweredBelowSurface: boolean;
  poweredBelowMin: boolean;
}

export interface ChainResult {
  ok: boolean;
  /** Encounter times actually used: the input, except that a resonant leg sets its return date. */
  times: number[];
  legs: ChainLeg[];
  /** Central-body-relative ICRF state of each encounter body at its encounter, m and m/s. */
  states: number[][];
  departureVInf: Vec3;
  c3: number;
  departureDv: number;
  flybys: FlybyReport[];
  arrivalVInf: number;
  arrivalDv: number;
  /** The burns: departureDv + the flybys' periapsisDv + arrivalDv, m/s. */
  totalDv: number;
  /** totalDv + a penalty for each flyby that is too low (see `lowPenalty`), m/s. */
  cost: number;
}

/**
 * Penalty per unit fraction of the lowest safe radius that a flyby's periapsis is under it, m/s. Steep: a flyby that is
 * too low must never look better to the search than a dearer one that can be flown.
 */
const ALTITUDE_PENALTY = 40e3;
/** And for being under it at all, m/s: a search that ends on the limit stops above it, not a hair below. */
const LOW_STEP = 5;

/** What `ChainResult.cost` adds for a flyby with its periapsis at radius rp, where rMin is the lowest safe one, m/s. */
export const lowPenalty = (rp: number, rMin: number): number => (rp >= rMin ? 0 : LOW_STEP + (ALTITUDE_PENALTY * (rMin - (Number.isFinite(rp) ? rp : 0))) / rMin);

/** The burn at periapsis radius rp that takes a flyby from vin to vout (speeds at infinity), m/s. */
export function periapsisBurn(vin: number, vout: number, mu: number, rp: number): number {
  return Math.abs(Math.sqrt(vout * vout + (2 * mu) / rp) - Math.sqrt(vin * vin + (2 * mu) / rp));
}

/**
 * What a flyby costs, everywhere a chain's delta-v is counted: the burn at the periapsis it needs, m/s. Deeper down a
 * burn does more (Oberth), without limit toward the center, so a flyby that would have to pass lower than rMin is
 * charged for the burn at rMin: going through a planet is never the cheap way.
 */
export const flybyBurn = (vin: number, vout: number, mu: number, rp: number, rMin: number): number => periapsisBurn(vin, vout, mu, Math.max(rp, rMin));

/** Hyperbola eccentricity for a periapsis radius rp at excess speed vinf. */
export const eccentricity = (vinf: number, mu: number, rp: number): number => 1 + (rp * vinf * vinf) / mu;

/** Largest turn a ballistic flyby at vinf can make with periapsis no lower than rp, rad. */
export function maxTurn(vinf: number, mu: number, rp: number): number {
  return 2 * Math.asin(1 / eccentricity(vinf, mu, rp));
}

/** Periapsis radius of a ballistic flyby at vinf that turns by `turn` rad (Infinity with no turn, 0 at 180°). */
export function ballisticPeriapsis(vinf: number, mu: number, turn: number): number {
  const s = Math.sin(turn / 2);
  return s > 0 ? (mu / (vinf * vinf)) * (1 / s - 1) : Infinity;
}

/** Periapsis radius of a powered flyby (v-infinity in, out, impulse at periapsis) that turns by `delta`, m. */
export function poweredPeriapsis(vin: number, vout: number, mu: number, delta: number): number {
  // The turn at radius x, asin(1/e_in) + asin(1/e_out) with e = 1 + x v^2/mu, decreases from pi (x -> 0) to 0.
  if (delta >= Math.PI) return 0;
  if (delta <= 0) return Infinity;
  const a = (vin * vin) / mu;
  const b = (vout * vout) / mu;
  // With one speed in and out: 1/sin(delta/2) - 1 over v^2/mu (written so that it holds near a turn of pi). The answer is
  // between those for the two speeds, and close to the one for their geometric mean.
  const c = Math.sin((Math.PI - delta) / 4);
  const k = (2 * c * c) / Math.sin(delta / 2);
  let lo = k / Math.max(a, b);
  let hi = Math.min(1e30, k / Math.min(a, b));
  let x = Math.min(hi, k / Math.sqrt(a * b));
  // Newton, or half the interval where that leaves it.
  for (let i = 0; i < 200; i++) {
    const p = a * x;
    const q = b * x;
    // sqrt(e^2 - 1), so that asin(1/e) = atan(1/that) also where e is close to 1.
    const u = Math.sqrt(p * (2 + p));
    const w = Math.sqrt(q * (2 + q));
    const over = Math.atan(1 / u) + Math.atan(1 / w) - delta;
    if (over > 0) lo = x;
    else hi = x;
    const next = x + over / (a / ((1 + p) * u) + b / ((1 + q) * w));
    const newton = next >= lo && next <= hi;
    const was = x;
    x = newton ? next : Math.sqrt(lo * hi);
    // (Each step about squares the error: after one this small there is only rounding left.)
    if (!(Math.abs(x - was) > (newton ? 1e-8 : 1e-15) * x)) break;
  }
  return x;
}

/** Is leg i a resonant return (its end date is derived from its start)? */
export function isResonantLeg(opts: ChainOptions, i: number): boolean {
  return !!opts.legs?.[i]?.resonance;
}

/** Prograde transfer angle from position a to b about a pole (default: the ecliptic's), rad (0..2 pi). */
export function progradeTransferAngle(a: ReadVec3, b: ReadVec3, pole: ReadVec3 = ECLIPTIC_POLE_ICRF): number {
  const ra = Math.hypot(a[0], a[1], a[2]);
  const rb = Math.hypot(b[0], b[1], b[2]);
  const h: Vec3 = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const short = Math.acos(Math.max(-1, Math.min(1, (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / (ra * rb))));
  return dot(h, pole) >= 0 ? short : 2 * Math.PI - short;
}

/** Whether a leg asked to go the `want` way round flies retrograde, given its prograde transfer angle. */
export function legRetrograde(want: LegType, progradeAngle: number): boolean {
  return want === 'short' ? progradeAngle > Math.PI : want === 'long' ? progradeAngle < Math.PI : false;
}

const NAN3 = (): Vec3 => [NaN, NaN, NaN];
const mag = (v: Vec3): number => Math.hypot(v[0], v[1], v[2]);
/** Velocity `v` about the central body as an excess velocity about a body in state `s` there. */
const excess = (v: Vec3, s: ArrayLike<number>): Vec3 => [v[0] - s[3], v[1] - s[4], v[2] - s[5]];

/** One way to fly the first legs of a chain, by its last one. cost: what is minimized over the ways, so far. */
interface Path {
  prev: Path | null;
  leg: ChainLeg;
  cost: number;
}

/**
 * Evaluate a chain at fixed encounter times (a resonant leg replaces its end
 * time with the solved return date; see `ChainResult.times`).
 *
 * 'best' N-revolution legs take the branches that make the whole chain
 * cheapest (`ChainResult.cost`). That is a sum of terms that each depend on two
 * neighboring legs, so going along the chain with the cheapest way to each
 * branch finds the best of all combinations.
 */
export function evaluateChain(ephem: Ephemeris, bodies: readonly BodyData[], seq: readonly string[], times: readonly number[], opts: ChainOptions = {}): ChainResult {
  if (seq.length < 2 || seq.length !== times.length) throw new Error('need >= 2 bodies and one time per body');
  const idx = seq.map((s) => findBody(bodies, s));
  const { center, pole } = systemOf(bodies, opts.central);
  const cen = findBody(bodies, center.id);
  const mu = ephem.gm[cen];
  const T = times.slice();
  const last = seq.length - 1;
  const tmp = new Float64Array(6);
  const early = (i: number) => opts.headStart?.[i] ?? 0;
  const stateAt = (i: number, t = T[i] + early(i)): Float64Array => {
    const s = new Float64Array(6);
    ephem.bodyState(idx[i], t, s);
    ephem.bodyState(cen, t, tmp);
    for (let k = 0; k < 6; k++) s[k] -= tmp[k];
    return s;
  };
  const st: Float64Array[] = [stateAt(0)];
  /** Where a stop's body is for the leg that leaves it. */
  const leaves: Float64Array[] = [];
  const from = (i: number): Float64Array => (leaves[i] ??= early(i) === 0 ? st[i] : stateAt(i, T[i] - early(i)));

  // -- What each part costs
  const depart = (v1: Vec3) => departureDv(mag(excess(v1, from(0))), ephem.gm[idx[0]], bodies[idx[0]].referenceRadius + (opts.parkingAltitude ?? parkingAltitude(bodies[idx[0]])));
  const ao = opts.arrivalOrbit ?? { kind: 'flyby' };
  const arrive = (v2: Vec3) => (ao.kind === 'flyby' ? 0 : captureDv(mag(excess(v2, st[last])), ephem.gm[idx[last]], bodies[idx[last]].referenceRadius + ao.altitude, ao.eccentricity ?? 0));
  /** The flyby at stop i between two legs. */
  const pass = (i: number, before: ChainLeg, after: ChainLeg): FlybyReport => {
    const b = idx[i];
    const muB = ephem.gm[b];
    const vin = excess(before.v2, st[i]);
    const vout = excess(after.v1, from(i));
    const a = mag(vin);
    const c = mag(vout);
    const turn = Math.acos(Math.max(-1, Math.min(1, (vin[0] * vout[0] + vin[1] * vout[1] + vin[2] * vout[2]) / (a * c))));
    const s2 = Math.sin(turn / 2);
    const rpB = s2 > 0 ? (muB / (a * a)) * (1 / s2 - 1) : Infinity;
    const rpP = poweredPeriapsis(a, c, muB, turn);
    const R = bodies[b].referenceRadius;
    const Rmin = R + minFlybyAltitude(bodies[b]);
    return {
      body: bodies[b].id, t: T[i], vInfIn: vin, vInfOut: vout, vInfInMag: a, vInfOutMag: c,
      mismatch: c - a, turnAngle: turn, rpBallistic: rpB, rpPowered: rpP, periapsisDv: flybyBurn(a, c, muB, rpP, Rmin),
      radius: R, minRadius: Rmin,
      ballisticBelowSurface: rpB < R, ballisticBelowMin: rpB < Rmin,
      poweredBelowSurface: rpP < R, poweredBelowMin: rpP < Rmin,
    };
  };
  const flybyCost = (f: FlybyReport) => f.periapsisDv + lowPenalty(f.rpPowered, f.minRadius);

  // -- The legs
  const arc = (i: number): Pick<ChainLeg, 'arc'> => (early(i) === 0 && early(i + 1) === 0 ? {} : { arc: { r: [from(i)[0], from(i)[1], from(i)[2]], tof: T[i + 1] + early(i + 1) - (T[i] - early(i)) } });
  /** The ways leg i can be flown between its dates: one, or both branches of a 'best' leg. One that failed (NaN) when there is none. */
  const lambertLegs = (i: number): ChainLeg[] => {
    const spec = opts.legs?.[i];
    const a = from(i);
    const b = st[i + 1];
    const tof = T[i + 1] + early(i + 1) - (T[i] - early(i));
    const progradeAngle = progradeTransferAngle(a, b, pole);
    const retro = legRetrograde(spec?.type ?? opts.legTypes?.[i] ?? 'auto', progradeAngle);
    const revs = Math.max(0, Math.floor(spec?.revs ?? 0));
    const leg = (v1: Vec3, v2: Vec3, branch: ChainLeg['branch'], note?: string): ChainLeg =>
      ({ from: bodies[idx[i]].id, to: bodies[idx[i + 1]].id, t0: T[i], t1: T[i + 1], v1, v2, retrograde: retro, transferAngle: retro ? 2 * Math.PI - progradeAngle : progradeAngle, revs, branch, resonant: null, ...arc(i), ...(note ? { note } : {}) });
    if (revs === 0) {
      const v = new Float64Array(6);
      const n = tof > 0 ? lambertInto(a[0], a[1], a[2], b[0], b[1], b[2], tof, mu, v, retro, 0, pole) : 0;
      return [n === 0 ? leg(NAN3(), NAN3(), 'zero') : leg([v[0], v[1], v[2]], [v[3], v[4], v[5]], 'zero')];
    }
    const want = spec?.branch ?? 'best';
    const sols = tof > 0 ? solveLambert([a[0], a[1], a[2]], [b[0], b[1], b[2]], tof, mu, { retrograde: retro, maxRevs: revs, refNormal: pole }).filter((s) => s.revs === revs && (want === 'best' || s.branch === want)) : [];
    if (sols.length === 0) return [leg(NAN3(), NAN3(), want === 'best' ? 'left' : want, `no ${revs}-revolution solution: the flight time is too short for ${revs} revolution${revs > 1 ? 's' : ''}`)];
    return sols.map((s) => leg([...s.v1], [...s.v2], s.branch));
  };
  /** The leg to stop i as the one that leaves it finds it: the same v-infinity, though the body's velocity has turned a little since. */
  const came = (i: number, prev: ChainLeg | null): ChainLeg | null => (!prev || early(i) === 0 ? prev : { ...prev, v2: prev.v2.map((v, k) => v - st[i][3 + k] + from(i)[3 + k]) as Vec3 });
  /** Resonant leg i after `prev`. (It ends when its body is back, whichever way it was reached.) */
  const resonant = (i: number, prev: ChainLeg | null): ChainLeg => {
    const r = resonantLeg(ephem, idx[i], cen, mu, from(i), T[i] - early(i), came(i, prev), idx[i + 1] === idx[i], opts.legs![i]!);
    if (r.ok && i + 1 <= (opts.held ?? -1)) {
      if (st.length === i + 1) st.push(stateAt(i + 1));
      // The v-infinity is that of the return; the body's own velocity has turned a little since, or not yet.
      const home = stateAt(i + 1, r.t1);
      const leg = finishResonant(r, home, mu);
      const v2 = leg.v2.map((v, k) => v - home[3 + k] + st[i + 1][3 + k]) as Vec3;
      return { ...leg, v2, from: bodies[idx[i]].id, to: bodies[idx[i + 1]].id, t0: T[i], t1: T[i + 1], ...arc(i) };
    }
    if (st.length === i + 1) {
      if (Number.isFinite(r.t1)) T[i + 1] = r.t1 - early(i + 1);
      st.push(stateAt(i + 1));
    }
    const leg: ChainLeg = r.ok ? finishResonant(r, st[i + 1], mu)
      : { from: '', to: '', t0: 0, t1: 0, v1: NAN3(), v2: NAN3(), retrograde: false, transferAngle: NaN, revs: 0, branch: null, resonant: null, note: r.note };
    return { ...leg, from: bodies[idx[i]].id, to: bodies[idx[i + 1]].id, t0: T[i], t1: T[i + 1], ...arc(i) };
  };

  // (With nothing to choose between, the report below is the only place a cost is needed.)
  const choose = !!opts.legs?.some((l) => l && !l.resonance && (l.revs ?? 0) > 0 && (l.branch ?? 'best') === 'best');
  let paths: Path[] = [];
  for (let i = 0; i < last; i++) {
    const cheapest = (way: (p: Path | null) => Path): Path => (paths.length ? paths : [null]).map(way).reduce((x, y) => (y.cost < x.cost ? y : x));
    // (Unknown is no way at all.)
    const add = (p: Path | null, leg: ChainLeg): Path => {
      const cost = !choose ? 0 : p ? p.cost + flybyCost(pass(i, p.leg, leg)) : depart(leg.v1);
      return { prev: p, leg, cost: Number.isNaN(cost) ? Infinity : cost };
    };
    if (opts.legs?.[i]?.resonance) paths = paths.length ? paths.map((p) => add(p, resonant(i, p.leg))) : [add(null, resonant(i, null))];
    else {
      st.push(stateAt(i + 1));
      paths = lambertLegs(i).map((leg) => cheapest((p) => add(p, leg)));
    }
  }
  const total = (p: Path) => (paths.length > 1 ? p.cost + arrive(p.leg.v2) : 0);
  const legs: ChainLeg[] = [];
  for (let p: Path | null = paths.reduce((x, y) => (total(y) < total(x) ? y : x)); p; p = p.prev) legs.unshift(p.leg);

  // -- The report
  const ok = legs.every((l) => Number.isFinite(l.v1[0]));
  const depV = excess(legs[0].v1, from(0));
  const flybys = legs.slice(1).map((l, i) => pass(i + 1, legs[i], l));
  const dvDep = depart(legs[0].v1);
  const dvArr = arrive(legs[last - 1].v2);
  const totalDv = dvDep + flybys.reduce((s, f) => s + f.periapsisDv, 0) + dvArr;
  const penalty = flybys.reduce((s, f) => s + lowPenalty(f.rpPowered, f.minRadius), 0);
  return {
    ok, times: T, legs, states: st.map((x) => Array.from(x)), departureVInf: depV, c3: mag(depV) * mag(depV), departureDv: dvDep, flybys,
    arrivalVInf: mag(excess(legs[last - 1].v2, st[last])), arrivalDv: dvArr, totalDv,
    cost: ok && Number.isFinite(totalDv) ? totalDv + penalty : Infinity,
  };
}

// -- Resonant returns -----------------------------------------------------------

export interface ResonantSolve {
  ok: boolean;
  note?: string;
  t1: number;
  r0: Vec3;
  v1: Vec3;
  /** Lambert arrival velocity (half) or NaN (2 pi: propagated). */
  v2: Vec3;
  info: Omit<ResonantLeg, 'returnError'>;
  half: boolean;
}

const TWO_PI = 2 * Math.PI;
const wrapPi = (x: number) => x - TWO_PI * Math.round(x / TWO_PI);

/**
 * Date near `guess` when body `b` is in direction `target` (0: the same as at
 * t0, pi: the opposite) from the central body, measured in the body's orbit
 * plane at t0. Newton on the in-plane angle with the angular rate |r x v|/r^2.
 */
export function bodyReturnTime(ephem: Ephemeris, b: number, cen: number, s0: ArrayLike<number>, guess: number, target: number): number {
  const r1 = unit([s0[0], s0[1], s0[2]]);
  const nB = unit(cross([s0[0], s0[1], s0[2]], [s0[3], s0[4], s0[5]]));
  const s = new Float64Array(6);
  const c = new Float64Array(6);
  let t = guess;
  for (let it = 0; it < 30; it++) {
    ephem.bodyState(b, t, s);
    ephem.bodyState(cen, t, c);
    const r: Vec3 = [s[0] - c[0], s[1] - c[1], s[2] - c[2]];
    const v: Vec3 = [s[3] - c[3], s[4] - c[4], s[5] - c[5]];
    const phi = Math.atan2(dot(cross(r1, r), nB), dot(r1, r));
    const rn = norm(r);
    const w = norm(cross(r, v)) / (rn * rn);
    const dt = wrapPi(phi - target) / w;
    t -= dt;
    if (Math.abs(dt) < 1e-3) break;
  }
  return t;
}

/**
 * A resonant return to the same body with the v-infinity-sphere model: the
 * magnitude V of the outgoing v-infinity equals the incoming one (a ballistic
 * flyby keeps it), and its direction is set by a pump angle (from the body's
 * velocity) and a crank angle (see LegSpec.crank).
 *
 *  - m:n (2 pi return): the return date is the date the body is back in the
 *    same direction, near m of its osculating periods later; the spacecraft
 *    period is that flight time / n, which fixes the energy and so the pump
 *    (cos pump = (v^2 - vB^2 - V^2) / (2 V vB)); the crank is free.
 *  - half (pi return): the return date is the date the body is in the
 *    opposite direction, near half a period later. The arc from r1 to the
 *    exactly opposite point at the body's distance there is solved in a plane
 *    through r1 tilted by the crank (an exactly-180 deg Lambert arc in a given
 *    plane is well defined); |v-infinity| = V then fixes the crank up to its
 *    sign (north or south), and the pump follows.
 *
 * The body's state at the leg's start comes from the real ephemeris; the arc
 * is two-body. See ResonantLeg.returnError for how the body's non-Keplerian
 * motion shows up.
 */
export function resonantLeg(ephem: Ephemeris, b: number, cen: number, mu: number, s0: ArrayLike<number>, t0: number, prev: Pick<ChainLeg, 'v2'> | null, sameBody: boolean, spec: LegSpec): ResonantSolve {
  const res = spec.resonance!;
  const half = res === 'half';
  const nanV: Vec3 = [NaN, NaN, NaN];
  const r0: Vec3 = [s0[0], s0[1], s0[2]];
  const vB: Vec3 = [s0[3], s0[4], s0[5]];
  const rn = norm(r0);
  const vBm = norm(vB);
  const muB = pairMu(mu, ephem.gm[b]);
  const aB = 1 / (2 / rn - (vBm * vBm) / muB);
  const P = aB > 0 ? TWO_PI * Math.sqrt((aB * aB * aB) / muB) : NaN;
  const ratio = half ? 'half' : `${res.m}:${res.n}`;
  const fail = (note: string, t1 = NaN): ResonantSolve => ({ ok: false, note, t1, r0, v1: nanV, v2: nanV, half, info: { ratio, vInf: NaN, pump: NaN, crank: NaN, bodyPeriod: P, scPeriod: NaN } });
  if (!sameBody) return fail('a resonant return must end at the body it starts from');
  if (!(P > 0)) return fail('the body is not on a closed orbit');
  if (!half && !(res.m >= 1 && res.n >= 1 && Number.isInteger(res.m) && Number.isInteger(res.n))) return fail('the resonance needs whole numbers m:n >= 1');
  const t1 = bodyReturnTime(ephem, b, cen, s0, t0 + (half ? P / 2 : res.m * P), half ? Math.PI : 0);
  if (!prev || !Number.isFinite(prev.v2[0])) return fail('a resonant return needs an incoming leg (its v∞ is held across the return)', t1);
  const V = Math.hypot(prev.v2[0] - vB[0], prev.v2[1] - vB[1], prev.v2[2] - vB[2]);
  const tof = t1 - t0;
  const xB = unit(vB);
  const nB = unit(cross(r0, vB));
  if (!half) {
    const scP = tof / res.n;
    const a = Math.cbrt(mu * (scP / TWO_PI) ** 2);
    const v2 = mu * (2 / rn - 1 / a);
    const cp = (v2 - vBm * vBm - V * V) / (2 * V * vBm);
    if (!(Math.abs(cp) <= 1)) return fail(`v∞ ${(V / 1e3).toFixed(2)} km/s is too ${cp > 1 ? 'low' : 'high'} for a ${ratio} resonance (it needs ${cp > 1 ? 'at least' : 'at most'} ${(Math.abs(Math.sqrt(Math.max(0, v2)) - vBm) / 1e3).toFixed(2)} km/s)`, t1);
    const pump = Math.acos(cp);
    const k = spec.crank ?? 0;
    const y = unit(cross(xB, nB)); // in the orbit plane, away from the central body
    const sp = Math.sin(pump);
    const vinf: Vec3 = [0, 1, 2].map((j) => V * (cp * xB[j] + sp * (Math.cos(k) * y[j] + Math.sin(k) * nB[j]))) as Vec3;
    const v1: Vec3 = [vB[0] + vinf[0], vB[1] + vinf[1], vB[2] + vinf[2]];
    return { ok: true, t1, r0, v1, v2: nanV, half, info: { ratio, vInf: V, pump, crank: k, bodyPeriod: P, scPeriod: scP } };
  }
  // pi return.
  const rHat = unit(r0);
  const t0hat = cross(nB, rHat);
  const s1 = new Float64Array(6);
  const c1 = new Float64Array(6);
  ephem.bodyState(b, t1, s1);
  ephem.bodyState(cen, t1, c1);
  const r2m = Math.hypot(s1[0] - c1[0], s1[1] - c1[1], s1[2] - c1[2]);
  const r2: Vec3 = scale(rHat, -r2m);
  const buf = new Float64Array(6);
  if (!(tof > 0) || lambertInto(r0[0], r0[1], r0[2], r2[0], r2[1], r2[2], tof, mu, buf, false, 0, nB) === 0) return fail('no half-revolution arc for this flight time', t1);
  const vr = buf[0] * rHat[0] + buf[1] * rHat[1] + buf[2] * rHat[2];
  const vt = buf[0] * t0hat[0] + buf[1] * t0hat[1] + buf[2] * t0hat[2];
  const A = dot(vB, t0hat);
  const Bn = dot(vB, nB);
  const R = Math.hypot(A, Bn);
  const dr = vr - dot(vB, rHat);
  const ck = (dr * dr + vt * vt + R * R - V * V) / (2 * vt * R);
  if (!(Math.abs(ck) <= 1)) return fail(`v∞ ${(V / 1e3).toFixed(2)} km/s cannot reach the far side in half a period (it needs ${ck > 1 ? 'more' : 'less'})`, t1);
  const k = Math.atan2(Bn, A) + ((spec.crank ?? 0) >= 0 ? 1 : -1) * Math.acos(ck);
  const h: Vec3 = [0, 1, 2].map((j) => Math.cos(k) * nB[j] - Math.sin(k) * t0hat[j]) as Vec3;
  if (lambertInto(r0[0], r0[1], r0[2], r2[0], r2[1], r2[2], tof, mu, buf, false, 0, h) === 0) return fail('no half-revolution arc for this flight time', t1);
  const v1: Vec3 = [buf[0], buf[1], buf[2]];
  const vinf = sub(v1, vB);
  const pump = Math.acos(Math.max(-1, Math.min(1, dot(vinf, xB) / norm(vinf))));
  const aS = 1 / (2 / rn - dot(v1, v1) / mu);
  // Report the crank about the body's velocity, as for m:n.
  const y = unit(cross(xB, nB));
  const crank = Math.atan2(dot(vinf, nB), dot(vinf, y));
  return { ok: true, t1, r0, v1, v2: [buf[3], buf[4], buf[5]], half, info: { ratio, vInf: V, pump, crank, bodyPeriod: P, scPeriod: aS > 0 ? TWO_PI * Math.sqrt((aS * aS * aS) / mu) : NaN } };
}

function finishResonant(r: ResonantSolve, s1: Float64Array, mu: number): ChainLeg {
  let rEnd: Vec3;
  let v2: Vec3;
  if (r.half) {
    rEnd = scale(unit(r.r0), -Math.hypot(s1[0], s1[1], s1[2]));
    v2 = r.v2;
  } else {
    const p = keplerPropagate(r.r0, r.v1, r.info.scPeriod * Number(r.info.ratio.split(':')[1]), mu);
    rEnd = p.r;
    v2 = p.v;
  }
  const returnError = Math.hypot(rEnd[0] - s1[0], rEnd[1] - s1[1], rEnd[2] - s1[2]);
  const n = r.half ? 0 : Number(r.info.ratio.split(':')[1]);
  return { from: '', to: '', t0: 0, t1: 0, v1: r.v1, v2, retrograde: false, transferAngle: r.half ? Math.PI : 0, revs: n, branch: null, resonant: { ...r.info, returnError } };
}

export interface ChainSearch {
  /**
   * Window for each encounter time (s TDB), same length as the sequence. With `tof`, only the first is a
   * date window; each later one bounds that leg's time of flight (s) from the previous encounter.
   */
  windows: readonly { start: number; end: number }[];
  /** Windows after the first are time-of-flight bounds (each encounter follows the previous one). */
  tof?: boolean;
  /** Quasi-random samples for the global stage. Default 4000. */
  samples?: number;
  /** Local refinements started from the best distinct samples. Default 8. */
  starts?: number;
  /** Nelder-Mead iterations per start. Default 400. */
  iterations?: number;
  /** What to minimize instead of `ChainResult.cost`. */
  cost?: (r: ChainResult) => number;
}

export interface ChainSearchResult {
  times: number[];
  result: ChainResult;
  evaluations: number;
}

/** Radical inverse in base b (Halton sequence). */
function halton(i: number, b: number): number {
  let f = 1;
  let r = 0;
  while (i > 0) {
    f /= b;
    r += f * (i % b);
    i = Math.floor(i / b);
  }
  return r;
}
const PRIMES = [2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37];

/**
 * Minimize `cost` (= departure burn + the flybys' periapsis burns + arrival
 * burn + altitude penalty) over the encounter dates of a fixed sequence.
 *
 * Method: a Halton low-discrepancy sample of the date box (global stage), then
 * bounded Nelder-Mead from the `starts` best samples that are at least 5% of
 * the box apart. Fully deterministic for given inputs (no random numbers).
 *
 * How good it is: a heuristic multi-start, not a global optimizer with any
 * guarantee. Gravity-assist landscapes are strongly multimodal; with 4 dates
 * and 4000 samples the sample spacing is ~1/8 of each window, so basins
 * narrower than that can be missed, and Nelder-Mead stalls on the Lambert
 * cost's ridges (near-180 deg legs). Leg settings (`opts.legs`) are held
 * fixed: N-revolution legs keep their revolution count and branch (the date
 * search covers them like any Lambert leg; a 'best' branch is re-decided at
 * every evaluation), and a resonant return's end date is not searched at all,
 * since it follows from its start date (the body's return), and its crank is
 * the caller's choice: it only shapes the next leg's geometry, which is
 * better tuned by hand than by adding a free angle to a date search. Deep-space
 * maneuvers are out of reach. Use it to tell plausible sequences from
 * implausible ones and to seed refinement, not as the final answer.
 */
export function optimizeChain(ephem: Ephemeris, bodies: readonly BodyData[], seq: readonly string[], search: ChainSearch, opts: ChainOptions = {}): ChainSearchResult {
  const n = seq.length;
  if (search.windows.length !== n) throw new Error('one window per encounter');
  const lo = search.windows.map((w) => w.start);
  // A resonant leg's end date is derived: that dimension is not searched.
  const span = search.windows.map((w, i) => (i > 0 && isResonantLeg(opts, i - 1) ? 0 : w.end - w.start));
  const cost = search.cost ?? ((r: ChainResult) => r.cost);
  let evaluations = 0;
  const at = (u: readonly number[], i: number) => lo[i] + Math.min(1, Math.max(0, u[i])) * span[i];
  const toTimes = (u: readonly number[]): number[] => {
    if (!search.tof) return u.map((_, i) => at(u, i));
    const t: number[] = [];
    for (let i = 0; i < n; i++) t.push(i === 0 ? at(u, 0) : t[i - 1] + at(u, i));
    return t;
  };
  const f = (u: readonly number[]): number => {
    evaluations++;
    const t = toTimes(u);
    for (let i = 1; i < n; i++) if (!(t[i] > t[i - 1]) && !isResonantLeg(opts, i - 1)) return Infinity;
    return cost(evaluateChain(ephem, bodies, seq, t, opts));
  };

  // Global stage.
  const N = search.samples ?? 4000;
  const pool: { u: number[]; c: number }[] = [];
  for (let k = 1; k <= N; k++) {
    const u = Array.from({ length: n }, (_, i) => (span[i] > 0 ? halton(k, PRIMES[i % PRIMES.length]) : 0));
    const c = f(u);
    if (Number.isFinite(c)) pool.push({ u, c });
  }
  pool.sort((a, b) => a.c - b.c);
  const starts: number[][] = [];
  for (const p of pool) {
    if (starts.length >= (search.starts ?? 8)) break;
    if (starts.every((s) => Math.max(...s.map((x, i) => Math.abs(x - p.u[i]))) > 0.05)) starts.push(p.u);
  }

  // Local stage: bounded Nelder-Mead in the unit box.
  let best: { u: number[]; c: number } = pool[0] ?? { u: Array(n).fill(0.5), c: Infinity };
  const iters = search.iterations ?? 400;
  for (const s of starts) {
    const r = nelderMead(f, s, 0.03, iters);
    if (r.c < best.c) best = r;
  }
  const result = evaluateChain(ephem, bodies, seq, toTimes(best.u), opts);
  return { times: result.times, result, evaluations };
}

/** Bounded to the unit box. */
export function nelderMead(f: (u: number[]) => number, x0: number[], step: number, iters: number): { u: number[]; c: number } {
  const n = x0.length;
  const clamp = (u: number[]) => u.map((x) => Math.min(1, Math.max(0, x)));
  let simplex: { u: number[]; c: number }[] = [{ u: x0, c: f(x0) }];
  for (let i = 0; i < n; i++) {
    const u = x0.slice();
    u[i] += u[i] + step <= 1 ? step : -step;
    simplex.push({ u, c: f(u) });
  }
  for (let it = 0; it < iters; it++) {
    simplex.sort((a, b) => a.c - b.c);
    const bestC = simplex[0].c;
    const worst = simplex[n];
    if (Math.abs(worst.c - bestC) < 1e-3 && simplex.every((p) => p.u.every((x, i) => Math.abs(x - simplex[0].u[i]) < 1e-7))) break;
    const cen = Array(n).fill(0);
    for (let k = 0; k < n; k++) for (let i = 0; i < n; i++) cen[i] += simplex[k].u[i] / n;
    const pt = (a: number) => clamp(cen.map((c, i) => c + a * (worst.u[i] - c)));
    const r = pt(-1);
    const fr = f(r);
    if (fr < simplex[0].c) {
      const e = pt(-2);
      const fe = f(e);
      simplex[n] = fe < fr ? { u: e, c: fe } : { u: r, c: fr };
    } else if (fr < simplex[n - 1].c) {
      simplex[n] = { u: r, c: fr };
    } else {
      const k = pt(fr < worst.c ? -0.5 : 0.5);
      const fk = f(k);
      if (fk < Math.min(fr, worst.c)) {
        simplex[n] = { u: k, c: fk };
      } else {
        const b = simplex[0].u;
        simplex = simplex.map((p, idx) => {
          if (idx === 0) return p;
          const u = b.map((x, i) => x + 0.5 * (p.u[i] - x));
          return { u, c: f(u) };
        });
      }
    }
  }
  simplex.sort((a, b) => a.c - b.c);
  return simplex[0];
}

/**
 * B-plane side (deg, 0..360; transfer.ts PassSide: theta from +T, T in the
 * ecliptic, R = S x T) of the pass that turns `vInfIn` toward `vInfOut`, e.g.
 * a chain flyby's required turn toward the next body. B points away from the
 * turn: the component of (in - out) normal to the incoming asymptote. 0 when
 * there is no turn.
 */
export function turnSide(vInfIn: ReadVec3, vInfOut: ReadVec3): number {
  const S = unit(vInfIn);
  const d = sub(S, unit(vInfOut));
  const B = unit(sub(d, scale(S, dot(d, S))));
  // bPlane's axes (ecliptic T) from a synthetic state along the asymptote.
  const b = bPlane(scale(B, 1e9), scale(S, 1e5), 1);
  if (!Number.isFinite(b.bt) || !Number.isFinite(b.br) || (b.bt === 0 && b.br === 0)) return 0;
  const deg = (Math.atan2(b.br, b.bt) * 180) / Math.PI;
  return deg < 0 ? deg + 360 : deg;
}
