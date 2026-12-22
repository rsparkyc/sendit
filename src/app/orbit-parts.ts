/**
 * An orbit objective as its requirements (issue #219): height, inclination and revolutions held, each with a mark, the target
 * and the value. Display only, the same rows in the Mission panel and in Results. The core judges the objective
 * (core/src/mission/objectives.rs `orbit_goal`): a stretch of consecutive periapses and apoapses, every one within the height
 * and inclination limits, that lasts the revolutions. The rows can't disagree with it:
 *  - "Held" IS the core's answer, met exactly when the objective is: held means height and inclination together, in one stretch.
 *  - Height and inclination are met whenever the objective is. Otherwise they describe one orbit, both the same: the one the
 *    flight ends in, from its last periapsis and apoapsis after the last burn. That is the orbit a further burn would change. A
 *    flight that had the height in one orbit and the inclination in another never shows both as met, unless its last orbit has
 *    both and is only not held long enough.
 * When it is met they describe the stretch that met it, even if the craft went elsewhere afterwards.
 */
import type { Line } from './goal-text';
import type { Objective, ReplayResult } from './mission-layer';
import { osculating, planeBasis } from './orbit-elements';
import { BODIES, bodyIndex } from './physics';
import { bandFromCenter, fromCenter } from './units';

type OrbitObjective = Extract<Objective, { kind: 'orbit' }>;
type Flown = Pick<ReplayResult, 'events' | 'burns' | 'finalT'>;

export interface OrbitPart {
  name: 'Height' | 'Inclination' | 'Held';
  target: string;
  /** Undefined while it is computed. */
  ok?: boolean;
  value?: Line;
}

export interface OrbitContext {
  /** Inclination (deg) of the orbit through a state relative to the body, to its equator at t (status.ts inclinationAt); NaN: unknown. */
  inclinationAt(body: string, t: number, rel: readonly number[]): number;
  bodyName(id: string): string;
  /** Cutoff of the flight's last burn, absolute s (-Infinity: none). */
  lastCutoff: number;
  /** The revolutions held, in words (goal-text.ts heldLine). */
  held(r: { ok: boolean; at?: number; detail: string }): Line;
}

/** How far outside a band, in words; '' inside it. */
function out(x: number, [lo, hi]: readonly [number, number]): string {
  const d = x < lo ? lo - x : x > hi ? x - hi : 0;
  if (!(d > 0)) return '';
  const km = Math.round(d / 1000);
  return `${km < 1 ? 'less than 1' : km.toLocaleString('en-US')} km too ${x < lo ? 'low' : 'high'}`;
}

const inBand = (x: number, b: readonly [number, number]) => x >= b[0] && x <= b[1];
const apsidesOf = (o: OrbitObjective, flight: Flown) => flight.events.filter((e) => e.body === o.body && (e.kind === 'periapsis' || e.kind === 'apoapsis'));
const incAt = (o: OrbitObjective, e: { t: number; rel: readonly number[] }, ctx: Pick<OrbitContext, 'inclinationAt'>): number =>
  o.reference === 'frame' ? osculating(1, e.rel, planeBasis([0, 0, 1])).incDeg : ctx.inclinationAt(o.body, e.t, e.rel);
const incOk = (o: OrbitObjective, x: number): boolean => !o.inclination || !Number.isFinite(x) || inBand(x, o.inclination);

/** The stretch that meets the objective by time `at`: when it begins (absolute s) and one revolution of it, s; null when it can't be told. */
export function stretchOf(o: OrbitObjective, at: number, flight: Flown, ctx: Pick<OrbitContext, 'inclinationAt'>): { start: number; period: number } | null {
  const ext = apsidesOf(o, flight).filter((e) => e.t <= at + 1e-6);
  let i = ext.length;
  while (i > 0 && inBand(ext[i - 1].distance, ext[i - 1].kind === 'periapsis' ? o.periapsis : o.apoapsis) && incOk(o, incAt(o, ext[i - 1], ctx))) i--;
  const held = ext.slice(i);
  const pe = held.find((e) => e.kind === 'periapsis'), ap = held.find((e) => e.kind === 'apoapsis');
  if (!pe || !ap) return null;
  return { start: held[0].t, period: 2 * Math.PI * Math.sqrt(((pe.distance + ap.distance) / 2) ** 3 / (BODIES[bodyIndex(o.body)]?.gm ?? NaN)) };
}

/**
 * From when on (absolute s) the craft's own orbit has the height, and the inclination, and keeps it to the end of the hold (or of the
 * flight, when it is not held long enough); Infinity: never. For a flight whose last burn ends at `lastCutoff`: before it, never.
 */
