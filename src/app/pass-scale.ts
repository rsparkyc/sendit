/**
 * What counts as a pass of a body, and as the same pass at another time. Set for the planets, and smaller for a body whose own
 * orbit is: moons come round in days, and a ship about their planet is never far from them (#310, #351).
 */
import { systemOf, type SystemMember } from '../planning/system';
import { BODY_DATA } from './physics';

const DAY = 86400;
/** Farther than this at closest (m) a planet is not passed. */
const COMES_BY = 2e9;
/** Two passes of one planet closer than this in time are the same pass, planned again. */
const SAME_PASS = 40 * DAY;

/** The body's orbit; null for the one everything goes around, and for one on no closed orbit. */
function orbitOf(id: string): SystemMember | null {
  const b = BODY_DATA.find((x) => x.id === id);
  return (b && systemOf(BODY_DATA, b.parent).members.find((m) => m.id === id)) ?? null;
}

/** The body's mean speed about its center, m/s; null for one on no closed orbit. */
export function orbitSpeed(id: string): number | null {
  const m = orbitOf(id);
  return m && (2 * Math.PI * m.a) / m.period;
}

/** Time (s) in which the body's own velocity turns by a thousandth: Venus 52 min, Io 24 s. A pass this early or late is worth saying so. */
export const noticedTime = (id: string): number => (orbitOf(id)?.period ?? 365 * DAY) / (2000 * Math.PI);

const scales = new Map<string, { by: number; same: number }>();
function scaleOf(id: string): { by: number; same: number } {
  let s = scales.get(id);
  if (!s) {
    const m = orbitOf(id);
    // (A tenth of its orbit; the Moon's sphere of influence reaches farther than that.)
    scales.set(id, (s = m ? { by: Math.min(COMES_BY, Math.max(0.1 * m.a, m.soi)), same: Math.min(SAME_PASS, m.period / 2) } : { by: COMES_BY, same: SAME_PASS }));
  }
  return s;
}

/** The farthest (m from its center) a ship is at closest and still comes by the body. */
export const comesBy = (id: string): number => scaleOf(id).by;

/** How far apart in time (s) two passes of the body are the same pass, planned again: no more than half its way around. */
export const samePass = (id: string): number => scaleOf(id).same;
