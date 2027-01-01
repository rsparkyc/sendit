/**
 * The dates of a chain's resonant returns while planet positions load. When a body is back follows from its positions; until those
 * are there a return is placed by whole periods, which is hours off (12 for the Earth's 2:1). Once they are there it gets its
 * exact date. What comes after it goes along with its flight times, but for a stop that was given its date meanwhile: that is what
 * the player typed and reads, and it stays, however long the positions took. Pure; chain-editor.ts keeps the stops.
 */
import { resonantFlags, type LegSpec, type ReturnTimes } from './planning-layer';

export interface DatedStop {
  /** When the chain is there, s TDB. */
  t: number;
  /** The end of a return placed by whole periods so far: how long it was taken to be, s. */
  guessed?: number;
  /** Its date was set while a return before it was only guessed. */
  dated?: true;
}

/** What is known of the returns now. */
export interface KnownReturns extends ReturnTimes {
  /** The positions to work out leg k's (0-based) return from t are there. */
  exact(k: number, t: number): boolean;
  /** Whole periods of it, s. */
  length(k: number): number;
}

/**
 * Every return on its date as far as is known, and the stops after it: with their flight times, or where a guess now gives way to the
 * exact date, those `dated` where they are (at least `minTof` s after the stop before).
 */
export function settledStops(stops: readonly DatedStop[], legs: readonly LegSpec[], r: KnownReturns, minTof: number): DatedStop[] {
  const resonant = resonantFlags(legs);
  const out: DatedStop[] = [{ t: stops[0].t }];
  let corrected = false;
  let open = false;
  legs.forEach((_, k) => {
    const [was, s, from] = [stops[k], stops[k + 1], out[k].t];
    if (resonant[k]) {
      const exact = r.exact(k, from);
      // (Another return than the one guessed is a change of the player's: what follows moves along.)
      corrected ||= exact && s.guessed !== undefined && Math.abs(s.guessed - r.length(k)) < 1;
      open ||= !exact;
      out.push({ t: r.after(k, from), ...(exact ? {} : { guessed: r.length(k) }) });
    } else out.push({ t: corrected && s.dated ? Math.max(s.t, from + minTof) : from + (s.t - was.t) });
    if (open && s.dated) out[k + 1].dated = true;
  });
  return out;
}

/** Stop i (0-based) was given its date: that matters while a return before it is only guessed. */
export function setDated(stops: DatedStop[], i: number): void {
  if (stops.slice(0, i).some((s) => s.guessed !== undefined)) stops[i].dated = true;
}

/**
 * From stop i (0-based) on, when a stop is there follows from a flight time the player or the app chose, not from a date of its own: after
 * a return that is only guessed it goes along with that.
 */
export function setByFlight(stops: DatedStop[], i: number): void {
  if (stops.slice(0, i).some((s) => s.guessed !== undefined)) for (const s of stops.slice(i)) delete s.dated;
}

/** What a stop that is made anew elsewhere in the chain keeps of the one it was. */
export const loadingOf = ({ guessed, dated }: DatedStop): Omit<DatedStop, 't'> => ({ ...(guessed !== undefined ? { guessed } : {}), ...(dated ? { dated } : {}) });
