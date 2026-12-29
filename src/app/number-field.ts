/**
 * The one control that sets a number with a unit, wherever the app has one; the sibling of the time field
 * (time-field.ts) and the duration field (duration-field.ts):
 *
 *   label | [90.0 °] | −  1°  +
 *
 *  - The digit picked is the step (part-field.ts): a click on the tenths makes it 0.1. It stays the step when the
 *    number gets too small to have that digit. Shift: ten of it, Alt: a tenth, as with the Δv rows in the Burns window.
 *  - Come to by Tab, its label or a click beside the digits, all of it is marked, so a number typed takes its place. The unit may be typed too.
 *  - At the least or the most it can be it stops there, and says so.
 *  - `compact`: the box alone, for tables and forms where a whole row would be too much. The same keys.
 *
 * What is shown is rounded; the number behind it is only ever changed by a step or a typed text. The three Δv rows of
 * the Burns window are Tuners (tuner.ts): they share one step, chosen beside them.
 */
import { el } from './dom';
import { digitBeside, readNumber, showNumber, stepNumber, withUnit, type Digits, type Place } from './number-parts';
import { PartField, type PartFieldOptions, type Shown } from './part-field';
import { limitTo, type Limits } from './step';
import type { Mods } from './tuner';

/** The way of a step; 0: typed. */
export type Way = -1 | 0 | 1;

export interface NumberFieldOptions extends Omit<PartFieldOptions<Place>, 'part' | 'inputMode'> {
  unit: string;
  digits: Digits;
  /** The step to begin with, as a power of ten: 2 is a hundred. */
  step: number;
  compact?: boolean;
  /** Typed commas can be between thousands, as the app writes large distances: 35,786 is no decimal comma. */
  grouped?: boolean;
  /** It may be empty: not a number. */
  optional?: boolean;
  /** Where a step begins while it is empty. */
  start?(): number;
  /** The least and the most it can be now, and what sets them, for what is said there: "the dry mass". */
  limits?(dir: Way): Limits;
  least?(dir: Way): string;
  most?(dir: Way): string;
  /** Why it can never be this, whatever the limits: such an entry is refused, and a step to it not taken. */
  refuse?(v: number, dir: Way): string | null;
  /**
   * Set it to v (not a number: emptied). Whoever holds it shows it with setValue. Returns what there is to say, if it
   * became something else.
   */
  set(v: number, dir: Way): string | null | void;
}

const ANY: Limits = [-Infinity, Infinity];
/** How far before the first digit a click is still on it, px. */
const CLICK_PX = 3;
/** Measures texts. */
let pen: CanvasRenderingContext2D | undefined;

export class NumberField extends PartField<Place, Shown<Place>> {
  /** A digit was picked since the field got the focus: it is marked, not the whole number. */
  private digit = false;

  constructor(private readonly o: NumberFieldOptions) {
    super({ ...o, part: `${o.step}`, inputMode: 'decimal' }, { text: '', parts: [] });
    this.root.classList.replace('ui-time', 'ui-number');
    this.said.className = 'ui-number-said';
    if (o.unit) this.input.after(el('span', { className: `ui-unit${o.unit === '°' ? ' tight' : ''}`, textContent: o.unit }));
    if (o.compact) {
      this.root.classList.add('compact');
      this.root.replaceChildren(this.input.parentElement!, this.said);
    }
    this.input.addEventListener('blur', () => {
      this.digit = false;
      // (The same number typed again is no change to the browser; it is an entry all the same.)
      if (this.typed && !this.input.hasAttribute('aria-invalid')) this.commit();
    });
    this.showParts(this.now);
  }

  /** Show a number (not a number: empty). A text being typed is left alone. */
  setValue(v: number): void {
    if (Object.is(v, this.t) && (!this.typed || document.activeElement === this.input)) return;
    this.t = v;
    // (What is said of a text being typed is about that text, whatever the number does meanwhile.)
    if (!this.typed || document.activeElement !== this.input) this.say(null);
    this.showParts(showNumber(v, this.o.digits));
  }

