/**
 * The bar above the timeline that keeps the two times apart (issue #205): where
 * the time cursor is against now, the way back to now, rewinding the flight to
 * the cursor, and the burn that is due. The flight's clock itself (now, play,
 * time warp) is in the status bar; the timeline below moves only the cursor.
 */
import { bestEstimate } from './ahead';
import { button, el, setText } from './dom';
import { atIgnition, burnsIgnited, flightOver, nowMet, nowT } from './flight';
import { isHistorical } from './missions';
import { flying, lookingThrough, playKey } from './look-through';
import { burnLabel } from './node-names';
import type { AppState, Store } from './store';
import { TRACKING_HINT, trackingText } from './tracking-view';

export interface ClockActions {
  lookAtNow(): void;
  /** Rewind the flight to the cursor. */
  rewind(): void;
  /** Play on from an ignition: fires the burn. */
  fire(): void;
  /** Open the planner's Correct course tab. */
  correct(): void;
}

export const REWIND_HINT = 'Take the flight back to this time. Burns from there on are no longer flown, and get new errors when they fire again. This cannot be undone.';

/** "3 h 20 m", for a time between the cursor and now. */
export function spanText(s: number): string {
  const a = Math.abs(s);
  if (a < 60) return `${Math.round(a)} s`;
  const m = Math.round(a / 60);
  if (m < 60) return `${m} m`;
  if (m < 2880) return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} m`;
  return `${(a / 86400).toFixed(1)} d`;
}

/** Where the cursor is against now, in words. */
export function cursorText(s: Pick<AppState, 't' | 'plan' | 'now' | 'paused' | 'clock'>): string {
  const d = s.t - nowT(s);
  if (lookingThrough(s)) return `Looking through: ${Math.abs(d) <= 0.5 ? 'at now' : `${spanText(d)} ${d > 0 ? 'ahead of' : 'before'} now`}`;
  return Math.abs(d) <= 0.5 ? 'Looking at now' : `Looking ${spanText(d)} ${d > 0 ? 'ahead of' : 'before'} now`;
}

export class ClockBar {
  readonly root: HTMLElement;
  private readonly where = el('span', { className: 'cb-where' });
  private readonly due = el('span', { className: 'cb-due', role: 'status' });
  private readonly track = el('span', { className: 'cb-track', title: TRACKING_HINT });
  private readonly fireBtn = button('', null, 'small primary cb-fire');
  private readonly courseBtn = button('Correct course…', null, 'small cb-course', { title: 'Work out a correction from what is known of the flight now' });
  private readonly nowBtn = button('Back to now', null, 'small cb-now', { title: 'Bring the time cursor back to where the flight is (T)' });
  private readonly rewindBtn = button('Rewind to here', null, 'small cb-rewind', { title: REWIND_HINT });

  constructor(private readonly store: Store<AppState>, actions: ClockActions) {
    this.nowBtn.onclick = () => actions.lookAtNow();
    this.rewindBtn.onclick = () => actions.rewind();
    this.courseBtn.onclick = () => actions.correct();
    this.fireBtn.onclick = () => actions.fire();
    this.root = el('div', { className: 'panel clock-bar' }, this.where, this.nowBtn, this.rewindBtn, this.track, this.courseBtn, this.due, this.fireBtn);
    store.subscribe((s, p) => {
      if (s.t !== p.t || s.now !== p.now || s.plan !== p.plan || s.paused !== p.paused || s.clock !== p.clock || s.replay !== p.replay || s.spread !== p.spread || s.nodeNames !== p.nodeNames || s.missionId !== p.missionId) this.render(s);
    });
    this.render(store.get());
  }

  private render(s: AppState): void {
    const d = s.t - nowT(s);
    setText(this.where, cursorText(s));
    this.root.classList.toggle('looking', Math.abs(d) > 0.5);
    this.nowBtn.disabled = Math.abs(d) <= 0.5;
    this.rewindBtn.hidden = isHistorical(s.missionId);
    this.rewindBtn.disabled = s.now === null || s.t - s.plan.epoch >= nowMet(s) - 0.5;
    setText(this.track, trackingText(s));
    this.track.hidden = !this.track.textContent;
    const over = flightOver(s, bestEstimate(s));
    const due = !over && !flying(s) && atIgnition(s);
    const k = burnsIgnited(s.plan);
    setText(this.due, due ? `${burnLabel(s.nodeNames, k)} is due.` : over ? 'The whole flight has been flown.' : s.now === null ? s.plan.burns.length ? 'Not started: play to fly.' : 'Not started: plan a burn, then play.' : '');
    this.courseBtn.hidden = over || k === 0 || isHistorical(s.missionId);
    this.fireBtn.hidden = !due;
    this.fireBtn.title = `Fire the burn and fly on${playKey(s) === 'fly' ? ' (Space)' : ''}`;
    setText(this.fireBtn, `Fire burn ${k + 1}`);
  }
}
