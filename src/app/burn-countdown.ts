/**
 * The countdown form of the times in the Burns window's list. There a click on a time goes T+ → countdown → UTC → T+
 * (elsewhere T+ ↔ UTC: timefmt.ts). It is that list's own choice, not a time display: a countdown is a duration, and
 * the rest of the app stays on T+ meanwhile. So it only exists over T+: choosing another time display, anywhere, ends
 * it. Persisted with the view settings (view-ui.ts).
 *
 * It counts from the flight's now (nowMet: the flight's start until it has begun), as the readout "Next burn in" does,
 * wherever the time cursor is.
 */
import { burnsIgnited, firingBurn, nowMet } from './flight';
import type { AppState } from './store';
import { bothTimes, fmtTime, onTimeMode, otherTime, predictedNote, setTimeMode, TIME_MODE_LABEL, timeMode, timeTip } from './timefmt';

let on = false;
const listeners = new Set<() => void>();

export const burnCountdown = (): boolean => on;
export function setBurnCountdown(v: boolean): void {
  if (v === on || (v && timeMode() !== 'met')) return;
  on = v;
  for (const l of listeners) l();
}
export function onBurnCountdown(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}
onTimeMode(() => setBurnCountdown(false));

/** What a click on a time in the list does (TDB, chosen in the Settings window, goes back to T+). */
export function nextListTime(): void {
  if (on) setTimeMode('utc');
  else if (timeMode() === 'met') setBurnCountdown(true);
  else setTimeMode('met');
}

/** "in 192d 11h", "in 9h 01m 09s", "in 1m 09s", "in 9s": whole units gone by are dropped, as in the readout. */
export function countdownText(dt: number): string {
  if (!Number.isFinite(dt)) return '—';
  const two = (v: number) => String(v).padStart(2, '0');
  const s = Math.max(0, Math.floor(dt));
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  if (d) return `in ${d}d ${two(h)}h`;
  if (h) return `in ${h}h ${two(m)}m ${two(s % 60)}s`;
  return m ? `in ${m}m ${two(s % 60)}s` : `in ${s}s`;
}

type Clock = Pick<AppState, 'plan' | 'now'>;

/** Burn i: the time to its ignition, or that it is due, burning or flown. */
export function burnCount(s: Clock, i: number): string {
  if (firingBurn(s) === i) return 'burning';
  if (i < burnsIgnited(s.plan)) return 'flown';
  const dt = (s.plan.burns[i]?.start ?? NaN) - nowMet(s);
  return dt <= 0 ? 'due' : countdownText(dt);
}

/** A separation at mission time t: the time to it, or that it is done. */
export const separationCount = (s: Clock, t: number): string => (s.now !== null && t <= s.now ? 'done' : countdownText(t - nowMet(s)));

/** The tooltip of a time in the list: first the time itself, which a narrow window cuts off. `what` says what its countdown is to ("Time to separation, at"); '' for a row without one. */
export function listTimeTip(tMission: number, what: string): string {
  if (on) return `${what ? `${what} ` : ''}${bothTimes(tMission)} · click to show times as ${TIME_MODE_LABEL.utc}${predictedNote(tMission)}`;
  return `${fmtTime(tMission)} · ${timeMode() === 'met' ? `${otherTime(tMission)} · click to count down${predictedNote(tMission)}` : timeTip(tMission)}`;
}