  /** The number to work with: not a number also while the box holds something that was not taken. */
  get entered(): number {
    return this.typed ? NaN : this.t;
  }

  /** Call it something else, as when the distance convention changes. */
  rename(name: string): void {
    if (this.input.getAttribute('aria-label') === name) return;
    this.input.setAttribute('aria-label', name);
    this.input.title = name;
  }

  protected override get part(): Place {
    return this.picked;
  }

  /** (The digit picked may not be there now: then the nearest one that way.) */
  protected override beside(way: -1 | 1): Place {
    return digitBeside(this.now.parts, this.picked, way);
  }

  /** A short number leaves most of the box empty: a click there is for the whole of it, and leaves the step alone. */
  protected override onText(e: MouseEvent): boolean {
    pen ??= document.createElement('canvas').getContext('2d')!;
    const css = getComputedStyle(this.input);
    pen.font = `${css.fontSize} ${css.fontFamily}`;
    return e.clientX > this.input.getBoundingClientRect().right - parseFloat(css.paddingRight) - pen.measureText(this.input.value).width - CLICK_PX;
  }

  protected override marked(): { from: number; to: number } {
    return (this.digit && this.now.parts.find((p) => p.part === this.picked)) || { from: 0, to: this.now.text.length };
  }

  protected override pick(part: Place): void {
    this.digit = true;
    super.pick(part);
  }

  /** Digits pasted are a number, not one digit of it. */
  protected override overPart(): boolean {
    return false;
  }

  protected override size(e: Mods): number {
    return !e.shiftKey && e.altKey && Number(this.picked) > -this.o.digits[1] ? 0.1 : super.size(e);
  }

  protected partStep(part: Place): string {
    return withUnit(String(Number(`1e${part}`)), this.o.unit);
  }

  protected stepped(part: Place, n: number): string | null {
    const from = Number.isFinite(this.t) ? this.t : (this.o.start?.() ?? 0);
    const dir = n > 0 ? 1 : -1;
    const { t, said } = this.within(stepNumber(from, part, n), from, dir);
    return this.o.refuse?.(t, dir) ?? this.go(t, dir) ?? said;
  }

  protected read(text: string): number | null {
    return this.o.optional && text.trim() === '' ? NaN : readNumber(text, this.o.unit, this.o.grouped);
  }

  protected unread(): string {
    const eg = this.shown || showNumber(this.o.start?.() ?? 0, this.o.digits).text;
    return `Not a number. Type one such as “${eg}”${this.o.unit && ` or “${withUnit(eg, this.o.unit)}”`}`;
  }

  protected typedIn(v: number): string | null {
    if (Number.isNaN(v)) this.go(v, 0);
    else {
      const why = this.o.refuse?.(v, 0);
      if (why) return why;
      const { t, said } = this.within(v, this.t, 0);
      const say = this.go(t, 0) ?? said;
      if (say) this.sayFor(say);
    }
    return null;
  }

  protected tips(): void {
    this.input.title = `${this.input.getAttribute('aria-label')}: click a digit to step it (now ${this.partStep(this.picked)}; Shift: by ten), or type a number`;
  }

  private within(to: number, was: number, dir: Way): { t: number; said: string | null } {
    const limits = this.o.limits?.(dir) ?? ANY;
    const { t, stopped } = limitTo(to, was, dir, limits);
    if (!stopped) return { t, said: null };
    const at = withUnit(showNumber(limits[stopped === 'least' ? 0 : 1], this.o.digits).text, this.o.unit);
    return { t, said: `${at} is ${this.o[stopped]?.(dir) ?? `the ${stopped} it can be`}.` };
  }

  private go(v: number, dir: Way): string | null {
    return Object.is(v, this.t) ? null : (this.o.set(v, dir) ?? null);
  }
}

/** For what has to be more than zero: a mass, a thrust. */
export const aboveZero = (unit: string) => (v: number): string | null => (v > 0 ? null : `It has to be more than ${withUnit('0', unit)}.`);
