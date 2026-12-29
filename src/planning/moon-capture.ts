/**
 * Capture at a planet with the help of its moons (#310): from an arrival (when, and the velocity far out), through the burn at
 * the planet's closest approach and passes of its moons, to a goal: an orbit about the planet, an orbit about a moon, or just the
 * capture. What it costs is always the sum of its burns, m/s; how long it takes is limited, and counts at a price a day.
 *
 *  1. The capture. A burn low down is the cheapest, into an orbit as large as the Sun allows: its pull on a large orbit moves
 *     the next closest approach, often down (into the planet, from a high enough apoapsis), so the first revolution is flown in
 *     real gravity here (`Coaster`), not as an ellipse. A little more or less burn changes when the ship is back by days, so
 *     for almost any size there is one next to it that meets a moon; the plane is turned about the way it comes in so that
 *     the moon's orbit is crossed there (`captures`).
 *  2. The tour from there (moon-tour.ts).
 *
 * The planet and its moons come from the body data, whatever they are (moon-system.ts). The same input gives the same answer; a
 * plan already known (`known`) is kept when nothing better is found, so neither a wider search nor another ends worse.
 *
 * Planning aid only (docs/rust-and-typescript.md section 4). Units: SI, rad.
 */
import type { BodyData } from '../physics/solar-system';
import type { Ephemeris } from '../physics/types';
import { cross, dot, norm, scale, unit, type ReadVec3, type Vec3 } from './kepler';
import { arrivalOf, follow, type PassChoice, type PassRefusal, type Path } from './moon-choice';
import { MoonPath, moonSystem, relativeState, type MoonSystem } from './moon-system';
import { coast, conicOf, meanAt, pushed, TourSearch, type Arrival, type Coaster, type Tour } from './moon-tour';
import { GoalValue, NEVER, periodOf, type MoonGoal } from './moon-value';
import { propagate } from './propagator';

const DAY = 86400;
const TWO_PI = 2 * Math.PI;

export interface MoonCaptureInput {
  /** The planet. */
  body: string;
  /** Closest approach to it, s TDB, and the velocity far out before, relative to it, m/s. */
  t: number;
  vInf: Vec3;
  goal: MoonGoal;
  /** Radius of the closest approach, m. Default: the lowest from which the ship comes back no lower than is safe: the tide of what the planet goes round can take some off. */
  rp?: number;
  /** Longest time from the arrival to the goal, s. */
  longest: number;
  /** What a day counts for, m/s. Default 0.2: 73 m/s a year. */
  price?: number;
  /** What each pass counts for, m/s: the corrections it takes. Default 3. */
  each?: number;
  /** Largest apoapsis, m. Default: 0.4 of the way to where the Sun takes over (Hill). */
  highest?: number;
  /** How wide the search is, 1 to 3. Default 1. A wider one has the narrower ones in it. */
  effort?: number;
  /** Leave out what narrower ones find, as it is in `known` already: from this effort on. */
  above?: number;
  /** The first passes as chosen (moon-choice.ts), or a tour to go on from as it is; `only`: end with them, in orbit about the last one's moon when that is the goal. */
  choices?: readonly PassChoice[];
  from?: MoonCapture;
  only?: boolean;
  /** `captures` for this arrival and goal, when they are known already. */
  starts?: readonly CaptureStart[];
}

/** Widths of the tour search (TourSettings.beam) by effort. */
export const EFFORTS = [15, 40, 100];

export interface CaptureStart {
  /** The burn at the planet, m/s, the radius it is at and the apoapsis it gives, m, and the plane of the approach (unit normal). */
  dv: number;
  rp: number;
  ra: number;
  normal: Vec3;
  /** The orbit the ship comes back on, and the moon it meets then. */
  back: { rp: number; ra: number };
  at: Arrival;
}

export interface MoonCapture {
  t: number;
  rp: number;
  start: CaptureStart;
  tour: Tour;
  /** All burns, m/s; how long from the arrival, s; and what the search orders by: burns, and time and passes at their prices, m/s. */
  dv: number;
  time: number;
  f: number;
  /** How many of its passes are a player's choice. */
  fixed: number;
}

export interface MoonCaptureResult {
  system: MoonSystem;
  /** The best first; empty when none was found within the time. */
  found: MoonCapture[];
  refused: PassRefusal[];
  /** The same goal with burns alone, m/s (null: not reached), and how long that takes, s. */
  alone: { dv: number; time: number } | null;
}

