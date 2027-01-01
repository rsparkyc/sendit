/**
 * The end of the flight on the timeline: a flag at the scale's right edge that says when the flight ends, and is what
 * sets it (the plan's duration, "flight length" in the app: replayed and scored).
 *
 *  - Drag it back to shorten the flight; hold it past the edge to lengthen it (flight-end-drag.ts). Nothing is flown
 *    until it is let go: one edit, one step to undo. Escape gives the drag up.
 *  - Click it, or Enter, for the exact length: a DurationField, ÷2, ×2 and Max.
 *
 * It is always there, also when the timeline is zoomed to a part that leaves the end out. It is the PLANNED end: a
 * flight that ends before it (an impact) has its scale end there, and the flag then says so.
 */
import { bestEstimate } from './ahead';
import { button, el, note, setText } from './dom';
import { DurationField } from './duration-field';
import { durationWords, showDuration } from './duration-parts';
import { limitTo, type Limits } from './step';
import { draggedLength, EDGE_PX, grownEdge, grownLength } from './flight-end-drag';
import { nowMet } from './flight';
import { HISTORICAL_VIEW_ONLY, isHistorical, missionById } from './missions';
import { isoDate, LIMITS } from './mission-layer';
import { closePopover, showPopover } from './popover';
import { endWords } from './status';
import type { AppState, Store } from './store';
import { fmtTime } from './timefmt';

/** What it needs of the timeline. */
export interface EndTrack {
  /** The scale to drag the end on: the one shown if the end is on it, else the whole flight as planned. */
  endScale(): [number, number];
  /** Hold the timeline at this scale, with the end at `end`; null: let go. */
  hold(scale: [number, number] | null, end?: number): void;
  /** Its width, px. */
  width(): number;
}

export interface EndEditor {
  setDuration(seconds: number, key?: string | null): void;
  gesture(open: boolean): void;
}

interface Drag {
  id: number;
  x0: number;
  dx: number;
  was: number;
  length: number;
  scale: [number, number];
  moved: boolean;
  /** Time of the last frame past the edge, ms. */
  at: number;
  raf: number;
}

/** Where the flight ends by itself before its planned end, absolute s, and how; null when it flies its whole length. */
export function earlyEnd(s: Pick<AppState, 'plan' | 'replay'>): { t: number; how: string } | null {
  const r = bestEstimate(s);
  if (!r || r.result.outcome === 'completed' || !Number.isFinite(r.result.finalT) || r.result.finalT >= s.plan.epoch + s.plan.duration) return null;
  return { t: r.result.finalT, how: endWords(r.result.outcome) };
}

/** The longest flight the mission allows, s; null in Sandbox. */
const missionMost = (s: AppState): number | null => missionById(s.missionId)?.def?.maxDuration ?? null;

/** The longest a Sandbox flight can be, s: to where the planet positions end. */
export const sandboxMost = (epoch: number): number => Math.min(LIMITS.maxDuration, LIMITS.latest - epoch);

const lengthText = (t: number): string => showDuration(t, 'minute').text;

/** The year the planet positions end at the start of. */
const LAST_YEAR = isoDate(LIMITS.latest).slice(0, 4);

export class FlightEnd {
  readonly root = el('button', { className: 'tl-end', type: 'button' });
  private readonly caption = el('span', { className: 'tl-end-caption' });
  private readonly value = el('span', { className: 'tl-end-value' });
  /** Why a drag stops where it does. */
  private readonly said = el('span', { className: 'tl-end-said', role: 'status' });
  private readonly box = el('div', { className: 'ui-pop flight-length' });
  private readonly field: DurationField;
  private readonly longest: HTMLButtonElement;
  private readonly early = note('error', '', 'flight-length-note early');
  private readonly note = note('hint', '', 'flight-length-note');
  private shut: (refocus: boolean) => void = () => {};
  private drag: Drag | null = null;
  /** The press just let go was a drag: the click that follows it is none. */
  private dragged = false;

