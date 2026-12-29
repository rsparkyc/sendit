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
  /** An orbit about the planet. periapsis null: the cheapest one no higher than `apoapsis` that keeps clear of every moon's orbit. */
  | { kind: 'planet'; periapsis: number | null; apoapsis: number }
  | { kind: 'moon'; moon: string; periapsis: number; apoapsis: number }
  /** Just captured. (Searched for only: it takes no moon.) */
  | { kind: 'capture' };

/** A pass the player has chosen. What is left out is free. */
export interface MoonChoice {
  moon: string;
  /** When: near this time (the nearest pass is taken, within half the moon's period), or within this window. */
  t?: number | [number, number];
  /** Pass no lower than this. (Exactly how high follows from where the ship is to go next.) */
  altitude?: number;
  /** For a return to the moon passed before: after m of its periods and n revolutions of the ship. */
  resonance?: { m: number; n: number };
}

/** A choice that could not be kept. The search went on without it, or, when the moon itself is out of reach, ended the chosen part there. */
export interface MoonRefusal {
  /** In MoonAsk.stops. */
  stop: number;
  why:
    /** No such moon, or too small to be of use. */
    | 'no-moon'
    /** No orbit the pass before can leave crosses this moon's orbit with the moon there. */
    | 'out-of-reach'
    /** Reached, but not then: `nearest` is. */
    | 'date'
    /** Only by a lower pass: `highest` is the most there is. */
    | 'altitude'
    /** No return after that many periods and revolutions. */
    | 'resonance'
    /** Not before the longest time is over. */
    | 'time';
  nearest?: number;
  highest?: number;
}

/** What is looked for. The same for `moon-search` and the `moon-fly` after it. */
export interface MoonAsk {
  /** The planet: any body with moons. */
  body: string;
  /** When the flight comes closest to it, and the velocity far out before, relative to it (ICRF). With a plan, `moon-search` reads both from its flight. */
  t: number;
  vInf: [number, number, number];
  /** Read from the plan with them: where the flight goes by the planet as it is, and from how far off it is to be aimed (MoonCaptureInput.aim). Hand it back as it is. */
  aim?: { B: [number, number, number]; far: number };
  /** Lowest altitude over the planet at the capture; null: the lowest safe one. */
  altitude: number | null;
  goal: MoonGoalAsked;
  /** Longest time from the arrival to the goal, days. */
  longest: number;
  /** What a day counts for, m/s: a higher price finds shorter, dearer tours. Default 0.2. */
  price?: number;
  /** How wide it looks: 1 (a few seconds), 2 or 3 (each about three times as long). A wider one is never worse: it has the narrower ones in it. */
  effort?: 1 | 2 | 3;
  /** The first passes, as the player wants them; the search finds the rest. */
  stops?: MoonChoice[];
  /** Only these passes, no more: the tour ends with the last of them, in orbit there when it is the goal's moon; else nothing is done for the goal. */
  only?: boolean;
}

/** What a picture of a pass takes: all relative to the moon, ICRF. */
export interface MoonPass {
  /** Velocity far before and far after, m/s; their sizes are the same but for what the planet does meanwhile. */
  before: [number, number, number];
  after: [number, number, number];
  /** From the moon's center to the closest approach: its direction (unit), and the moon's own velocity about the planet, m/s. */
  lowest: [number, number, number];
  moon: [number, number, number];
  /** How far the way is turned, rad, and which way round: the angle of `after` about the moon's velocity, from the plane of its orbit, rad. */
  turn: number;
  crank: number;
  /** Passing ahead of the moon takes speed off the ship, behind it adds some. */
  side: 'ahead' | 'behind';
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
  /** Null: not a pass, or how it is left is still open (the last of the chosen ones). */
  pass: MoonPass | null;
  /** The player's choice, not the search's. */
  chosen: boolean;
  /** The burns made for this stop: on the way to it (`aim`, `correction`), at it (`capture`, `goal`). `planned`: what the search had for it. Index: in the plan's burns, null when only searched for. `t`: its ignition (searched for: when it is made, all at once). */
  burns: { kind: 'aim' | 'correction' | 'capture' | 'goal'; index: number | null; t: number; dv: number; planned: number }[];
}

