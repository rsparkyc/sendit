/** Where a virtual orbit is made: a body and what is around it then, for the first orbit and for the presets (virtual-orbit.ts, virtual-presets.ts). */
import { ATMOSPHERE_HEIGHT } from '../mission/world';
import { deriveMeta } from './body-meta';
import { azimuthForInclination, launchPlane, launchSite, type MissionPlan } from './mission-layer';
import { launchOf } from './missions';
import { ECLIPTIC_POLE, planeBasis, type V3 } from './orbit-elements';
import { bodyOrientation } from './orientation';
import { BODIES, bodyIndex } from './physics';
import type { BodyStates } from './target';
import { startOrbit } from './target-now';
import { overGround, type OverGround } from './over-ground';
import { motionOf, steadyOrbit, type Place } from './virtual-orbit';
import { sunBodies, sunOver } from './sun-frame';
import type { Moon, PresetPlace } from './virtual-presets';
import type { Room } from './virtual-slots';

const meta = deriveMeta(BODIES);
const DEG = Math.PI / 180;
const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

export interface PlaceWorld {
  plan: MissionPlan;
  /** The time cursor, s. */
  t: number;
  /** The craft's state then, ICRF barycentric, and the body it is around; null: no flight there. */
  craft: { state: ArrayLike<number>; about: number } | null;
  bodies: BodyStates;
  /** The farthest an orbit about body i goes, m. */
  reach(i: number): number;
}

/** The body a new virtual orbit is around: the craft's at the cursor, else the one the flight starts at; not a moon without ordinary orbits (no-orbits.ts), but its planet. */
export function placeBody(w: PlaceWorld): number {
  const i = w.craft?.about ?? bodyIndex(startOrbit(w.plan).about.id);
  return w.reach(i) > 0 || meta[i].parent < 0 ? i : meta[i].parent;
}

/** The body's pole at t and its turning, rad/s; and its prime meridian's direction. */
export function spinOf(i: number, t: number): { pole: V3; spin: number; meridian: V3 | null } {
  const M = new Float64Array(9), spin = bodyOrientation(i, t, M);
  // (The basis' own copy of it, so that angles in planeBasis(pole) are the same everywhere.)
  if (!Number.isFinite(spin)) return { pole: planeBasis(BODIES[i].pole ?? ECLIPTIC_POLE).z, spin: 0, meridian: null };
  return { pole: planeBasis([M[2], M[5], M[8]]).z, spin, meridian: [M[0], M[3], M[6]] };
}

/** The orbit a craft with this state about body i keeps to on average (virtual-orbit.ts steadyOrbit), against the ground; null: none closed, or no ground. */
export function groundOf(i: number, rel: readonly number[], t: number): OverGround | null {
  const { pole, spin, meridian } = spinOf(i, t), o = spin ? steadyOrbit(BODIES[i].id, pullOf(i), pole, rel, t) : null;
  return o && overGround(motionOf(o, pullOf(i)), t, { pole, spin, meridian });
}

/** For the first orbit. */
export function firstPlace(w: PlaceWorld): Place {
  const i = placeBody(w), b = BODIES[i], start = startOrbit(w.plan);
  return { ...pullOf(i), body: b.id, radius: b.refRadius, reach: w.reach(i), pole: spinOf(i, w.t).pole, t: w.t, craft: craftAbout(w, i), normal: start.about.id === b.id && start.normal ? Array.from(start.normal) : null };
}
const pullOf = (i: number) => ({ gm: BODIES[i].gm, j2: BODIES[i].j2, j2Radius: BODIES[i].j2Radius });

function craftAbout(w: PlaceWorld, i: number): number[] | null {
  const p = new Float64Array(3), v = new Float64Array(3);
  if (w.craft?.about !== i || !w.bodies(w.t, [i], p, v)) return null;
  return [0, 1, 2, 3, 4, 5].map((k) => w.craft!.state[k] - (k < 3 ? p[k] : v[k - 3]));
}

const moonsOf = (i: number, reach: (k: number) => number): Moon[] =>
  BODIES.flatMap((m, k) => (meta[k].parent === i ? [{ a: Math.hypot(...[0, 1, 2].map((j) => m.state0[j] - BODIES[i].state0[j])), soi: reach(k) }] : []));

/** What an orbit about body i keeps clear of. */
export const roomOf = (i: number, reach: (k: number) => number): Room =>
  ({ radius: BODIES[i].refRadius, floor: BODIES[i].refRadius + (ATMOSPHERE_HEIGHT[BODIES[i].id] ?? 0), reach: reach(i), moons: moonsOf(i, reach) });

/** For the presets around body i: where the flight starts there when it starts there, else at the cursor. */
export function presetPlace(w: PlaceWorld, i: number): PresetPlace {
  const b = BODIES[i], start = startOrbit(w.plan), here = start.about.id === b.id, t = here ? start.t : w.t;
  const { pole, spin, meridian } = spinOf(i, t), B = planeBasis(pole);
  const angle = (v: ArrayLike<number>) => Math.atan2(dot(v, B.y), dot(v, B.x)) / DEG;
  const plane = (n: ArrayLike<number> | null) => n && { incDeg: Math.acos(Math.max(-1, Math.min(1, dot(n, B.z)))) / DEG, raanDeg: angle([B.z[1] * n[2] - B.z[2] * n[1], B.z[2] * n[0] - B.z[0] * n[2], B.z[0] * n[1] - B.z[1] * n[0]]) };
  const c = here ? null : craftAbout(w, i);
  const l = here ? launchOf(w.plan) : null;
  let site: ReturnType<typeof launchSite> | null = null;
  try {
    site = l && launchSite(l.site);
  } catch { /* an unknown site: the Launch window says so */ }
  const all = sunBodies(i), p = new Float64Array(3 * all.length), v = new Float64Array(3 * all.length);
  const seen = all.length > 0 && w.bodies(t, all, p, v);
  return {
    ...pullOf(i), body: b.id, radius: b.refRadius, air: ATMOSPHERE_HEIGHT[b.id] ?? 0, reach: w.reach(i), pole, t, spin,
    meridianDeg: meridian ? angle(meridian) : 0,
    sun: seen ? sunOver(i, pole, t, (q, k) => (k < 3 ? p[3 * all.indexOf(q) + k] : v[3 * all.indexOf(q) + k - 3])) : null,
    moons: moonsOf(i, w.reach),
    plane: plane(here ? start.normal as ArrayLike<number> | null : c && [c[1] * c[5] - c[2] * c[4], c[2] * c[3] - c[0] * c[5], c[0] * c[4] - c[1] * c[3]].map((x, _, h) => x / Math.hypot(h[0], h[1], h[2]))),
    node(incDeg) {
      const az = site && azimuthForInclination(site, incDeg);
      if (!az || !site || !l) return null;
      // Of the two ways, one the range allows; of two of those, the one nearer to where the launch goes now.
      const off = (x: number) => Math.abs(((x - l.azimuthDeg + 540) % 360) - 180);
      const south = az.southerlyAllowed !== az.northerlyAllowed ? az.southerlyAllowed : off(az.southerly) < off(az.northerly);
      return plane(launchPlane(site, l.time, south ? az.southerly : az.northerly).normal)!.raanDeg;
    },
    site: site && l ? { lonDeg: site.lonDeg, altitude: l.altitudeM } : null,
  };
}
