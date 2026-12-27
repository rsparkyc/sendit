/**
 * The one control that sets a length of time, wherever the app has one; the sibling of the time field (time-field.ts):
 *
 *   label | [10d 04h 30m] | −  1 day  +
 *
 *  - The part picked is the step (part-field.ts). It carries over.
 *  - Or type it: a number alone is days ("3.5"), or any form dom.ts parseDuration reads ("2d 4h", "36h", "01:30:00").
 *  - At the least or the most it can be it stops there, and says so.
 *
 * It is a length, so the app's clock does not matter to it. What is shown is rounded; the length behind it is only
 * ever changed by a step or a typed text.
 */
import { DURATION_STEP, durationWords, limitDuration, readDuration, showDuration, stepDuration, type DurationLimits, type DurationPart, type DurationPrecision } from './duration-parts';
import { PartField, type PartFieldOptions, type Shown } from './part-field';

const EXAMPLES = '“3.5” (days), “2d 4h”, “36h” or “01:30:00”';

export interface DurationFieldOptions extends PartFieldOptions<DurationPart> {
  precision: DurationPrecision;
  /** Shown before the value: ± for a range either way. */
  sign?: string;
  /** The least and the most it can be now, s. */
  limits(): DurationLimits;
  /** What sets the most, for what is said there: "this mission’s maximum". */
  most?(): string;
  /** Set it to t, s, within the limits. `dir`: the way of a step; 0: set outright. Whoever holds it shows it with setValue. */
  set(t: number, dir: -1 | 0 | 1): void;
}

export class DurationField extends PartField<DurationPart, Shown<DurationPart>> {
  constructor(private readonly o: DurationFieldOptions) {
    super(o, { text: '', parts: [] });
    this.root.classList.add('ui-duration');
  }

  /** Show a length, s. A text being typed is left alone. */
  setValue(t: number): void {
    if (!Number.isFinite(t) || (t === this.t && (!this.typed || document.activeElement === this.input))) return;
    this.t = t;
    this.say(null);
    this.showParts(showDuration(t, this.o.precision, this.o.sign));
  }

  /** Set it outright, as a button beside the field does. */
  jump(t: number): void {
    const why = this.go(t, 0);
    if (why) this.sayFor(why);
  }

  protected partStep(part: DurationPart): string {
    return DURATION_STEP[part];
  }

  protected stepped(part: DurationPart, n: number): string | null {
    return this.go(stepDuration(this.t, part, n), n > 0 ? 1 : -1);
  }

  protected read(text: string): number | null {
    return readDuration(text);
  }

  protected unread(): string {
    return `Not a length of time. Type ${EXAMPLES}`;
  }

  protected typedIn(t: number): null {
    this.jump(t);
    return null;
  }

  protected tips(): void {
    this.input.title = `${this.o.name}: click a part to step it (Shift: by ten), or type ${EXAMPLES}`;
  }

  /** Go there, or as far as the limits let it. Returns which one stopped it. */
  private go(to: number, dir: -1 | 0 | 1): string | null {
    const limits = this.o.limits();
    const { t, stopped } = limitDuration(to, this.t, dir, limits);
    if (t !== this.t) this.o.set(t, dir);
    if (stopped === 'least') return `${durationWords(limits[0])} is the shortest it can be.`;
    return stopped ? `${durationWords(limits[1])} is ${this.o.most?.() ?? 'the longest it can be'}.` : null;
  }
}