export function settledFrom(o: OrbitObjective, r: { ok: boolean; at?: number }, flight: Flown, ctx: Pick<OrbitContext, 'inclinationAt' | 'lastCutoff'>): { height: number; inclination: number } {
  const until = r.ok && r.at !== undefined ? r.at + 1e-6 : Infinity;
  const ext = apsidesOf(o, flight).filter((e) => e.t > ctx.lastCutoff && e.t <= until);
  // Met at the hold's last point, before the last burn: the goal was over by then.
  if (r.ok && !ext.length) return { height: ctx.lastCutoff, inclination: ctx.lastCutoff };
  const from = (ok: (e: (typeof ext)[number]) => boolean): number => {
    let i = ext.length;
    while (i > 0 && ok(ext[i - 1])) i--;
    const first = ext[i];
    if (!first) return Infinity;
    if (i > 0) return first.t;
    // In it from the start: since the cutoff, if that is the orbit the craft was in then (not one it only gets to later).
    const x = osculating(BODIES[bodyIndex(o.body)]?.gm ?? NaN, first.rel, planeBasis([0, 0, 1]));
    return x.bound ? Math.max(ctx.lastCutoff, first.t - 2 * Math.PI * Math.sqrt(((x.rp + x.ra) / 2) ** 3 / BODIES[bodyIndex(o.body)].gm)) : Infinity;
  };
  return { height: from((e) => inBand(e.distance, e.kind === 'periapsis' ? o.periapsis : o.apoapsis)), inclination: from((e) => incOk(o, incAt(o, e, ctx))) };
}

export function orbitParts(o: OrbitObjective, r: { ok: boolean; at?: number; detail: string } | undefined, flight: Flown | null, ctx: OrbitContext): OrbitPart[] {
  const band = (b: readonly [number, number]) => bandFromCenter(b[0], b[1], o.body);
  const same = o.periapsis[0] === o.apoapsis[0] && o.periapsis[1] === o.apoapsis[1];
  const height: OrbitPart = { name: 'Height', target: same ? band(o.periapsis) : `periapsis ${band(o.periapsis)}, apoapsis ${band(o.apoapsis)}` };
  const inc: OrbitPart | null = o.inclination ? { name: 'Inclination', target: `${o.inclination[0]}–${o.inclination[1]}°` } : null;
  const held: OrbitPart = { name: 'Held', target: `${o.revolutions} revolutions` };
  const parts = inc ? [height, inc, held] : [height, held];
  if (!r || !flight) return parts;

  const apsides = apsidesOf(o, flight);
  const ext = apsides.filter((e) => (r.ok && r.at !== undefined ? e.t <= r.at + 1e-6 : e.t > ctx.lastCutoff));
  const last = ext.at(-1);
  const gm = BODIES[bodyIndex(o.body)]?.gm ?? NaN;
  const orbit = last && osculating(gm, last.rel, planeBasis([0, 0, 1]));

  if (!last || !orbit || !(orbit.bound || r.ok)) {
    const name = ctx.bodyName(o.body);
    // (Every body has a closest point on every orbit of another: only a closed one is an orbit around it.)
    const why = last ? `not in orbit around ${name}` : apsides.length ? 'the flight ends before the new orbit’s first high or low point' : `never in orbit around ${name}`;
    height.ok = false;
    height.value = why;
    if (inc) Object.assign(inc, { ok: false, value: '—' });
  } else {
    // One of the two may not have come since the last burn: from the orbit at the other.
    const pe = ext.filter((e) => e.kind === 'periapsis').at(-1), ap = ext.filter((e) => e.kind === 'apoapsis').at(-1);
    const rp = pe?.distance ?? orbit.rp, ra = ap?.distance ?? orbit.ra;
    height.ok = r.ok || (inBand(rp, o.periapsis) && inBand(ra, o.apoapsis));
    const say = (what: string, x: number, b: readonly [number, number]) => { const d = height.ok ? '' : out(x, b); return `${what} ${fromCenter(x, o.body)}${d ? ` (${d})` : ''}`; };
    height.value = `${say('periapsis', rp, o.periapsis)}, ${say('apoapsis', ra, o.apoapsis)}`;
    if (inc) {
      const is = [pe, ap].filter((e) => !!e).map((e) => incAt(o, e, ctx));
      const off = is.find((x) => !incOk(o, x));
      const x = off ?? is.at(-1)!;
      inc.ok = r.ok || off === undefined;
      const [lo, hi] = o.inclination!;
      const d = x < lo ? lo - x : x - hi;
      inc.value = !Number.isFinite(x) ? '—' : `${x.toFixed(2)}°${inc.ok ? '' : ` (${d < 0.01 ? 'less than 0.01' : d.toFixed(2)}° too ${x < lo ? 'low' : 'high'})`}`;
    }
  }

  held.ok = r.ok;
  held.value = ctx.held(r);
  return parts;
}