export interface MoonTour {
  stops: MoonStop[];
  /** All burns as planned; what corrections should take on top of them, from tours flown (show the sum as what it takes); and the days from the arrival. */
  dv: number;
  corrections: number;
  /** What this ship adds, where the plan was given: the aim on the way in, and what is lost in a capture burn as long as its engine needs. */
  losses: number;
  /**
   * What flying it should take in all, from least to most: dv, corrections and losses, and as much more as tours flown have taken
   * (moon-job.ts GROWTH). Show this rather than dv.
   */
  likely: [number, number];
  days: number;
  /** For `moon-fly` and `moon-next`, and MoonSearch.from. Hand it back as it is. */
  capture: MoonCapture;
}

/** A pass that can come next. */
export interface MoonNext {
  body: string;
  t: number;
  vInf: number;
  /** After the pass before, days. For a return to the same moon its periods and the ship's revolutions, when both are whole. */
  days: number;
  resonance: { m: number; n: number } | null;
  /** How high the pass before has to be for it. (At the planet: the altitude of the capture.) */
  altitude: number;
  /** The burn on the way there, or the capture burn, m/s. */
  dv: number;
  /** The orbit the ship comes on, and the smallest and largest that this pass could leave it on. */
  on: Altitudes;
  smallest: Altitudes;
  largest: Altitudes;
  /** What everything from there to the goal should take at the least, m/s (time and passes at their prices), however long that takes: it does not know the time left. For the order of the list, and to color the map. Null: the goal is not in reach from there. */
  rest: number | null;
  /** No pass can follow this one: the ship would come down into the planet, or meets no moon in time. For those that sort first, also when all that can follow are such themselves (`moon-job.ts` AHEAD). Last in the list. */
  deadEnd: boolean;
  /** The tour up to this pass, all of it chosen: `stops` to show, `capture` for the next `moon-next`, or as `from` of a `moon-search` that finds the rest. */
  tour: MoonTour;
}

export interface MoonNextAnswer {
  ok: boolean;
  message: string;
  /** The most promising first. */
  options: MoonNext[];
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
  /** Where the time asked for is too short for the moons to help: how long it would take, days, and the burns then. `message` says it too. */
  longer?: { days: number; dv: number };
  /** The player's choices that could not be kept. */
  refused: MoonRefusal[];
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
  /** The goal is reached, in the scoring replay, and lasts (`lasts.ok`). With `only` and no last burn: all passes are flown; whether the orbit lasts is in `hits` and `lasts`. */
  ok: boolean;
  /** In plain words: with how much to spare, or why it was not reached. */
  message: string;
  /** The goal; or, when no tour got there, a captured orbit on the way (the plan is the one that got furthest); or not even that. */
  reached: 'goal' | 'orbit' | 'nothing';
  /** Which of the tours it is, 0 the one asked for, and what stopped the ones flown before it or beside it. */
  tour: number;
  failed: { tour: number; message: string; dv: number; days: number }[];
  /** The plan with all burns that worked. */
  plan: MissionPlan;
  stops: MoonStop[];
  totals: MoonTotals;
  days: number;
  /** The orbit it ends in, as the replay flies its first turn; null: none. */
  orbit: Altitudes | null;
  /** What was asked for, when that would not last and another orbit was chosen. */
  instead: Altitudes | null;
  /** A chosen pass the flight could not make: it ends before it. */
  refused: MoonRefusal[];
  /** Moons whose orbits it crosses or comes near, about the planet, over the days flown (empty: clear of them all): it can last for long and still meet one some day. */
  crosses: string[];
  /** What it runs into, when it does not last. */
  hits: string | null;
  /** The orbit flown on in the replay for `days`: how low and high it goes, and whether it stays clear of the ground all that time. */
  lasts: { ok: boolean; days: number; lowest: number; highest: number } | null;
}

/** Sent while `moon-fly` works: the stops so far. */
export interface MoonProgress { stops: MoonStop[]; days: number; dv: number; /** Which tour, from 0, of how many it may try. */ tour: number; tours: number;
  /** Sent once, when a tour has reached the goal but took much more than it should: it is flown again, a little differently, and the answer is the cheapest. This one can be shown, and kept if the player stops there. */
  finished?: MoonFlyAnswer }