/** Coasting (with an impulse of `burn` m/s along the way at the first highest point, when it has one) in real gravity: the propagator installed. */
export function realCoaster(ephem: Ephemeris, s: MoonSystem, rtol = 1e-12): Coaster {
  const { central } = s;
  const c = new Float64Array(6);
  const run = (r: Vec3, v: Vec3, t: number, dt: number): { r: Vec3; v: Vec3 } => {
    ephem.bodyState(central, t, c);
    const y = propagate(ephem, [r[0] + c[0], r[1] + c[1], r[2] + c[2], v[0] + c[3], v[1] + c[4], v[2] + c[5], 1000], t, t + dt, [], { rtol }).y;
    ephem.bodyState(central, t + dt, c);
    return { r: [y[0] - c[0], y[1] - c[1], y[2] - c[2]], v: [y[3] - c[3], y[4] - c[4], y[5] - c[5]] };
  };
  return (r, v, t, dt, burn) => {
    try {
      if (!burn) return { ...run(r, v, t, dt), tBurn: NaN };
      // The highest point: where an ellipse has it, then where it really is.
      let up = 0;
      let top = { r, v };
      for (let k = 0; k < 4; k++) {
        const c = conicOf(s, top.r, top.v);
        if (!c) return null;
        const rest = Math.PI - meanAt(c.e, c.nu);
        const more = (k ? rest - TWO_PI * Math.round(rest / TWO_PI) : rest - TWO_PI * Math.floor(rest / TWO_PI)) / c.n;
        up += more;
        if (!(up > 0 && up < dt)) return null;
        top = run(r, v, t, up);
        if (Math.abs(more) < 30) break;
      }
      return { ...run(top.r, pushed(top.v, burn), t + up, dt - up), tBurn: up };
    } catch {
      // It ends in a body.
      return null;
    }
  };
}

/** Radius of the sphere where the planet's pull outweighs the tide of what it goes round (Hill), m. */
export const hillRadius = (s: MoonSystem, t: number): number => (s.sun ? norm(s.sun.at(t)) * Math.cbrt(s.mu / (3 * s.sun.mu)) : 100 * Math.max(s.rMin, ...s.moons.map((m) => m.a)));

/** What the planet's flattening adds to the square of a speed near its equator at radius r, m^2/s^2. */
const deeper = (s: MoonSystem, r: number) => (s.mu * s.j2) / r ** 3;

/** State at closest approach rp on the way in with vInf, in the plane with this normal, before the burn. */
export function periapsisState(s: MoonSystem, vInf: ReadVec3, normal: ReadVec3, rp: number): { r: Vec3; v: Vec3; dir: Vec3 } {
  const w = norm(vInf);
  const S = scale(vInf, 1 / w);
  const e = 1 + (rp * w * w) / s.mu;
  const f = Math.acos(-1 / e);
  const m = scale(S, -1);
  const y = cross(normal, m);
  const p = [0, 1, 2].map((k) => m[k] * Math.cos(f) + y[k] * Math.sin(f)) as Vec3;
  const dir = cross(normal, p);
  return { r: scale(p, rp), v: scale(dir, Math.sqrt(w * w + (2 * s.mu) / rp + deeper(s, rp))), dir };
}
const captureSpeed = (s: MoonSystem, rp: number, ra: number) => Math.sqrt((2 * s.mu * ra) / (rp * (rp + ra)) + deeper(s, rp));

/** Sizes of the first orbit looked at. */
const SIZES = 18;
/** Meetings of the first return made exact. */
const TRIED = 36;

/**
 * Captures at `t` that meet a moon on the way back in: burns whose first revolution, in real gravity, ends at one of the moons.
 */
