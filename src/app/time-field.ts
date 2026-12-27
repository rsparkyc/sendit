/**
 * The one control that sets a point in time (window.css `ui-time`), wherever the app has one:
 *
 *   label | [2027-01-10 12:58:50 UTC] | −  1 min  + | ▦
 *
 *  - The part picked is the step. A click on the day, the hour … in the value picks it, Left / Right move on to the
 *    next one, and − / +, Arrow Up / Down, the wheel and a sideways drag of the label (tuner.ts Stepper) change it by
 *    one, by ten with Shift. It carries over; months and years are the calendar's.
 *  - It stays text: type over the part picked, or select all and type or paste any form timefmt.ts parseTime reads.
 *  - It is shown on the app's clock (timefmt.ts), whose name stands after it and switches it where T+ makes sense;
 *    elsewhere the time is a date in UTC, or in TDB in that mode.
 *  - The calendar (calendar-popover.ts) changes the date and keeps the time of day.
 *
 * With precision `clock` it is a time of day alone, on the clock `local` tells of: hours and minutes round and round, no
 * calendar, whatever clock the app shows.
 *
 * What is shown is rounded; the time behind it is only ever changed by a step, a typed text or a day picked.
 */
import { openCalendar } from './calendar-popover';
import { el, setText } from './dom';
import { Stepper, type Mods } from './tuner';
import { PART_STEP, partAt, partIn, readTime, shownDate, showTime, stepPart, examples, toDate, type Precision, type ShownTime, type TimePart, type TimeView } from './time-parts';
import { bothTimes, nextTimeMode, onTimeMode, otherTime, setTimeMode, timeMode, TIME_MODE_LABEL } from './timefmt';

/** What Shift makes of a step. */
const SHIFT_STEPS = 10;

export interface TimeFieldOptions {
  label: string;
  /** What the field sets, for its accessible name and tooltip and, unless `buttons` says otherwise, its buttons'. */
  name: string;
  buttons?: string;
  mark?: string;
  inputClass?: string;
  precision: Precision;
  /** The part picked to begin with. */
  part: TimePart;
  /** Precision `clock`: what time of day it is, for the tooltip of its clock's name (“local”). */
  local?: string;
  /** T+ makes sense for it: shown so in that mode. */
  met?: boolean;
  /**
   * Set it to t (s after the epoch given with the value). `dir`: the way of a step; 0: typed, or picked in the calendar.
   * Whoever holds the value shows it with setValue, now or later. Returns why not, if it is refused.
   */
  set(t: number, dir: -1 | 0 | 1): string | null | void;
  gesture?(open: boolean): void;
}

/** The fields there are, to follow the clock chosen. (Weak: some are made anew with the list they stand in.) */
const fields = new Set<WeakRef<TimeField>>();
onTimeMode(() => {
  for (const r of fields) {
    const f = r.deref();
    if (f) f.refresh();
    else fields.delete(r);
  }
});

export class TimeField extends Stepper {
  /** The time shown, s after `ep`. */
  private t = NaN;
  private ep = 0;
  private now: ShownTime = { text: '', parts: [], clock: 'utc', predicted: false };
  private picked: TimePart;
  private readonly clock: HTMLElement;
  private readonly calendar: HTMLButtonElement;
  /** Why the last entry or step was refused. */
  private readonly said = el('div', { className: 'ui-time-said', role: 'status' });
  /** The mouse is down in the text: a new value waits, or the selection being made would jump. */
  private pressed = false;

