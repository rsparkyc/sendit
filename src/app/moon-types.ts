/**
 * What the page and the planner worker say to each other about a capture with the help of moons (#310): `moon-search` finds
 * tours, `moon-fly` turns one into burns in the plan (moon-job.ts). Plain data. Units: SI, times s TDB, altitudes above the
 * body's reference radius, m; delta-v m/s.
 */
import type { MissionPlan } from './mission-layer';
import type { MoonCapture } from './planning-layer';

/** An orbit by its altitudes. */
export interface Altitudes { periapsis: number; apoapsis: number }

export type MoonGoalAsked =
  /** An orbit about the planet. periapsis null: wherever the tour leaves it, which is cheaper. */
  | { kind: 'planet'; periapsis: number | null; apoapsis: number }
  | { kind: 'moon'; moon: string; periapsis: number; apoapsis: number }
  /** Just captured. (Searched for only: it takes no moon.) */
  | { kind: 'capture' };

/** What is looked for. The same for `moon-search` and the `moon-fly` after it. */
export interface MoonAsk {
  /** The planet: any body with moons. */
  body: string;
  /** When the flight comes closest to it, and the velocity far out before, relative to it (ICRF). With a plan, `moon-search` reads both from its flight. */
  t: number;
  vInf: [number, number, number];
  /** Lowest altitude over the planet at the capture; null: the lowest safe one. */
  altitude: number | null;
  goal: MoonGoalAsked;
  /** Longest time from the arrival to the goal, days. */
  longest: number;
  /** What a day counts for, m/s: a higher price finds shorter, dearer tours. Default 0.2. */
  price?: number;
  /** How wide it looks: 1 (a few seconds), 2 or 3 (each about three times as long). A wider one is never worse: it has the narrower ones in it. */
  effort?: 1 | 2 | 3;
}

/** The pass of a moon, or the burn at the planet or the last moon: one line of the list, one point on the map. */
export interface MoonStop {
  kind: 'capture' | 'pass' | 'goal';
  body: string;
  t: number;
  altitude: number;
  /** Speed relative to the body far out, m/s (null: a burn on an orbit about the planet). */
  vInf: number | null;
  /** The orbit about the planet it leads to (null: about a moon, or none). */
  after: Altitudes | null;
  /** The burns made for this stop: on the way to it (`aim`, `correction`), at it (`capture`, `goal`). `planned`: what the search had for it. Index: in the plan's burns, null when only searched for. */
  burns: { kind: 'aim' | 'correction' | 'capture' | 'goal'; index: number | null; t: number; dv: number; planned: number }[];
}

export interface MoonTour {
  stops: MoonStop[];
  /** All burns, and the days from the arrival. */
  dv: number;
  days: number;
  /** For `moon-fly`. */
  capture: MoonCapture;
}

export interface MoonSearchAnswer {
  ok: boolean;
  message: string;
  /** What was looked for, with the arrival as the flight has it. */
  ask: MoonAsk;
  /** The best first. */
  tours: MoonTour[];
  /** The same goal with burns alone; null: not within the time. */
  alone: { dv: number; days: number } | null;
}

export interface MoonTotals {
  /** The aim before the planet, the capture, what the search had planned at high points, corrections beyond that, and the goal's burn. */
  aim: number;
  capture: number;
  planned: number;
  corrections: number;
  goal: number;
  all: number;
  /** What the stage has left. */
  left: number;
}

export interface MoonFlyAnswer {
  /** The goal is reached, in the scoring replay, and lasts (`lasts.ok`). */
  ok: boolean;
  /** Why not, in plain words. */
  message: string;
  /** The plan with all burns that worked. */
  plan: MissionPlan;
  stops: MoonStop[];
  totals: MoonTotals;
  days: number;
  /** The orbit it ends in, as the replay flies its first turn; null: none. */
  orbit: Altitudes | null;
  /** What was asked for, when that would not last and another orbit was chosen. */
  instead: Altitudes | null;
  /** The orbit flown on in the replay for `days`: how low and high it goes, and whether it stays clear of the ground all that time. */
  lasts: { ok: boolean; days: number; lowest: number; highest: number } | null;
}

/** Sent while `moon-fly` works: the stops so far. */
export interface MoonProgress { stops: MoonStop[]; days: number; dv: number }