export function captures(ephem: Ephemeris, s: MoonSystem, input: MoonCaptureInput, value: GoalValue, by: Coaster): CaptureStart[] {
  const { t, vInf } = input;
  const price = input.price ?? value.price;
  const S = unit(vInf);
  const highest = value.highest;
  const V = norm(vInf);
  const burn = (rp: number, ra: number) => Math.sqrt(V * V + (2 * s.mu) / rp + deeper(s, rp)) - captureSpeed(s, rp, ra);
  const sinD = dot(S, s.z);
  const h0 = unit([0, 1, 2].map((k) => s.z[k] - S[k] * sinD) as Vec3);
  const k0 = cross(S, h0);
  const normalAt = (th: number) => [0, 1, 2].map((k) => h0[k] * Math.cos(th) + k0[k] * Math.sin(th)) as Vec3;
  /**
   * The flight from the burn into an orbit up to ra, in the plane th, for dt. The last stretch, `short`, is an ellipse: the moon
   * it goes to must not pull yet, as its pass is a turn of its own.
   */
  const flight = (rp: number, ra: number, th: number, dt: number, short: number) => {
    const p = periapsisState(s, vInf, normalAt(th), rp);
    const q = by(p.r, scale(p.dir, captureSpeed(s, rp, ra)), t, dt - short, 0);
    return q && coast(s, q.r, q.v, t + dt - short, short);
  };
  /** How long before a moon that is, s. */
  const shortOf = (m: MoonSystem['moons'][number]) => (10 * m.soi) / Math.sqrt((2 * s.mu) / m.a);
  const outer = Math.max(...s.moons.map((m) => m.a));
  const lowest = Math.min(0.5 * highest, 1.6 * outer);
  const span = 1.3 * (TWO_PI * Math.sqrt(((s.rMin + highest) / 2) ** 3 / s.mu));
  type Row = { rp: number; ra: number; th: number; dt: number; d: number; worth: number };
  const tries: { moon: number; rp: number; ra: number; th: number; dt: number; f: number }[] = [];
  s.moons.forEach((m, j) => {
    let rp = input.rp ?? s.rMin;
    if (!(rp < m.a)) return;
    const path = new MoonPath(ephem, s, m, t, t + span);
    let was: Row | null = null;
    for (let i = 0; i < SIZES; i++) {
      const ra = lowest * (highest / lowest) ** (i / (SIZES - 1));
      const row = ((): Row | null => {
        // (As high as the size before needed it: it takes more the larger the orbit.)
        const a = (rp + ra) / 2;
        const P = periodOf(s.mu, rp, ra);
        const ecc = (ra - rp) / (ra + rp);
        const E = Math.acos((1 - m.a / a) / ecc);
        let dt = P * (1 - (E - ecc * Math.sin(E)) / TWO_PI);
        // The plane in which the moon's orbit is crossed just there: from the angle, along the way, between the way in and the crossing.
        const back = (th: number) => {
          let q = flight(rp, ra, th, dt, shortOf(m));
          let c = q && conicOf(s, q.r, q.v);
          for (let k = 0; input.rp === undefined && k < 4 && c && c.rp < s.rMin && rp < 0.5 * m.a; k++) {
            rp += 1.1 * (s.rMin - c.rp) + 1e-3 * s.rMin;
            q = flight(rp, ra, th, dt, shortOf(m));
            c = q && conicOf(s, q.r, q.v);
          }
          if (!q || !c || !(c.rp >= s.rMin) || !(c.rp < m.a && c.ra > m.a)) return null;
          // On to the moon's distance, on the way in.
          const nu = -Math.acos(Math.max(-1, Math.min(1, ((c.a * (1 - c.e * c.e)) / m.a - 1) / c.e)));
          const more = (meanAt(c.e, nu) - meanAt(c.e, c.nu)) / c.n;
          const g = Math.abs(more) < 0.3 * P ? coast(s, q.r, q.v, t + dt - shortOf(m), more) : null;
          return g && { r: g.r, dt: dt + more, c };
        };
        let th = 0;
        let g = back(0);
        for (let k = 0; g && k < 2 && Math.abs(sinD) > 1e-6; k++) {
          const beta = Math.atan2(dot(g.r, cross(normalAt(th), S)), dot(g.r, S));
          const want = (-Math.cos(beta) / Math.sin(beta)) * (sinD / Math.sqrt(1 - sinD * sinD));
          if (!(Math.abs(want) < 1)) return null;
          th = Math.asin(want);
          dt = g.dt;
          g = back(th);
        }
        if (!g) return null;
        const lon = Math.atan2(dot(g.r, s.y), dot(g.r, s.x));
        return { rp, ra, th, dt: g.dt, d: lon - path.at(t + g.dt), worth: value.at({ rp: g.c.rp, ra: g.c.ra }) };
      })();
      if (row && was) {
        // The ship's longitude hardly changes with the size, the moon goes round many times.
        const turns = (m.sense * TWO_PI * (row.dt - was.dt)) / m.period;
        const step = row.d - was.d + turns;
        const end = was.d - turns + (step - TWO_PI * Math.round(step / TWO_PI));
        const [lo, hi] = [Math.ceil(Math.min(was.d, end) / TWO_PI), Math.floor(Math.max(was.d, end) / TWO_PI)];
        for (let z = lo; z <= hi; z++) {
          const x = (z * TWO_PI - was.d) / (end - was.d);
          const mix = (p: number, q: number) => p + x * (q - p);
          const ra = mix(was.ra, row.ra);
          const worth = mix(was.worth, row.worth);
          const dt = mix(was.dt, row.dt);
          if (worth < NEVER / 2) tries.push({ moon: j, rp: mix(was.rp, row.rp), ra, th: mix(was.th, row.th), dt, f: burn(mix(was.rp, row.rp), ra) + worth + (price * dt) / DAY });
        }
      }
      was = row;
    }
  });
  tries.sort((a, b) => a.f - b.f);
  // The best for each moon, not only for the one that looks best.
  const some = tries.filter((q, i) => tries.slice(0, i).filter((o) => o.moon === q.moon).length < Math.ceil((1.5 * TRIED) / s.moons.length)).slice(0, TRIED);
  const out: CaptureStart[] = [];
  for (const q of some) {
    const m = s.moons[q.moon];
    const { rp } = q;
    /** Size (as the period), plane and time that end at the moon. */
    const at = (x: number[]) => {
      const ra = 2 * Math.cbrt(s.mu * (x[0] / TWO_PI) ** 2) - rp;
      const g = ra > rp && ra <= 1.05 * highest ? flight(rp, ra, x[1], x[2], shortOf(m)) : null;
      if (!g) return null;
      const b = relativeState(ephem, s.central, m.index, t + x[2]);
      return { ra, g, b, e: [g.r[0] - b.r[0], g.r[1] - b.r[1], g.r[2] - b.r[2]] };
    };
    let x = [periodOf(s.mu, rp, q.ra), q.th, q.dt];
    let now = at(x);
    for (let k = 0; now && k < 7 && norm(now.e) > 0.02 * m.soi + 50e3; k++) {
      const h = [200, 1e-5, 60];
      const cols = h.map((d, i) => { const g = at(x.map((v, j) => (j === i ? v + d : v))); return g && g.e.map((v, c) => (v - now!.e[c]) / d); });
      if (cols.some((c) => !c)) { now = null; break; }
      const [A, B, C] = cols as Vec3[];
      const det = dot(A, cross(B, C));
      const e = now.e as Vec3;
      const d = [dot(e, cross(B, C)), dot(A, cross(e, C)), dot(A, cross(B, e))].map((v) => -v / det);
      const cap = Math.min(1, m.period / 6 / Math.abs(d[0]), 0.15 / Math.abs(d[1]), m.period / 6 / Math.abs(d[2]));
      x = x.map((v, i) => v + cap * d[i]);
      now = at(x);
    }
    if (!now || !(norm(now.e) <= 0.02 * m.soi + 50e3)) continue;
    const c = conicOf(s, now.b.r, now.g.v);
    if (!c || c.rp < s.rMin) continue;
    out.push({ dv: burn(rp, now.ra), rp, ra: now.ra, normal: normalAt(x[1]), back: { rp: c.rp, ra: c.ra }, at: { moon: q.moon, t: t + x[2], v: now.g.v } });
  }
  return out;
}

