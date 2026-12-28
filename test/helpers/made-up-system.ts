/**
 * A made-up system for tests: the star Kessa, three planets, and two moons of the middle one, on two-body orbits. Names,
 * masses and distances are nobody's, so whatever works here knows no body by name (issue #310).
 */
import type { BodyData } from '../../src/physics/solar-system';
import type { Ephemeris } from '../../src/physics/types';
import type { PlanningBody } from '../../src/planning/bodies';
import { keplerPropagate, type Vec3 } from '../../src/planning/kepler';
import { pairMu } from '../../src/planning/system';

const DEG = Math.PI / 180;

export interface Made { id: string; name: string; parent?: string; gm: number; radius: number; a?: number; e?: number; inc?: number; node?: number; at?: number; atmosphere?: number }

/** Bodies on ellipses: mean distance a (m), eccentricity, inclination to the ICRF equator, node, and angle from periapsis at J2000, degrees. Parents first. */
export function madeUp(list: readonly Made[]): PlanningBody[] {
  const out: PlanningBody[] = [];
  const root = list[0];
  for (const m of list) {
    let state = [0, 0, 0, 0, 0, 0];
    if (m.a) {
      const parent = out.find((b) => b.id === (m.parent ?? root.id))!;
      const mu = pairMu(parent.gm, m.gm);
      const [e, i, O, f] = [m.e ?? 0, (m.inc ?? 0) * DEG, (m.node ?? 0) * DEG, (m.at ?? 0) * DEG];
      const p = m.a * (1 - e * e);
      const r = p / (1 + e * Math.cos(f));
      const k = Math.sqrt(mu / p);
      const turn = (x: number, y: number) => [Math.cos(O) * x - Math.sin(O) * Math.cos(i) * y, Math.sin(O) * x + Math.cos(O) * Math.cos(i) * y, Math.sin(i) * y];
      state = [...turn(r * Math.cos(f), r * Math.sin(f)), ...turn(-k * Math.sin(f), k * (e + Math.cos(f)))].map((v, q) => v + parent.state[q]);
    }
    const { id, name, parent, gm, radius, atmosphere } = m;
    out.push({ id, name, gm, radius, referenceRadius: radius, state, ...(parent ? { parent } : {}), ...(atmosphere === undefined ? {} : { atmosphere }) } as PlanningBody);
  }
  return out;
}

/** Each body on its ellipse about its parent. */
export function twoBody(bodies: readonly BodyData[]): Ephemeris {
  const root = bodies.findIndex((b) => !b.parent);
  const up = bodies.map((b, i) => (i === root ? -1 : b.parent ? bodies.findIndex((q) => q.id === b.parent) : root));
  const from = bodies.map((b, i) => (up[i] < 0 ? null : b.state.map((v, k) => v - bodies[up[i]].state[k])));
  const state = (i: number, t: number): number[] => {
    if (up[i] < 0) return [...bodies[i].state];
    const s = from[i]!;
    const p = keplerPropagate(s.slice(0, 3) as Vec3, s.slice(3, 6) as Vec3, t, pairMu(bodies[up[i]].gm, bodies[i].gm));
    return [...p.r, ...p.v].map((v, k) => v + state(up[i], t)[k]);
  };
  return {
    count: bodies.length,
    gm: Float64Array.from(bodies.map((b) => b.gm)),
    positions: (t, out) => bodies.forEach((_, i) => out.set(state(i, t).slice(0, 3), 3 * i)),
    bodyState: (i, t, out) => out.set(state(i, t)),
  } as Ephemeris;
}

/** A star of 0.6 suns; a rocky planet; a giant with two large moons; an ice giant farther out. */
export const KESSA: readonly Made[] = [
  { id: 'kessa', name: 'Kessa', gm: 8e19, radius: 4.2e8 },
  { id: 'aro', name: 'Aro', gm: 6e14, radius: 7e6, a: 0.5e11, e: 0.02, inc: 21, node: 10, at: 40, atmosphere: 180e3 },
  { id: 'brenn', name: 'Brenn', gm: 4e16, radius: 5e7, a: 1.6e11, e: 0.04, inc: 22, node: 12, at: 200 },
  { id: 'cald', name: 'Cald', gm: 5e15, radius: 2.2e7, a: 4.4e11, e: 0.01, inc: 20, node: 14, at: 300 },
  { id: 'tavi', name: 'Tavi', parent: 'brenn', gm: 5e12, radius: 2.1e6, a: 6e8, e: 0.004, inc: 30, node: 50, at: 10 },
  { id: 'ulme', name: 'Ulme', parent: 'brenn', gm: 9e12, radius: 2.6e6, a: 1.1e9, e: 0.002, inc: 30.4, node: 51, at: 130 },
];
