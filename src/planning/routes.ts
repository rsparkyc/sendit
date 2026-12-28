/**
 * Which planets to pass on the way: a search of planet sequences on the Tisserand graph (tisserand.ts), so without
 * dates. Every planet moves on a circle, all in one plane. A pass keeps v-infinity and turns it by no more than
 * `maxTurn` at the lowest safe radius; the launch can leave in any direction, up to a largest v-infinity.
 *
 * In one plane the direction of v-infinity at a planet is one signed angle: the pump angle from the planet's velocity,
 * positive away from the Sun (crank 0 in flyby.ts), negative toward it (crank 180 degrees). So a turn is the difference
 * of two such angles, an orbit from one planet meets another's circle on the way out and on the way in, and the flight
 * time and the way around the Sun between two such places are those of the orbit.
 *
 * Energy alone is not enough: the graph has cheap routes whose planets can never be there in time, whatever the date
 * (Earth to Venus to Earth in 170 days, say). Without dates it is still known where a planet is that the route has
 * passed before, as it moves at its own even rate from there. So a planet met again has to be there: that is solved for
 * the direction of the pass before. A planet met for the first time is taken to be wherever it is needed; how often that
 * comes true is what only dates can tell, and each such planet after the first makes it rarer (COST.newPlanet).
 *
 * A state is the planet, v-infinity, the angle on arrival, and where the planets passed so far are. After a pass the
 * spacecraft goes to another planet, or comes back to the same one, on a resonant return or on an orbit that crosses its
 * path at another place: that is how more turning than one pass allows is bought. Of the states of one sequence that are
 * nearly the same (one cell) the cheapest is kept, and of all of them the cheapest `BEAM`. A state keeps its exact
 * values, so every route returned is one that this model flies; cells and steps can only miss some.
 *
 * What it leaves out: the dates, the tilt and the stretch of the planets' orbits (which matters most for Mercury), more
 * than one extra time around the Sun between two planets, and deep-space maneuvers: a tour that needs one is not found.
 *
 * The allowances and steps are set for the planets; about another center they are taken in its ticks and speeds (system.ts).
 * A member that goes around the other way, or far out of the common plane, does not fit this picture: leave it out (`flat`).
 *
 * Planning aid only (docs/rust-and-typescript.md): nothing here is scored. Deterministic. Units: SI, rad.
 */
import { maxTurn } from './flyby';
import { captureDv, departureDv } from './kepler';
import type { Ratio } from './tisserand';

export interface RoutePlanet {
  id: string;
  /** Mean distance from the central body, m, and how far from a circle its orbit is: the eccentricity (it only counts in `COST`). */
  a: number;
  e: number;
  gm: number;
  /** Lowest safe radius of a pass, m. */
  minRadius: number;
  /** False: not worth a flyby (system.ts `useful`); it can still be the first or the last stop. */
  via?: boolean;
}

export interface RouteQuery {
  from: string;
  to: string;
  /** Largest departure v-infinity, m/s. */
  maxVInf: number;
  maxFlybys: number;
  /** Resonant returns to the same planet that may be used. */
  ratios: readonly Ratio[];
  mu: number;
  /** The system's (system.ts): what a day and 1 m/s below stand for there. Default: about the Sun. */
  tick?: number;
  speed?: number;
}

/**
 * One leg of a route: a resonant return with its crank (flyby.ts LegSpec.crank: 0 or pi here), or an arc with so many
 * complete revolutions. `sweep`: how far around the Sun it goes, rad, without extra revolutions (a return: 0).
 */
export interface RouteLeg { tof: number; resonance: Ratio | null; crank: number; revs: number; sweep: number }

export interface Route {
  stops: string[];
  legs: RouteLeg[];
  /** v-infinity at each stop, m/s: leaving at the first, arriving at the others. */
  vInf: number[];
  /** Sum of the legs' flight times, s. */
  time: number;
  /** What routes are sorted by, m/s (see `COST`). */
  cost: number;
}

