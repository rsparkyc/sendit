/**
 * A tour of a planet's moons that was flown into the plan (moon-editor.ts, #310), kept beside the plan like the names of its
 * burns: undone and redone with it and saved in the browser, so that it can be opened again and changed. Never part of the plan,
 * nor of a link to it. Its stops know their burns by index in the plan, which follow every edit; one whose burns are all gone is none.
 */
import type { MoonAsk, MoonFlyAnswer, MoonGoalAsked, MoonStop, MoonTour } from './moon-types';
import type { MissionPlan, PlanBurn } from './mission-layer';
import { followBurn } from './nodes';
import { BODIES, BODY_DATA } from './physics';

const DAY = 86400;
const nameOf = (id: string): string => BODIES.find((b) => b.id === id)?.name ?? id;

export interface KeptTour {
  body: string;
  goal: MoonGoalAsked;
  /** Longest time asked for, days. */
  longest: number;
  /** What was asked, with the arrival as flown, and the tour as it was before it was flown. */
  ask: MoonAsk;
  alone: { dv: number; days: number } | null;
  found: MoonTour;
  flown: Omit<MoonFlyAnswer, 'plan'>;
}

/** Burns of the plan that belong to it, by the stop they are for. */
export const burnsAt = (z: MoonStop): number[] => z.burns.flatMap((b) => (b.index === null ? [] : [b.index]));
/** The stop each of the plan's burns is for. */
export const stopOfBurn = (t: KeptTour | null): Map<number, number> => new Map((t?.flown.stops ?? []).flatMap((z, k) => burnsAt(z).map((i) => [i, k] as [number, number])));

/** The burn that stands for all of them on the map: the capture, at the planet (the first may be an aim made long before). */
export function markOf(t: KeptTour | null): number | null {
  const all = (t?.flown.stops ?? []).flatMap((z) => z.burns).filter((b) => b.index !== null);
  return (all.find((b) => b.kind === 'capture') ?? all[0])?.index ?? null;
}

/** What its burns ask for in all, for the one line it takes in the burn list: "Jupiter by its moons: 46 burns". */
export function tourLine(t: KeptTour, burns: number): string {
  return `${nameOf(t.body)} by its moons: ${burns} ${burns === 1 ? 'burn' : 'burns'}`;
}

/** What a stop is called in a list. */
export function stopName(center: string, z: MoonStop, k: number): string {
  return z.kind === 'pass' ? `${k}. ${nameOf(z.body)}` : z.kind === 'capture' ? 'Capture' : z.body === center ? 'Last orbit' : `Orbit ${nameOf(z.body)}`;
}

/** A pass of the flight as planned that the tour does not have: it happens to come by a moon there. */
export function byChance(t: KeptTour | null, p: { body: string; t: number }): boolean {
  if (!t || BODY_DATA.find((b) => b.id === p.body)?.parent !== t.body) return false;
  return !t.flown.stops.some((z) => z.body === p.body && Math.abs(z.t - p.t) < 0.25 * DAY);
}

/** The tour once the plan's burns are others. */
export function followTour(t: KeptTour | null, before: readonly PlanBurn[], after: readonly PlanBurn[]): KeptTour | null {
  if (!t || before === after) return t;
  let same = true;
  let any = false;
  const stops = t.flown.stops.map((z) => ({ ...z, burns: z.burns.map((b) => {
    if (b.index === null) return b;
    // (Most edits leave the others as the same objects.)
    const at = after[b.index] === before[b.index] ? b.index : followBurn(before, after, b.index);
    if (at !== null) any = true;
    if (at === b.index) return b;
    same = false;
    return { ...b, index: at };
  }) }));
  return !any ? null : same ? t : { ...t, flown: { ...t.flown, stops } };
}

/** A tour as it was before it was saved: what is not known yet, or has no limit, is not a number JSON can say, and comes back as null. */
export function revived(t: MoonTour): MoonTour {
  const c = t.capture;
  return {
    ...t, stops: stopsRevived(t.stops),
    capture: { ...c, tour: { ...c.tour, legs: c.tour.legs.map((l) => ({ ...l, tBurn: l.tBurn ?? NaN })), last: c.tour.last && { ...c.tour.last, rp: c.tour.last.rp ?? Infinity } } },
  };
}
const stopsRevived = (stops: readonly MoonStop[]): MoonStop[] => stops.map((z) => ({ ...z, altitude: z.altitude ?? NaN }));

/** A saved one, or null when it does not fit the plan. */
export function cleanTour(raw: unknown, plan: Pick<MissionPlan, 'burns'>): KeptTour | null {
  const t = raw as KeptTour | null | undefined;
  if (!t || typeof t !== 'object' || typeof t.body !== 'string' || !t.goal || !t.ask || !Number.isFinite(t.longest)) return null;
  if (!Array.isArray(t.found?.stops) || !Array.isArray(t.found.capture?.tour?.legs) || !Array.isArray(t.flown?.stops) || !t.flown.totals) return null;
  const all = [...stopOfBurn(t).keys()];
  return all.length && all.every((i) => Number.isInteger(i) && i >= 0 && i < plan.burns.length) ? { ...t, found: revived(t.found), flown: { ...t.flown, stops: stopsRevived(t.flown.stops) } } : null;
}
