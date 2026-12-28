/**
 * Several ships on one virtual orbit, and the orbit one launch drops them off from (#280). Pure, display only.
 *
 * The ships are on the same ellipse, evenly apart in time (mean anomaly; on a circle, in angle). The bulge turns one orbit
 * in one way, so they stay so. The orbit's own craft (`nuDeg`) is the ship in the targeted slot: to target another is to
 * put the craft there, and all that is about the craft is about that slot then. Slots are numbered in the order they go,
 * the last one first: slot 2 is ahead of slot 1.
 *
 * The phasing orbit is in the same plane and touches this one at its periapsis, with a period (N-1)/N or (N+1)/N of it.
 * Each time a carrier is back at that point another slot is there: the next one ahead on the inner orbit, the next behind
 * on the outer. The periapsis, as a change of speed does most there: it is the cheapest, and the lowest point of an outer
 * one stays where it is. (On a circle that is any point; it can be turned.)
 */
import { clearOfMoons, type Moon } from './virtual-presets';
import { driftOf, eccentric, motionOf, wrap360, type Motion, type VirtualOrbit } from './virtual-orbit';

const TAU = 2 * Math.PI, DEG = Math.PI / 180;

const mod = (x: number, m: number) => ((x % m) + m) % m;
export const shipsOf = (o: VirtualOrbit): number => o.ships ?? 1;
export const slotOf = (o: VirtualOrbit): number => o.slot ?? 1;

/** Mean anomaly of the orbit's craft at its epoch, rad. */
function meanOf(o: VirtualOrbit): number {
  const e = (o.ra - o.rp) / (o.ra + o.rp), h = (o.nuDeg * DEG) / 2;
  const E = 2 * Math.atan2(Math.sqrt(1 - e) * Math.sin(h), Math.sqrt(1 + e) * Math.cos(h));
  return E - e * Math.sin(E);
}

/** The same orbit, its craft farther on by this part of a revolution in time. */
export function ahead(o: VirtualOrbit, turns: number): VirtualOrbit {
  if (!turns) return o;
  const e = (o.ra - o.rp) / (o.ra + o.rp), E = eccentric(meanOf(o) + TAU * turns, e);
  return { ...o, nuDeg: wrap360((2 * Math.atan2(Math.sqrt(1 + e) * Math.sin(E / 2), Math.sqrt(1 - e) * Math.cos(E / 2))) / DEG) };
}

/** The orbit with the ship in slot k as its craft. */
export const inSlot = (o: VirtualOrbit, k: number): VirtualOrbit => ({ ...ahead(o, (k - slotOf(o)) / shipsOf(o)), ...(shipsOf(o) > 1 ? { slot: k } : {}) });

/** So many ships on it; the targeted one stays where it is. */
export function withShips(o: VirtualOrbit, n: number): VirtualOrbit {
  const { ships: _n, slot: _k, phase, ...one } = o;
  return n > 1 ? { ...one, ships: n, slot: Math.min(slotOf(o), n), ...(phase ? { phase } : {}) } : one;
}

/** Another orbit, with the ships, the slot and the phasing orbit there were on `was`; that starts from time t then. */
export function keepSet(o: VirtualOrbit, was: VirtualOrbit | null, t: number): VirtualOrbit {
  if (!was?.ships) return o;
  return { ...o, ships: was.ships, slot: slotOf(was), ...(was.phase ? { phase: { ...was.phase, from: t } } : {}) };
}

/** What an orbit about a body has to keep clear of, m: the top of its air (or its surface), the end of its sphere of influence, its moons. */
export interface Room { floor: number; radius: number; reach: number; moons: readonly Moon[] }

export interface Phasing {
  /** Inside the orbit (a shorter period) or outside. */
  way: 'in' | 'out';
  /** Its carrier's motion: at the touching point at `first`, then every `period`. */
  motion: Motion;
  first: number;
  /** The slot there then, and the slots in the order they are met. */
  order: number[];
  /** What a ship changes its speed by there to be in its slot, m/s. */
  dv: number;
  /** By how much the bulge has turned the two planes apart by the last drop, degrees. */
  apartDeg: number;
}
/** Why there is none. `at`: how far from the center it would go, m. */
export interface NoPhasing { way: 'in' | 'out'; why: 'surface' | 'air' | 'sphere' | 'moon'; at: number }

/** The phasing orbit of a set, the first drop at `from` or as soon after it as a slot is at the touching point. */
export function phasingOf(m: Motion, way: 'in' | 'out', from: number, room: Room): Phasing | NoPhasing {
  const o = m.orbit, N = shipsOf(o), n = TAU / m.period, share = (way === 'in' ? N - 1 : N + 1) / N;
  const ci = Math.cos(o.incDeg * DEG), e = m.e;
  // How much sooner the mean anomaly goes than the angle, at the periapsis.
  const pace = Math.sqrt((1 - e) ** 3 / (1 + e));
  // The bulge turns the two orbits at different rates, so the touching point moves along the slots' orbit from one time to
  // the next. The period is the one that brings the slot to where the touching point is by then.
  const shape = (a: number) => { const other = 2 * a - o.rp; return { rp: Math.min(other, o.rp), ra: Math.max(other, o.rp), incDeg: o.incDeg }; };
  let a = m.a * Math.cbrt(share ** 2);
  for (let k = 0; k < 30; k++) {
    const d = driftOf(shape(a), m.of), along = d.peri - m.drift.peri + ci * (d.node - m.drift.node);
    a = Math.cbrt(m.of.gm / ((n - pace * along) / share - d.mean) ** 2);
  }
  const s = shape(a), no = (why: NoPhasing['why'], at: number): NoPhasing => ({ way, why, at });
  if (s.rp <= room.radius) return no('surface', s.rp);
  if (s.rp <= room.floor) return no('air', s.rp);
  if (s.ra >= room.reach) return no('sphere', s.ra);
  if (!clearOfMoons(room.moons, s.rp, s.ra)) return no('moon', s.ra);
  // The slots pass the periapsis one after the other, every period / N.
  const at = meanOf(o) + n * (from - o.epoch), wait = mod(-at, TAU / N), first = from + wait / n;
  const lead = Math.round(mod(-at - wait, TAU) / (TAU / N)), step = way === 'in' ? 1 : -1;
  const order = Array.from({ length: N }, (_, k) => mod(slotOf(o) - 1 + lead + step * k, N) + 1);
  const dt = (first - o.epoch) / DEG, low = 2 * a - o.rp >= o.rp;
  const orbit: VirtualOrbit = {
    body: o.body, pole: o.pole, ...s, epoch: first, raanDeg: wrap360(o.raanDeg + m.drift.node * dt),
    argPeDeg: wrap360(o.argPeDeg + m.drift.peri * dt + (low ? 0 : 180)), nuDeg: low ? 0 : 180,
  };
  const speed = (x: number) => Math.sqrt(m.of.gm * (2 / o.rp - 1 / x));
  const motion = motionOf(orbit, m.of);
  const apartDeg = (Math.abs(motion.drift.node - m.drift.node) * Math.sin(o.incDeg * DEG) * (N - 1) * motion.period) / DEG;
  return { way, motion, first, order, dv: Math.abs(speed(m.a) - speed(a)), apartDeg };
}
export const isPhasing = (x: Phasing | NoPhasing | null): x is Phasing => !!x && 'motion' in x;