/** The least burns alone reach the goal from an arrival with, and how long they take. */
export function withoutMoons(s: MoonSystem, input: MoonCaptureInput, highest: number, price: number): MoonCaptureResult['alone'] {
  const value = new GoalValue(s, input.goal, price, highest, null);
  const w = norm(input.vInf);
  let best: { dv: number; time: number; f: number } | null = null;
  const first = input.rp ?? s.rMin;
  for (let i = 0; i <= 24; i++) {
    const rp = first * (Math.max(1.01, (1.5 * Math.max(...s.moons.map((m) => m.a), first)) / first)) ** (i / 24);
    for (let j = 0; j <= 60; j++) {
      const ra = rp * (highest / rp) ** (j / 60);
      const burn = Math.sqrt(w * w + (2 * s.mu) / rp) - Math.sqrt((2 * s.mu * ra) / (rp * (rp + ra)));
      const more = value.at({ rp, ra });
      if (more >= NEVER / 2) continue;
      const days = value.days({ rp, ra });
      const f = burn + more;
      if (days * DAY <= input.longest && (!best || f < best.f)) best = { dv: f - price * days, time: days * DAY, f };
    }
  }
  return best && { dv: best.dv, time: best.time };
}

/** The ways to begin: `captures` with the settings a search has by default. */
export function startsOf(ephem: Ephemeris, s: MoonSystem, input: MoonCaptureInput, by: Coaster | null): CaptureStart[] {
  const value = new GoalValue(s, input.goal, input.price ?? 0.2, input.highest ?? 0.4 * hillRadius(s, input.t), input.each ?? 3);
  return captures(ephem, s, input, value, by ?? ((r, v, t, dt) => { const q = coast(s, r, v, t, dt); return q && { ...q, tBurn: NaN }; }));
}

