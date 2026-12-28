/**
 * The one control that sets a point in time (window.css `ui-time`), wherever the app has one:
 *
 *   label | [2027-01-10 12:58:50 UTC] | −  1 min  + | ▦
 *
 *  - The part picked is the step (part-field.ts). It carries over; months and years are the calendar's.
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
import { PartField, type PartFieldOptions } from './part-field';
import { PART_STEP, readTime, shownDate, showTime, stepPart, examples, toDate, type Precision, type ShownTime, type TimePart, type TimeView } from './time-parts';
import { bothTimes, nextTimeMode, onTimeMode, otherTime, PREDICTED_UTC, predictedNote, setTimeMode, timeMode, TIME_MODE_LABEL } from './timefmt';

export interface TimeFieldOptions extends PartFieldOptions<TimePart> {
  precision: Precision;
  /** Precision `clock`: what time of day it is, for the tooltip of its clock's name (“local”). */
  local?: string;
  /** T+ makes sense for it: shown so in that mode. */
  met?: boolean;
  /**
   * Set it to t (s after the epoch given with the value). `dir`: the way of a step; 0: typed, or picked in the calendar.
   * Whoever holds the value shows it with setValue, now or later. Returns why not, if it is refused.
   */
  set(t: number, dir: -1 | 0 | 1): string | null | void;
}

const clockName = (now: ShownTime): string => (now.clock === 'local' ? 'local' : TIME_MODE_LABEL[now.clock]);

/** The fields there are, to follow the clock chosen. (Weak: some are made anew with the list they stand in.) */
const fields = new Set<WeakRef<TimeField>>();
onTimeMode(() => {
  for (const r of fields) {
    const f = r.deref();
    if (f) f.refresh();
    else fields.delete(r);
  }
});

export class TimeField extends PartField<TimePart, ShownTime> {
  /** What `t` is measured from. */
  private ep = 0;
  private readonly clock: HTMLElement;
  private readonly calendar: HTMLButtonElement;

  constructor(private readonly o: TimeFieldOptions) {
    super(o, { text: '', parts: [], clock: 'utc', predicted: false });
    if (o.met) {
      this.clock = el('button', { className: 'ui-time-clock', type: 'button' });
      this.clock.onclick = () => setTimeMode(nextTimeMode(timeMode()));
    } else this.clock = el('span', { className: 'ui-time-clock' });
    this.calendar = el('button', { className: 'ui-btn icon ui-time-cal', type: 'button', title: 'Pick a day', innerHTML: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.3" aria-hidden="true"><path d="M2.5 3.5h11v10h-11zM2.5 6.5h11M5.5 2v3M10.5 2v3"/></svg>' });
    this.calendar.setAttribute('aria-label', `${o.name}: calendar`);
    this.calendar.setAttribute('aria-haspopup', 'dialog');
    this.calendar.onclick = () => this.pickDay();
    this.input.after(this.clock);
    this.root.dataset.precision = o.precision;
    this.said.before(this.calendar);
    fields.add(new WeakRef(this));
  }

  private get view(): TimeView {
    return { mode: timeMode(), met: !!this.o.met, precision: this.o.precision };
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
    const now = showTime(this.t, this.ep, this.view);
    this.calendar.hidden = now.clock === 'met' || now.clock === 'local';
    setText(this.clock, clockName(now));
    this.showParts(now);
  }

  protected partStep(part: TimePart): string {
    return PART_STEP[part];
  }

  protected stepped(part: TimePart, n: number): string | null | void {
    return this.o.set(stepPart(this.t, this.ep, this.view, part, n), n > 0 ? 1 : -1);
  }

  protected read(text: string): number | null {
    return readTime(text, this.ep, this.view);
  }

  protected unread(): string {
    return `Not a ${this.o.precision === 'day' ? 'date' : 'time'}. Type ${examples(this.view)}`;
  }

  protected typedIn(t: number): string | null | void {
    return this.o.set(t, 0);
  }

  protected tips(): void {
    if (!Number.isFinite(this.t)) return;
    const { clock, predicted } = this.now;
    const mode = timeMode();
    if (clock === 'local') {
      this.clock.title = this.o.local ?? '';
      this.input.title = `${this.o.name}: click a part to step it (Shift: by ten), or type ${examples(this.view)}`;
      return;
    }
    const scale = predicted ? PREDICTED_UTC
      : clock === 'tdb' && mode !== 'tdb' ? 'TDB, the simulation’s own time: UTC as we know it began in 1972'
      : clock === 'tdb' ? 'TDB, the simulation’s own time' : clock === 'utc' ? 'UTC' : 'Mission elapsed time';
    this.clock.title = this.o.met ? `${scale}. Click to show times as ${TIME_MODE_LABEL[nextTimeMode(mode)]}` : `${scale}. Dates are in UTC, or in TDB when the Map window is set to it`;
    const other = this.o.precision === 'day' ? '' : this.o.met ? ` (${otherTime(this.t, clock === 'met' ? 'met' : mode, this.ep)})` : this.ep !== 0 ? ` (${bothTimes(this.t, this.ep)})` : '';
    this.input.title = `${this.o.name}${other}: click a part to step it (Shift: by ten), or type ${examples(this.view)}${this.o.precision === 'day' ? '' : '. A date can end in UTC or TDB'}${other.includes('UTC') || clock === 'utc' ? predictedNote(this.t, 'utc', this.ep) : ''}`;
  }

  private pickDay(): void {
    if (document.activeElement === this.input) this.commit();
    openCalendar({
      anchor: this.root,
      opener: this.calendar,
      title: this.o.name,
      clock: clockName(this.now),
      date: shownDate(this.t, this.ep, this.view),
      pick: (y, m, d) => {
        const t = toDate(this.t, this.ep, this.view, y, m, d);
        if (t !== this.t) this.say(this.o.set(t, 0));
      },
    });
  }
}
