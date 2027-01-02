/**
 * Playing the mission with the time cursor alone (the timeline's play button): through the flight as flown, past now and on
 * through what is projected, to the flight's end. Pure.
 *
 * Two clocks can run, never both: now (flight.ts), which flies the flight, and the time cursor, which only looks. `clock` says
 * which one it is, or was last, and `paused` that neither runs. A look-through changes nothing but the cursor: no burn fires, and
 * it does not stop at ignitions. Whatever else moves the cursor pauses, and so ends it. A flight that is over has nothing left to
 * fly: play in the status bar is then this one too.
 */
import { bestEstimate } from './ahead';
import { flightOver } from './flight';
import type { AppState } from './store';

type Running = Pick<AppState, 'paused' | 'clock'>;

/** Now is running: the flight is being flown. */
export const flying = (s: Running): boolean => !s.paused && s.clock === 'flight';

/** The time cursor is running by itself. */
export const lookingThrough = (s: Running): boolean => !s.paused && s.clock === 'cursor';

/** Where the cursor is, or is going while planet positions load. */
const cursorOf = (s: Pick<AppState, 't' | 'loadingTarget'>): number => s.loadingTarget ?? s.t;

/** As near the end as makes no difference, s. */
const AT_END = 1e-3;

/** What to set to play the cursor on over `span` (absolute s): from where it is, or from the start when it is at the end. */
export function startLook(s: Pick<AppState, 't' | 'loadingTarget'>, [a, b]: readonly [number, number]): Partial<AppState> {
  const at = cursorOf(s);
  const from = at >= b - AT_END ? a : Math.max(a, at);
  return { paused: false, clock: 'cursor', lookHeld: null, ...(from === at ? {} : { loadingTarget: from }) };
}

/** What to set to pause it: the cursor stays, and where is remembered (playKey). */
export const pauseLook = (s: Pick<AppState, 't' | 'loadingTarget'>): Partial<AppState> => ({ paused: true, lookHeld: cursorOf(s) });

/** The cursor `dt` s on, never outside `span` (an edit can have shortened the flight under it). `stop`: it is at the end. */
export function stepLook(t: number, dt: number, [a, b]: readonly [number, number]): { t: number; stop: boolean } {
  const to = Math.max(a, t + dt);
  return to >= b - AT_END ? { t: b, stop: true } : { t: to, stop: false };
}

/**
 * What Space does. Flying on cannot be taken back, so after a look-through that was paused, or came to the end, Space goes on with that
 * one as long as the cursor is where it stopped. Otherwise it is the status bar's button.
 */
export function playKey(s: Pick<AppState, 'paused' | 'clock' | 't' | 'loadingTarget' | 'lookHeld'>): 'pause' | 'look' | 'fly' {
  if (!s.paused) return 'pause';
  return s.lookHeld !== null && s.lookHeld === cursorOf(s) ? 'look' : 'fly';
}

/** Whether the status bar's button is pause: now is running, or the cursor of a flight that is over. */
export const barPlays = (s: AppState): boolean => flying(s) || (lookingThrough(s) && flightOver(s, bestEstimate(s)));