/**
 * What a route is judged by, m/s: the burn from a low orbit at the start, the burn to just stay at the last planet, and
 * what a year of flight, a flyby, a further planet that has to be in the right place, and a pass of a planet whose orbit
 * is no circle (times its eccentricity) are worth. Those allowances are not burns:
 * they are set by how Earth to Jupiter routes did when searched on real dates (README, "Flyby chain"). Those by way of
 * Venus and the Earth came near their estimate in most launch years, those that need Mars as well seldom did. `again`
 * (times the eccentricity squared) is for meeting a planet passed before, other than by a return: the route relies on
 * where it is then, and a circle has that wrong by up to twice the eccentricity: 11 degrees for Mars, 2 for the Earth.
 */
export const COST = { year: 100, flyby: 50, newPlanet: 1000, stretch: 5000, again: 160e3 };

/** A year, in ticks. */
const YEAR = 365.25;
const TAU = 2 * Math.PI;
/** Steps of the departure v-infinity, m/s, and of the direction, rad. */
const W_STEP = 100;
const ANGLE = Math.PI / 60;
/** A cell of states: v-infinity, m/s, and angles, rad. */
const W_CELL = 100;
const A_CELLS = 120;
const PHASES = 36;
/** States kept of one sequence. */
const BEAM = 2000;
/** Faster than this at a planet a pass hardly turns: such states are dropped, m/s. */
const W_MOST = 20e3;
/** Longest leg between two passes, years. */
const LEG_MOST = 4;
/** Routes that a sequence has to beat to be looked at further. */
const KEEP = 12;

interface State {
  w: number;
  angle: number;
  cost: number;
  time: number;
  /** Direction from the Sun, rad, and each planet's at time 0 (NaN: not passed yet). */
  lon: number;
  zero: Float64Array;
  prev: State | null;
  leg: RouteLeg | null;
}

/** An angle in -pi..pi. */
const wrap = (x: number) => x - TAU * Math.round(x / TAU);

export interface Met {
  w: number;
  angle: number;
  tof: number;
  /** Angle around the Sun, rad, and the orbit's period, s. */
  sweep: number;
  period: number;
}

/**
 * The orbit that leaves planet `a`'s circle with v-infinity w at `angle`, where it first meets circle `b`: on the way out
 * and on the way in. Null: it does not come there (or it escapes).
 */
export function meet(a: number, w: number, angle: number, b: number, mu: number): [Met, Met] | null {
  const va = Math.sqrt(mu / a);
  const vb = Math.sqrt(mu / b);
  const across = va + w * Math.cos(angle);
  const out = w * Math.sin(angle);
  const h = a * across;
  const energy = (across * across + out * out) / 2 - mu / a;
  if (!(energy < 0 && across > 0)) return null;
  const at = h / b;
  const u2 = 2 * (energy + mu / b) - at * at;
  if (!(u2 >= 0)) return null;
  const u = Math.sqrt(u2);
  const A = -mu / (2 * energy);
  const n = Math.sqrt(mu / (A * A * A));
  // True and mean anomaly at distance r with radial speed vr.
  const place = (r: number, vr: number): [number, number] => {
    const s = (r * vr) / Math.sqrt(mu * A);
    return [Math.atan2((h * vr) / mu, (h * h) / (mu * r) - 1), Math.atan2(s, 1 - r / A) - s];
  };
  const [f0, m0] = place(a, out);
  const one = (vr: number): Met => {
    const [f, m] = place(b, vr);
    const back = f - f0 <= 1e-9;
    return { w: Math.hypot(at - vb, vr), angle: Math.atan2(vr, at - vb), sweep: f - f0 + (back ? TAU : 0), tof: (m - m0 + (back ? TAU : 0)) / n, period: TAU / n };
  };
  return [one(u), one(-u)];
}