  constructor(private readonly o: TimeFieldOptions) {
    super({ label: o.label, name: o.buttons ?? o.name, mark: o.mark, title: o.name, inputClass: o.inputClass ?? '', inputMode: 'text', gesture: o.gesture });
    this.picked = o.part;
    if (o.met) {
      this.clock = el('button', { className: 'ui-time-clock', type: 'button' });
      this.clock.onclick = () => setTimeMode(nextTimeMode(timeMode()));
    } else this.clock = el('span', { className: 'ui-time-clock' });
    this.calendar = el('button', { className: 'ui-btn icon ui-time-cal', type: 'button', title: 'Pick a day', innerHTML: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.3" aria-hidden="true"><path d="M2.5 3.5h11v10h-11zM2.5 6.5h11M5.5 2v3M10.5 2v3"/></svg>' });
    this.calendar.setAttribute('aria-label', `${o.name}: calendar`);
    this.calendar.setAttribute('aria-haspopup', 'dialog');
    this.calendar.onclick = () => this.pickDay();
    const box = el('span', { className: 'ui-time-box' });
    this.input.replaceWith(box);
    box.append(this.input, this.clock);
    this.root.classList.add('ui-time');
    this.root.dataset.precision = o.precision;
    this.root.append(this.calendar, this.said);
    this.wireParts();
    // The tooltips say the time in its other form: worked out when one is about to show, not for every frame of a clock.
    this.root.addEventListener('pointerenter', () => this.tips());
    this.root.addEventListener('pointerleave', () => { if (!this.typed && document.activeElement !== this.input) this.say(null); });
    this.input.addEventListener('focus', () => this.tips());
    fields.add(new WeakRef(this));
  }

  private get view(): TimeView {
    return { mode: timeMode(), met: !!this.o.met, precision: this.o.precision };
  }

  /** The name of the clock shown. */
  private get clockName(): string {
    return this.now.clock === 'local' ? 'local' : TIME_MODE_LABEL[this.now.clock];
  }

  /** The time it stands at, s after its epoch. */
  get value(): number {
    return this.t;
  }

  /** Show time t, s after `ep` (TDB s from J2000; 0: t is such a time itself). A text being typed is left alone. */
  setValue(t: number, ep = 0): void {
    // (The same again: nothing to do, unless something else is in the field and is not being typed.)
    if (t === this.t && ep === this.ep && (this.typed ? document.activeElement === this.input : true)) return;
    this.t = t;
    this.ep = ep;
    this.say(null);
    this.refresh();
  }

  refresh(): void {
    if (!Number.isFinite(this.t)) return;
    this.now = showTime(this.t, this.ep, this.view);
    this.calendar.hidden = this.now.clock === 'met' || this.now.clock === 'local';
    setText(this.clock, this.clockName + (this.now.predicted ? '*' : ''));
    this.show(this.now.text);
    this.sayPart();
  }

  /** Out of reach: just the value. */
  setDisabled(on: boolean): void {
    this.input.disabled = on;
    this.root.inert = on;
  }

  protected size(e: Mods): number {
    return e.shiftKey ? SHIFT_STEPS : 1;
  }

  protected step(n: number): void {
    const t = stepPart(this.t, this.ep, this.view, partIn(this.now.parts, this.picked).part, n);
    this.say(this.o.set(t, n > 0 ? 1 : -1));
    this.selectPart();
  }

  protected take(text: string): boolean {
    if (text.trim() === this.shown) return true; // (typed back to what it was: the digits not shown stay too)
    const t = readTime(text, this.ep, this.view);
    const why = t === null ? `Not a ${this.o.precision === 'day' ? 'date' : 'time'}. Type ${examples(this.view)}` : this.o.set(t, 0);
    this.say(why);
    return !why;
  }

  protected override write(): void {
    if (this.pressed && this.input.value !== this.shown && !this.typed) return;
    const i = this.input;
    const kept = document.activeElement === i && i.value !== this.shown;
    const all = kept && i.selectionStart === 0 && i.selectionEnd === i.value.length;
    super.write();
    if (all) i.select();
    else if (kept) this.selectPart();
  }

  private say(why: string | null | void): void {
    setText(this.said, why ?? '');
  }

  /** The part picked is the one marked, while the field has the focus. */
  private selectPart(): void {
    if (document.activeElement !== this.input || this.typed || !this.now.parts.length) return;
    const p = partIn(this.now.parts, this.picked);
    this.input.setSelectionRange(p.from, p.to);
  }

  private sayPart(): void {
    this.sayStep(PART_STEP[partIn(this.now.parts, this.picked).part]);
  }

  private pick(part: TimePart): void {
    this.flush(); // (steps of the part before)
    this.picked = part;
    this.sayPart();
    this.selectPart();
  }

  private wireParts(): void {
    const i = this.input;
    i.addEventListener('input', () => {
      i.removeAttribute('aria-invalid');
      this.say(null);
    });
    i.addEventListener('blur', () => { if (!this.typed) this.say(null); });
    // (After what gave it the focus is done: a script that selects all is about to type a whole time. A press of the
    // mouse goes on to put the caret where it is; the click then picks the part there.)
    i.addEventListener('focus', () => queueMicrotask(() => { if (!this.pressed && (i.selectionStart !== 0 || i.selectionEnd !== i.value.length)) this.selectPart(); }));
    i.addEventListener('keyup', (e) => { if (e.key === 'Tab') this.selectPart(); });
    i.addEventListener('pointerdown', () => {
      this.pressed = true;
      const up = () => {
        this.pressed = false;
        for (const t of ['pointerup', 'pointercancel'] as const) window.removeEventListener(t, up, true);
        if (!this.typed) this.write();
      };
      for (const t of ['pointerup', 'pointercancel'] as const) window.addEventListener(t, up, true);
    });
    const pickAtCaret = () => {
      if (!this.typed && document.activeElement === i && i.selectionStart === i.selectionEnd) this.pick(partAt(this.now.parts, i.selectionStart ?? 0));
    };
    i.addEventListener('click', () => {
      pickAtCaret();
      setTimeout(pickAtCaret); // (a click in marked text puts the caret there only after this event)
    });
    i.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        this.say(null);
        this.selectPart();
      }
      if ((e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') || this.typed || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return;
      e.preventDefault();
      e.stopPropagation();
      const { parts } = this.now;
      const k = parts.indexOf(partIn(parts, this.picked)) + (e.key === 'ArrowLeft' ? -1 : 1);
      this.pick(parts[Math.max(0, Math.min(parts.length - 1, k))].part);
    });
    i.addEventListener('paste', (e) => {
      // A whole time takes the place of the whole text, not of the part marked in it.
      const text = e.clipboardData?.getData('text') ?? '';
      if (this.typed || /^\s*\d*\s*$/.test(text) || readTime(text, this.ep, this.view) === null) return;
      e.preventDefault();
      i.value = text.trim();
      i.dispatchEvent(new Event('input'));
    });
    // − and + leave the focus in the text, where it shows the part they change.
    for (const b of [this.dec, this.inc]) b.addEventListener('mousedown', (e) => { if (document.activeElement === i) e.preventDefault(); });
  }

  private tips(): void {
    if (!Number.isFinite(this.t)) return;
    const { clock, predicted } = this.now;
    const mode = timeMode();
    if (clock === 'local') {
      this.clock.title = this.o.local ?? '';
      this.input.title = `${this.o.name}: click a part to step it (Shift: by ten), or type ${examples(this.view)}`;
      return;
    }
    const scale = predicted ? 'UTC*: predicted. Leap seconds this far ahead are not known yet, so it may be a second or more off'
      : clock === 'tdb' && mode !== 'tdb' ? 'TDB, the simulation’s own time: UTC as we know it began in 1972'
      : clock === 'tdb' ? 'TDB, the simulation’s own time' : clock === 'utc' ? 'UTC' : 'Mission elapsed time';
    this.clock.title = this.o.met ? `${scale}. Click to show times as ${TIME_MODE_LABEL[nextTimeMode(mode)]}` : `${scale}. Dates are in UTC, or in TDB when the Map window is set to it`;
    const other = this.o.precision === 'day' ? '' : this.o.met ? ` (${otherTime(this.t, clock === 'met' ? 'met' : mode, this.ep)})` : this.ep !== 0 ? ` (${bothTimes(this.t, this.ep)})` : '';
    this.input.title = `${this.o.name}${other}: click a part to step it (Shift: by ten), or type ${examples(this.view)}${this.o.precision === 'day' ? '' : '. A date can end in UTC or TDB'}`;
  }

  private pickDay(): void {
    if (document.activeElement === this.input) this.commit();
    openCalendar({
      anchor: this.root,
      opener: this.calendar,
      title: this.o.name,
      clock: this.clockName,
      date: shownDate(this.t, this.ep, this.view),
      pick: (y, m, d) => {
        const t = toDate(this.t, this.ep, this.view, y, m, d);
        if (t !== this.t) this.say(this.o.set(t, 0));
      },
    });
  }
}
