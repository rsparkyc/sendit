/**
 * A stepper row (tuner.ts Stepper) whose value is a text in parts, as `10d 04h 30m`: what the field for a point in time
 * (time-field.ts), the one for a length of time (duration-field.ts) and the one for a number (number-field.ts) share.
 *
 *  - The part picked is the step. A click on the day, the hour … in the value picks it, Left / Right move on to the
 *    next one, and − / +, Arrow Up / Down, the wheel and a sideways drag of the label change it by one, by ten with
 *    Shift.
 *  - It stays text: type over the part picked, or select all and type or paste a whole value.
 *  - Why an entry or a step was refused, or where it stopped, is said under the row, over what is there.
 *
 * What is shown is rounded; the value behind it is only ever changed by a step or a typed text.
 */
import { el, setText } from './dom';
import { partAt, partIn, type ShownPart } from './time-parts';
import { Stepper, type Mods, type StepperOptions } from './tuner';

/** What Shift makes of a step. */
const SHIFT_STEPS = 10;
/** How long a word about an entry that was taken stays once the field has lost the focus, ms. */
const SAID_FOR = 5000;

export interface PartFieldOptions<P extends string> {
  label: string;
  /** What the field sets, for its accessible name and tooltip and, unless `buttons` says otherwise, its buttons'. */
  name: string;
  buttons?: string;
  mark?: string;
  inputClass?: string;
  /** The part picked to begin with. */
  part: P;
  inputMode?: StepperOptions['inputMode'];
  gesture?(open: boolean): void;
}

export interface Shown<P extends string> {
  text: string;
  parts: readonly ShownPart<P>[];
}

export abstract class PartField<P extends string, S extends Shown<P>> extends Stepper {
  /** The value: s, or in the field's unit. */
  protected t = NaN;
  protected picked: P;
  /** Why the last entry or step was refused, or where it stopped. */
  protected readonly said = el('div', { className: 'ui-time-said', role: 'status' });
  private saidTimer: ReturnType<typeof setTimeout> | undefined;
  /** The mouse is down in the text: a new value waits, or the selection being made would jump. */
  private pressed = false;

  constructor(o: PartFieldOptions<P>, protected now: S) {
    super({ label: o.label, name: o.buttons ?? o.name, mark: o.mark, title: o.name, inputClass: o.inputClass ?? '', inputMode: o.inputMode ?? 'text', gesture: o.gesture });
    this.picked = o.part;
    const box = el('span', { className: 'ui-time-box' });
    this.input.replaceWith(box);
    box.append(this.input);
    this.root.classList.add('ui-time');
    this.root.append(this.said);
    this.wireParts();
    // The tooltips say the value in other words: worked out when one is about to show, not for every frame of a clock.
    this.root.addEventListener('pointerenter', () => this.tips());
    this.root.addEventListener('pointerleave', () => { if (!this.typed && document.activeElement !== this.input) this.say(null); });
    this.input.addEventListener('focus', () => this.tips());
  }

  /** How much a step of a part is, in words. */
  protected abstract partStep(part: P): string;
  /** Change by n of a part. Returns what there is to say about it. */
  protected abstract stepped(part: P, n: number): string | null | void;
  /** A typed or pasted value, or null when it is none. */
  protected abstract read(text: string): number | null;
  /** What to say of a text that is no value. */
  protected abstract unread(): string;
  /** Set it to a typed value. Returns why not, if it is refused. */
  protected abstract typedIn(t: number): string | null | void;
  protected abstract tips(): void;

  /** The part a step goes by. */
  protected get part(): P {
    return partIn(this.now.parts, this.picked).part;
  }

  /** The part to the left (-1) or right of the one picked, or that one at the end. */
  protected beside(way: -1 | 1): P {
    const { parts } = this.now;
    const k = parts.indexOf(partIn(parts, this.picked)) + way;
    return parts[Math.max(0, Math.min(parts.length - 1, k))].part;
  }

  /** Whether a click in the box is on the text, and so picks a part. */
  protected onText(_e: MouseEvent): boolean {
    return true;
  }

  /** What is marked in the text while the field has the focus. */
  protected marked(): { from: number; to: number } {
    return partIn(this.now.parts, this.picked);
  }

  /** Whether a pasted text goes over the part marked, not in place of the whole value. */
  protected overPart(text: string): boolean {
    return /^\s*\d*\s*$/.test(text);
  }

  /** The value it stands at. */
  get value(): number {
    return this.t;
  }

  /** Out of reach: just the value. */
  setDisabled(on: boolean): void {
    this.input.disabled = on;
    this.root.inert = on;
  }

  protected showParts(now: S): void {
    this.now = now;
    this.show(now.text);
    this.sayPart();
  }

  protected size(e: Mods): number {
    return e.shiftKey ? SHIFT_STEPS : 1;
  }

  protected step(n: number): void {
    this.say(this.stepped(this.part, n));
    this.selectPart();
  }

  protected take(text: string): boolean {
    if (text.trim() === this.shown) return true; // (typed back to what it was: the digits not shown stay too)
    const t = this.read(text);
    const why = t === null ? this.unread() : this.typedIn(t);
    if (why) this.say(why);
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

  protected say(why: string | null | void): void {
    clearTimeout(this.saidTimer);
    this.saidTimer = undefined;
    setText(this.said, why ?? '');
  }

  /** Say something about an entry that was taken: it outlasts the focus that Enter gives up. */
  protected sayFor(text: string): void {
    this.say(text);
    this.saidTimer = setTimeout(() => this.say(null), SAID_FOR);
  }

  /** The part picked is the one marked, while the field has the focus. */
  private selectPart(): void {
    if (document.activeElement !== this.input || this.typed || !this.now.parts.length) return;
    const p = this.marked();
    this.input.setSelectionRange(p.from, p.to);
  }

  private sayPart(): void {
    this.sayStep(this.partStep(this.part));
  }

  protected pick(part: P): void {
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
    i.addEventListener('blur', () => { if (!this.typed && !this.saidTimer) this.say(null); });
    // (After what gave it the focus is done: a script that selects all is about to type a whole value. A press of the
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
      if (!this.typed && this.now.parts.length && document.activeElement === i && i.selectionStart === i.selectionEnd) this.pick(partAt(this.now.parts, i.selectionStart ?? 0));
    };
    i.addEventListener('click', (e) => {
      if (!this.onText(e)) return this.selectPart();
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
      if (this.now.parts.length) this.pick(this.beside(e.key === 'ArrowLeft' ? -1 : 1));
    });
    i.addEventListener('paste', (e) => {
      // A whole value takes the place of the whole text, not of the part marked in it.
      const text = e.clipboardData?.getData('text') ?? '';
      if (this.typed || this.overPart(text) || this.read(text) === null) return;
      e.preventDefault();
      i.value = text.trim();
      i.dispatchEvent(new Event('input'));
    });
    // − and + leave the focus in the text, where it shows the part they change.
    for (const b of [this.dec, this.inc]) b.addEventListener('mousedown', (e) => { if (document.activeElement === i) e.preventDefault(); });
  }
}