/** The best route of each sequence of planets, cheapest first. */
export function searchRoutes(planets: readonly RoutePlanet[], q: RouteQuery): Route[] {
  const index = (id: string) => planets.findIndex((p) => p.id === id);
  const [start, goal] = [index(q.from), index(q.to)];
  const [year, speed] = [YEAR * (q.tick ?? 86400), q.speed ?? 1];
  const fees = { year: COST.year * speed, flyby: COST.flyby * speed, newPlanet: COST.newPlanet * speed, stretch: COST.stretch * speed, again: COST.again * speed };
  const [wStep, wCell, wMost, legMost] = [W_STEP * speed, W_CELL * speed, W_MOST * speed, LEG_MOST * year];
  const rate = planets.map((p) => Math.sqrt(q.mu / p.a ** 3));
  // (Going past the last planet on the way to it is no help: a pass there keeps the v-infinity it arrives with.)
  const via = planets.map((_, i) => i).filter((i) => i !== goal && planets[i].via !== false);
  const found: Route[] = [];
  /** What a route has to cost less than to be of interest. */
  let bar = Infinity;

  /** The state on arriving at planet p after leaving s: `m` of its orbit, k more times around. */
  const arrive = (s: State, p: number, m: Met, k: number, extra: number): State => {
    const tof = m.tof + k * m.period;
    const time = s.time + tof;
    const lon = s.lon + m.sweep;
    let zero = s.zero;
    if (Number.isNaN(zero[p])) {
      zero = zero.slice();
      zero[p] = wrap(lon - rate[p] * time);
    }
    return { w: m.w, angle: m.angle, cost: s.cost + (fees.year * tof) / year + extra, time, lon, zero, prev: s, leg: { tof, resonance: null, crank: 0, revs: k + Math.floor(m.sweep / TAU), sweep: m.sweep } };
  };

  const cellOf = (s: State, here: number): number => {
    let k = Math.floor(s.w / wCell) * A_CELLS + Math.floor(((s.angle + Math.PI) / TAU) * (A_CELLS - 1e-9));
    s.zero.forEach((z, p) => {
      if (p !== here && !Number.isNaN(z)) k = k * PHASES + Math.floor(((wrap(z + rate[p] * s.time - s.lon) + Math.PI) / TAU) * (PHASES - 1e-9));
    });
    return k;
  };

  const finish = (stops: number[], s: State): void => {
    const legs: RouteLeg[] = [];
    const vInf: number[] = [];
    for (let x: State | null = s; x; x = x.prev) {
      vInf.unshift(x.w);
      if (x.leg) legs.unshift(x.leg);
    }
    found.push({ stops: stops.map((p) => planets[p].id), legs, vInf, time: s.time, cost: s.cost });
    found.sort((a, b) => a.cost - b.cost);
    bar = found[KEEP - 1]?.cost ?? Infinity;
  };

  /** On from the last of `stops`, whose states these are: to the goal, and the sequences with one more pass. */
  const go = (stops: number[], states: readonly State[]): { stops: number[]; states: State[] }[] => {
    const here = stops[stops.length - 1];
    const { a, gm, minRadius } = planets[here];
    const vP = Math.sqrt(q.mu / a);
    const more = stops.length - 1 < q.maxFlybys;
    const next = new Map((more ? via : []).filter((p) => p !== here || stops.length > 1).map((p) => [p, new Map<number, State>()]));
    const keep = (p: number, s: State): void => {
      if (s.w >= wMost || s.cost >= bar) return;
      const cells = next.get(p)!;
      const k = cellOf(s, p);
      const was = cells.get(k);
      if (!was || s.cost < was.cost) cells.set(k, s);
    };
    let best: State | null = null;
    for (const s of states) {
      // The directions it can leave in: every one at the launch, else as far as the pass turns.
      const turn = stops.length === 1 ? 0 : Math.min(Math.PI, maxTurn(s.w, gm, minRadius));
      const lo = s.angle - turn;
      const angles = [lo];
      if (turn > 0) {
        for (let x = (Math.floor(lo / ANGLE + 1e-6) + 1) * ANGLE; x < s.angle + turn - 1e-6; x += ANGLE) angles.push(x);
        angles.push(s.angle + turn);
      }
      for (const angle of angles) {
        const m = meet(a, s.w, angle, planets[goal].a, q.mu);
        if (!m) continue;
        for (const one of m) {
          const e = captureDv(one.w, planets[goal].gm, planets[goal].minRadius, 1);
          if (s.cost + (fees.year * one.tof) / year + e < (best?.cost ?? Infinity)) best = arrive(s, goal, one, 0, e);
        }
      }
      if (!more) continue;
      for (const p of next.keys()) {
        const b = planets[p].a;
        const known = !Number.isNaN(s.zero[p]);
        // How far the planet is from where the orbit meets its path, for both crossings and one more time around.
        const off = (m: Met, k: number) => wrap(s.lon + m.sweep - s.zero[p] - rate[p] * (s.time + m.tof + k * m.period));
        // (Back at the same planet: the first crossing the same way is the start itself, a whole time around: a resonance.)
        const useful = (angle: number, i: number) => p !== here || (Math.sin(angle) >= 0) === (i === 1);
        let was: [Met, Met] | null = null;
        angles.forEach((angle, j) => {
          const m = meet(a, s.w, angle, b, q.mu);
          if (m) for (const i of [0, 1]) for (const k of [0, 1]) {
            if (m[i].tof + k * m[i].period > legMost) continue;
            const fee = fees.flyby + fees.stretch * planets[p].e + (known ? fees.again * planets[p].e ** 2 : 0) + (known || stops.length === 1 ? 0 : fees.newPlanet);
            if (!known) {
              if (k === 0) keep(p, arrive(s, p, m[i], k, fee));
              continue;
            }
            if (!was || !useful(angle, i) || !useful(angles[j - 1], i)) continue;
            let [y0, y1] = [off(was[i], k), off(m[i], k)];
            if (y0 * y1 > 0 || Math.abs(y0 - y1) > 1) continue;
            let [x0, x1] = [angles[j - 1], angle];
            let hit: Met | null = null;
            for (let it = 0; it < 12; it++) {
              const x = it % 3 === 2 ? (x0 + x1) / 2 : x0 - (y0 * (x1 - x0)) / (y1 - y0 || 1);
              hit = meet(a, s.w, x, b, q.mu)?.[i] ?? null;
              if (!hit) break;
              const y = off(hit, k);
              if (Math.abs(y) < 1e-4) break;
              if (y * y0 > 0) [x0, y0] = [x, y];
              else [x1, y1] = [x, y];
            }
            if (hit && Math.abs(off(hit, k)) < 1e-2) keep(p, arrive(s, p, hit, k, fee));
          }
          was = m;
        });
      }
      if (stops.length > 1) for (const ratio of q.ratios) {
        const c = (vP * vP * (1 - Math.cbrt((ratio.n / ratio.m) ** 2)) - s.w * s.w) / (2 * s.w * vP);
        if (Math.abs(c) > 1) continue;
        for (const angle of [Math.acos(c), -Math.acos(c)]) {
          if (Math.abs(wrap(angle - s.angle)) > turn) continue;
          const tof = (ratio.m * TAU) / rate[here];
          keep(here, { ...s, angle, cost: s.cost + (fees.year * tof) / year + fees.flyby + fees.stretch * planets[here].e, time: s.time + tof, prev: s, leg: { tof, resonance: ratio, crank: angle < 0 ? Math.PI : 0, revs: 0, sweep: 0 } });
        }
      }
    }
    if (best) finish([...stops, goal], best);
    return [...next].flatMap(([p, cells]) => (cells.size ? [{ stops: [...stops, p], states: [...cells.values()].sort((x, y) => x.cost - y.cost).slice(0, BEAM) }] : []));
  };

  const zero = new Float64Array(planets.length).fill(NaN);
  zero[start] = 0;
  const launches: State[] = [];
  const steps = Math.max(1, Math.ceil(q.maxVInf / wStep - 1e-9));
  for (let i = 1; i <= steps; i++) {
    const w = Math.min(q.maxVInf, i * wStep);
    const cost = departureDv(w, planets[start].gm, planets[start].minRadius);
    for (let angle = -Math.PI; angle < Math.PI - 1e-6; angle += ANGLE) launches.push({ w, angle: Math.abs(angle) < 1e-9 ? 0 : angle, cost, time: 0, lon: 0, zero, prev: null, leg: null });
  }
  let front = [{ stops: [start], states: launches }];
  // (Fewer flybys first: what they cost is what more of them have to beat.)
  while (front.length) front = front.flatMap(({ stops, states }) => go(stops, states.filter((s) => s.cost < bar)));
  // A longer route that is no better than a shorter one with the same planets in the same order is that one with a detour.
  const within = (a: readonly string[], b: readonly string[]) => a.length < b.length && b.reduce((k, id) => (id === a[k] ? k + 1 : k), 0) === a.length;
  const better = (a: Route, b: Route) => a.cost <= b.cost && a.vInf[0] <= b.vInf[0] + wStep && a.vInf[a.vInf.length - 1] <= b.vInf[b.vInf.length - 1] + wStep;
  return found.filter((r) => !found.some((o) => within(o.stops, r.stops) && better(o, r)));
}