  constructor(private readonly store: Store<AppState>, private readonly editor: EndEditor, private readonly track: EndTrack) {
    this.root.append(el('span', { className: 'tl-end-grip', ariaHidden: 'true' }), el('span', { className: 'tl-end-text' }, this.caption, this.value), this.said);
    this.root.setAttribute('aria-haspopup', 'dialog');
    this.root.setAttribute('aria-expanded', 'false');
    this.field = new DurationField({
      label: 'Length', name: 'Flight length', precision: 'minute', part: 'day', gesture: (open) => editor.gesture(open),
      limits: () => [60, this.most()],
      most: () => this.mostIs(),
      set: (t, dir) => this.set(t, dir ? 'duration' : null),
    });
    const jump = (text: string, title: string, to: () => number) => button(text, () => this.field.jump(to()), 'small', { title, ariaLabel: title });
    this.longest = jump('Max', 'Flight length: the mission maximum', () => missionMost(store.get()) ?? this.field.value);
    this.box.append(this.field.root,
      el('div', { className: 'dur-row' },
        jump('÷2', 'Halve the flight length', () => Math.round(this.field.value / 2)),
        jump('×2', 'Double the flight length', () => Math.round(this.field.value * 2)),
        this.longest),
      this.early, this.note);
    this.box.setAttribute('role', 'dialog');
    this.box.setAttribute('aria-label', 'Flight length');
    this.root.onclick = (e) => {
      const drag = this.dragged && e.detail > 0;
      this.dragged = false;
      if (!drag) this.toggle();
    };
    // (Enter is the map's too, for a node where the path was clicked. Space stays the map's, to play on.)
    this.root.addEventListener('keydown', (e) => { if (e.key === 'Enter') e.stopPropagation(); });
    this.wireDrag();
  }

  private most(): number {
    const s = this.store.get();
    return missionMost(s) ?? sandboxMost(s.plan.epoch);
  }

  private mostIs(): string {
    return missionMost(this.store.get()) === null ? `the longest it can be: planet positions end in ${LAST_YEAR}` : 'this mission’s maximum';
  }

  /** The time cursor stays on the flight. */
  private set(length: number, key: string | null): void {
    this.editor.setDuration(length, key);
    const { plan, t } = this.store.get();
    const end = plan.epoch + plan.duration;
    if (t > end) this.store.set({ t: end, paused: true, loadingTarget: end });
  }

  private toggle(): void {
    if (closePopover(this.root)) return;
    if (isHistorical(this.store.get().missionId)) {
      this.store.set({ notice: HISTORICAL_VIEW_ONLY });
      return;
    }
    this.render(this.store.get());
    this.shut = showPopover({ root: this.box, anchor: this.root, opener: this.root });
    this.field.input.focus({ preventScroll: true });
  }

  render(s: AppState): void {
    const d = this.drag?.moved ? this.drag : null;
    const historical = isHistorical(s.missionId);
    const early = earlyEnd(s);
    const length = d ? d.length : s.plan.duration;
    // (While it is dragged, whether the flight gets there is not known.)
    setText(this.caption, early && !(d && s.plan.epoch + length < early.t) ? 'Planned end' : 'Ends');
    setText(this.value, lengthText(length));
    this.root.classList.toggle('early', !!early);
    this.root.classList.toggle('fixed', historical);
    this.root.setAttribute('aria-label', `Flight length: ${durationWords(length)}`);
    const what = early ? `The flight is planned to last ${durationWords(length)}, but ends before that: ${early.how.toLowerCase()} at ${fmtTime(early.t - s.plan.epoch, 0)}.` : `The flight ends after ${durationWords(length)}.`;
    this.root.title = historical ? what : `${what}\nDrag to make it shorter, or past the edge to make it longer; click to set it exactly.`;
    if (!this.box.isConnected) {
      this.field.setValue(s.plan.duration);
    } else if (historical) this.shut(false);
    else this.field.setValue(s.plan.duration);
    const most = missionMost(s);
    this.longest.disabled = most === null;
    setText(this.early, early ? `${early.how} at ${fmtTime(early.t - s.plan.epoch, 0)}: the flight ends there, before its planned end. A greater length does not change that.` : '');
    setText(this.note, most !== null ? `At most ${durationWords(most)} in this mission. An objective that needs time in orbit needs the flight to run long enough.` : `Sandbox: as long as it ends before ${LAST_YEAR}, where the planet positions end. The first flight of a hundred years or more takes a while to load.`);
  }

  // --- The drag -----------------------------------------------------------------------------------------------------

