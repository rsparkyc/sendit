/**
 * The passes the player has planned (issue #207): which body, how high and on which side, and when. The planning aids
 * note them, so a correction knows where the flight was meant to go without asking again. Pure.
 *
 * Like burn names (node-names.ts) they live OUTSIDE the plan, beside it in storage (`aims`) and links (`&a=`): nothing
 * here enters the plan's encoding, its replay or the leaderboard. Anything unusable is no aim.
 */
import { lowestPass } from './lowest-pass';
import type { MissionDefinition, Objective } from './mission-layer';
import { BODIES } from './physics';

export interface Aim {
  body: string;
  /** Closest-approach altitude asked for, m. */
  altitude: number;
  /** Side (transfer.ts PassSide); null: whichever the flight is on. */
  theta: number | null;
  /** When the pass is planned, s TDB. */
  t: number;
}

const MAX_AIMS = 20;
const DAY = 86400;
/** Two passes of one body closer than this in time are the same pass, planned again. */
export const SAME_PASS = 40 * DAY;

function cleanAim(x: unknown): Aim | null {
  const a = x as Partial<Aim> | null;
  if (!a || typeof a !== 'object' || typeof a.body !== 'string' || !BODIES.some((b) => b.id === a.body)) return null;
  if (!Number.isFinite(a.altitude) || !(a.altitude! >= 0 && a.altitude! < 1e12) || !Number.isFinite(a.t)) return null;
  const theta = typeof a.theta === 'number' && Number.isFinite(a.theta) ? (a.theta >= 0 && a.theta < 360 ? a.theta : ((a.theta % 360) + 360) % 360) : null;
  return { body: a.body, altitude: a.altitude!, theta, t: a.t! };
}

export function cleanAims(x: unknown): Aim[] {
  if (!Array.isArray(x)) return [];
  return x.slice(0, MAX_AIMS).flatMap((a) => cleanAim(a) ?? []).sort((a, b) => a.t - b.t);
}

/** With one more aim, in place of the same pass planned before. */
export function withAim(aims: readonly Aim[], aim: Aim): readonly Aim[] {
  const clean = cleanAim(aim);
  if (!clean) return aims;
  return [...aims.filter((a) => a.body !== aim.body || Math.abs(a.t - aim.t) > SAME_PASS), clean].sort((a, b) => a.t - b.t).slice(-MAX_AIMS);
}

/** The passes still ahead of t, in order. */
export const aimsAhead = (aims: readonly Aim[], t: number): Aim[] => aims.filter((a) => a.t > t);

/** The altitude to suggest at a body: inside what the mission asks for there, else `fallback`. */
export function suggestedAltitude(def: MissionDefinition | null | undefined, body: string, fallback = Math.max(500e3, lowestPass(body))): number {
  const flat = (o: Objective): Objective[] => (o.kind === 'sequence' ? o.steps.flatMap(flat) : [o]);
  const R = BODIES.find((b) => b.id === body)?.refRadius ?? 0;
  for (const o of (def?.objectives ?? []).flatMap(flat)) {
    if (!('body' in o) || o.body !== body) continue;
    const band = o.kind === 'flyby' ? [o.minAltitude ?? 0, o.maxAltitude ?? Infinity] : o.kind === 'orbit' && o.periapsis ? [o.periapsis[0] - R, o.periapsis[1] - R] : null;
    if (!band) continue;
    const lo = Math.max(band[0], 100e3);
    // Well clear of the low edge, where a miss hits the body, and no higher than a pass that still turns.
    const want = o.kind === 'orbit' ? (band[0] + band[1]) / 2 : Math.min(Math.sqrt(lo * Math.max(lo, Math.min(band[1], 100 * lo))), band[1]);
    return Math.round(want / 10e3) * 10e3;
  }
  return fallback;
}

export function encodeAims(aims: readonly Aim[]): string | null {
  const a = cleanAims(aims);
  return a.length ? JSON.stringify(a.map((x) => [x.body, Math.round(x.altitude), x.theta === null ? null : Math.round(x.theta * 100) / 100, Math.round(x.t)])) : null;
}

/** Decode `a=`; a link without it (any older one) has no aims. */
export function decodeAims(text: string | null): Aim[] {
  if (!text) return [];
  try {
    const v: unknown = JSON.parse(text);
    return Array.isArray(v) ? cleanAims(v.map((x) => (Array.isArray(x) ? { body: x[0], altitude: x[1], theta: x[2], t: x[3] } : null))) : [];
  } catch {
    return [];
  }
}