/** The search. `known`: plans found before, kept when none is better. */
export function searchMoonCapture(ephem: Ephemeris, bodies: readonly BodyData[], input: MoonCaptureInput, by: Coaster | null = null, known: readonly MoonCapture[] = [], count = 5): MoonCaptureResult {
  const s = moonSystem(ephem, bodies, input.body, input.t, input.goal.kind === 'moon' ? input.goal.moon : undefined);
  const price = input.price ?? 0.2;
  const each = input.each ?? 3;
  const highest = input.highest ?? 0.4 * hillRadius(s, input.t);
  const alone = withoutMoons(s, input, highest, price);
  if (!s.moons.length) return { system: s, found: [], refused: [], alone };
  const settings = { goal: input.goal, price, each, latest: input.t + input.longest, highest };
  const starts = input.from ? [input.from.start] : input.starts ?? startsOf(ephem, s, input, by);
  const search = (beam: number, goal = input.goal) => new TourSearch(ephem, s, { ...settings, goal, beam }, input.t);
  let paths: Path[] = starts.map((q, i) => ({ start: i, first: q.at, legs: [], spent: q.dv, f: 0 }));
  let refused: PassRefusal[] = [];
  let fixed = 0;
  if (input.from) {
    paths = [{ start: 0, first: input.from.start.at, legs: input.from.tour.legs, spent: input.from.dv - input.from.tour.goalDv, f: 0 }];
    fixed = input.from.tour.legs.length + 1;
  } else if (input.choices?.length) {
    const value = new GoalValue(s, input.goal, price, highest, each);
    ({ paths, refused, kept: fixed } = follow(ephem, s, paths.map((p) => ({ at: p.first, spent: p.spent })), input.choices, search(1, { kind: 'capture' }), (o) => value.at(o), input.t));
  }
  const captureOf = (p: Path, rest: Tour): MoonCapture => {
    const q = starts[p.start];
    const legs = [...p.legs, ...rest.legs];
    const spent = p.legs.reduce((d, l) => d + Math.abs(l.burn), 0);
    const tour: Tour = { legs, goalDv: rest.goalDv, dv: spent + rest.dv, time: (legs.at(-1)?.t1 ?? q.at.t) - q.at.t, last: rest.last };
    const dv = q.dv + tour.dv;
    const time = q.at.t - input.t + tour.time;
    return { t: input.t, rp: q.rp, start: q, tour, dv, time, f: dv + (price * time) / DAY + each * legs.length, fixed };
  };
  if (input.only) {
    const last = search(1);
    const found = paths.slice(0, fixed ? count : 0).map((p) => { const e = input.goal.kind === 'moon' && s.moons[arrivalOf(p).moon].id === input.goal.moon ? last.end(arrivalOf(p)) : null; return captureOf(p, { legs: [], goalDv: e?.goalDv ?? 0, dv: e?.goalDv ?? 0, time: 0, last: e?.last ?? null }); });
    return { system: s, found, refused, alone };
  }
  // (The last pass chosen may have to be a high one.)
  const low = fixed ? input.choices?.[fixed - 1]?.low : undefined;
  const from = paths.map((p) => ({ at: { ...arrivalOf(p), low }, spent: p.spent }));
  const run = (froms: typeof from) => EFFORTS.slice((input.above ?? 1) - 1, Math.max(1, input.effort ?? 1)).flatMap((beam) => search(beam).run(froms, input.t, count).map(({ start, tour }) => captureOf(paths[start], tour)));
  let found = run(from);
  if (!found.length && low !== undefined) {
    found = run(from.map((q) => ({ ...q, at: { ...q.at, low: undefined } })));
    if (found.length) refused.push({ stop: fixed - 1, why: 'altitude', highest: Math.max(...found.map((q) => q.tour.legs[fixed - 1]?.rp ?? 0)) });
  }
  const all = [...found, ...known.filter((k) => k.time <= input.longest).map((k) => ({ ...k, f: k.dv + (price * k.time) / DAY + each * k.tour.legs.length }))];
  all.sort((a, b) => a.f - b.f);
  // (Searches of another width find some of the same.)
  const same = (a: MoonCapture, b: MoonCapture) => Math.abs(a.f - b.f) < 1e-6 && Math.abs(a.time - b.time) < 1;
  return { system: s, found: all.filter((q, i) => !i || !same(q, all[i - 1])).slice(0, count), refused, alone };
}