  private wireDrag(): void {
    const b = this.root;
    b.addEventListener('pointerdown', (e) => {
      this.dragged = false;
      const s = this.store.get();
      if (this.drag || e.button !== 0 || isHistorical(s.missionId)) return;
      try { b.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
      this.drag = { id: e.pointerId, x0: e.clientX, dx: 0, was: s.plan.duration, length: s.plan.duration, scale: [0, 1], moved: false, at: 0, raf: 0 };
    });
    b.addEventListener('pointermove', (e) => {
      const d = this.drag;
      if (!d || d.id !== e.pointerId) return;
      d.dx = e.clientX - d.x0;
      if (!d.moved) {
        if (Math.abs(d.dx) < EDGE_PX) return;
        closePopover(b, false);
        d.moved = true;
        d.was = d.length = this.store.get().plan.duration; // (what was typed counts first)
        d.scale = this.track.endScale();
        b.classList.add('dragging');
        window.addEventListener('keydown', this.giveUp, true);
      }
      if (d.dx > EDGE_PX) {
        if (!d.raf) {
          d.at = performance.now();
          d.raf = requestAnimationFrame(this.grow);
        }
        return;
      }
      this.stopGrowing(d);
      this.pull(d);
    });
    b.addEventListener('pointerup', (e) => {
      if (this.drag?.id === e.pointerId) this.end(true);
    });
    for (const t of ['pointercancel', 'lostpointercapture'] as const) b.addEventListener(t, (e) => { if (this.drag?.id === e.pointerId) this.end(false); });
  }

  /** What it can be now: a flight begun does not end before now. */
  private limits(d: Drag): { limits: Limits; begun: boolean } {
    const s = this.store.get();
    const now = s.now === null ? 0 : Math.ceil(nowMet(s));
    return { limits: [Math.max(60, Math.min(now, d.was)), this.most()], begun: now > 60 };
  }

  private stopGrowing(d: Drag): void {
    cancelAnimationFrame(d.raf);
    d.raf = 0;
  }

  private pull(d: Drag): void {
    const { epoch } = this.store.get().plan;
    const dx = Math.min(0, d.dx);
    // (Back where it began: the length it had, to the last digit.)
    const home = dx === 0 && Math.abs(d.scale[1] - epoch - d.was) < 1e-3;
    const to = home ? d.was : draggedLength(dx, epoch, d.scale, this.track.width());
    const { limits, begun } = this.limits(d);
    const r = limitTo(to, d.was, to - d.was, limits);
    this.show(d, r.t, r.stopped === 'least' ? (begun ? 'The flight cannot end before now.' : `${durationWords(limits[0])} is the shortest it can be.`) : null);
  }

  private readonly grow = (at: number): void => {
    const d = this.drag;
    if (!d) return;
    d.raf = requestAnimationFrame(this.grow);
    const dt = Math.min(0.1, Math.max(0, (at - d.at) / 1000)); // (a stalled frame must not leap)
    d.at = at;
    const { epoch } = this.store.get().plan;
    const { limits } = this.limits(d);
    const edge = grownEdge(d.dx, dt, d.scale);
    const { t, stopped } = grownLength(edge - epoch, Math.max(d.was, d.scale[1] - epoch), limits, (edge - d.scale[0]) / this.track.width());
    d.scale = [d.scale[0], stopped ? Math.max(d.scale[1], epoch + t) : edge];
    this.show(d, t, stopped ? `${durationWords(limits[1])} is ${this.mostIs()}.` : null);
  };

  private show(d: Drag, length: number, why: string | null): void {
    d.length = length;
    setText(this.said, why ?? '');
    const s = this.store.get();
    const end = s.plan.epoch + length;
    const u = (end - d.scale[0]) / (d.scale[1] - d.scale[0]);
    this.track.hold(d.scale, end);
    this.root.style.transform = `translateX(${Math.min(0, Math.max(0, u) * this.track.width() - this.track.width())}px)`;
  }

  private readonly giveUp = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    this.end(false);
  };

  private end(commit: boolean): void {
    const d = this.drag;
    if (!d) return;
    this.drag = null;
    this.stopGrowing(d);
    this.dragged = d.moved;
    if (!d.moved) return;
    window.removeEventListener('keydown', this.giveUp, true);
    this.root.classList.remove('dragging');
    this.root.style.transform = '';
    setText(this.said, '');
    if (commit && d.length !== d.was) this.set(d.length, null);
    this.track.hold(null);
  }
}
