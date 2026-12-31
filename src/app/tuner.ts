/**
 * A stepper row (window.css `ui-step`): one line for one exact value.
 *
 *   ● label | 0 ± | [value] | −  1 m/s  +      (0 and ± for signed values only, seen on hover and keyboard focus)
 *
 *  - the field takes direct entry (Enter or leaving it commits, Escape takes back what was typed). While it has the
 *    focus, Arrow Up / Down and the mouse wheel step it; a wheel over a field without the focus scrolls the panel;
 *  - − and + step once and repeat while held;
 *  - the label is dragged sideways: one step per 12 px, so a long drag is coarse and a short one fine. A click on it
 *    goes to the field.
 *
 * How much a step is comes from the StepChoice the rows share; Shift takes the next larger size and Alt the next
 * smaller for one click, key, wheel turn or drag.
 *
 * `Stepper` is what such a row does whatever its value is; `Tuner` is the row for a number, `TimeField` (time-field.ts)
 * the one for a point in time.
 */
import { button, el } from './dom';
import { DragSteps, levelOf, WheelSteps } from './step';

export type Mods = { shiftKey: boolean; altKey: boolean };

/** The step size chosen for a set of rows, smallest first; each view is a switch showing the sizes. */
export class StepChoice {
  private readonly listeners: (() => void)[] = [];
  private delivered = 0;

  /** `unit` goes after a size in the rows and tooltips; the switch has the bare numbers. `chosen`: the index to start with. */
  constructor(private readonly sizes: readonly number[], private readonly unit: string, private chosen: number) {}

  /** The size of one click, key or drag with these keys held. */
  size(e: Mods): number {
    return this.sizes[levelOf(e, this.chosen, this.sizes.length)];
  }

  /** The chosen size in words, e.g. "0.01 m/s". */
  get text(): string {
    return this.textOf(this.chosen);
  }

  private textOf(k: number): string {
    return `${this.sizes[k]} ${this.unit}`;
  }

  /** How closely what the rows set is carried out (1σ): the tooltips of smaller steps say so. */
  setDelivered(v: number): void {
    if (v === this.delivered) return;
    this.delivered = v;
    this.changed();
  }

  onChange(f: () => void): void {
    this.listeners.push(f);
  }

  private changed(): void {
    for (const f of this.listeners) f();
  }

  private hint(k: number): string {
    const key = k === this.chosen + 1 ? ' (Shift: for one click, key or drag)' : k === this.chosen - 1 ? ' (Alt: for one click, key or drag)' : '';
    const fine = this.sizes[k] < this.delivered ? `. For tuning the projection: finer than this burn is flown, ±${this.delivered.toPrecision(2)} ${this.unit} (1σ)` : '';
    return `Steps of ${this.textOf(k)}${key}${fine}`;
  }

  view(): HTMLElement {
    const btns = this.sizes.map((v, k) => {
      const b = el('button', { type: 'button', textContent: String(v) });
      b.onclick = () => {
        this.chosen = k;
        this.changed();
      };
      return b;
    });
    const sync = () => btns.forEach((b, k) => {
      b.setAttribute('aria-pressed', String(k === this.chosen));
      b.title = this.hint(k);
    });
    this.onChange(sync);
    sync();
    const root = el('div', { className: 'ui-seg steps' }, ...btns);
    root.setAttribute('role', 'group');
    root.setAttribute('aria-label', `Step size, ${this.unit}`);
    return root;
  }
}

export interface StepperOptions {
  label: string;
  /** What the buttons' accessible names call it, when the label alone is not enough. */
  name?: string;
  /** Color of the mark before the label: the value's own on the map, if it has one there. */
  mark?: string;
  /** Accessible name / tooltip of the input (also what tests select by). */
  title: string;
  inputClass: string;
  inputMode: 'decimal' | 'text';
  /**
   * A pointer interaction starts (true) or ends (false): pressing − or + until the pointer leaves it (so a hold, or a
   * burst of clicks on it, is one interaction however slow), or a drag of the label. The editor groups the undo
   * history by it.
   */
  gesture?(open: boolean): void;
}

export interface TunerOptions extends StepperOptions {
  choice: StepChoice;
  /** Change by delta (one nudge or a drag increment). */
  nudge(delta: number): void;
  /** Direct entry; return an error message or null. */
  commit(text: string): string | null;
  /** Negate (signed values only). */
  negate?(): void;
  /** Reset to zero (signed values only). */
  zero?(): void;
}

/** A step of a thousand or more, which is a power of ten: 10k, 1M. */
const short = (digits: string): string => {
  const [n, sign] = ([[1e9, 'G'], [1e6, 'M'], [1e3, 'k']] as const).find(([k]) => Number(digits) >= k)!;
  return `${Number(digits) / n}${sign}`;
};

export abstract class Stepper {
  readonly root: HTMLElement;
  readonly input: HTMLInputElement;
  protected readonly dec: HTMLButtonElement;
  protected readonly inc: HTMLButtonElement;
  private readonly name: string;
  private readonly amount = el('span', { className: 'ui-step-amount' });
  private stepSaid = '';
  private readonly labelText: HTMLElement;
  /** The value as last set. */
  protected shown = '';
  /** Something was typed since it was shown. It counts even when it reads the same: the field shows a rounded value, and a typed 0 is 0. */
  protected typed = false;
  private pending = 0;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly opts: StepperOptions) {
    const o = opts;
    this.name = o.name ?? o.label;
    this.input = el('input', { type: 'text', title: o.title, className: `ui-input ${o.inputClass}`, inputMode: o.inputMode, enterKeyHint: 'done', spellcheck: false, autocomplete: 'off' });
    this.input.setAttribute('aria-label', o.title);
    this.wireInput();
    this.labelText = el('span', { textContent: o.label });
    const label = el('span', { className: 'ui-step-label', title: 'Drag sideways to change it' }, this.labelText);
    if (o.mark) {
      label.style.setProperty('--mark', o.mark);
      label.prepend(el('i', { className: 'ui-step-mark' }));
    }
    this.wireScrub(label);
    this.dec = this.repeatButton(-1);
    this.inc = this.repeatButton(1);
    this.root = el('div', { className: 'ui-step' }, label, this.input, this.dec, this.amount, this.inc);
  }

  /** One step with these keys held. */
  protected abstract size(e: Mods): number;
  /** Change by this much: a step, or the steps of a drag or a wheel together. */
  protected abstract step(total: number): void;
  /** Take what was typed; false when it is not a value. */
  protected abstract take(text: string): boolean;

  /** Say how much a step is. In the row there is room for “100M km” and “0.001 m/s” (window.css `.ui-step-amount`): thousands are said short, 10k km. */
  protected sayStep(text: string): void {
    if (this.stepSaid === text) return;
    this.stepSaid = text;
    this.amount.textContent = text.replace(/^\d{4,}/, short);
    this.dec.setAttribute('aria-label', `${this.name}: −${text}`);
    this.inc.setAttribute('aria-label', `${this.name}: +${text}`);
  }

  setLabel(t: string): void {
    if (this.labelText.textContent !== t) this.labelText.textContent = t;
  }

  /** Show a text; one being typed is left alone. */
  protected show(text: string): void {
    this.shown = text;
    if (!this.typed || document.activeElement !== this.input) this.write();
  }

  protected write(): void {
    if (this.input.value !== this.shown) this.input.value = this.shown;
    this.input.removeAttribute('aria-invalid');
    this.typed = false;
    if (this.cut) this.sayCut();
  }

  /** What the tooltip begins with while the box is too narrow for its text: all of it. */
  private cut = '';
  private sayCut(): void {
    const i = this.input;
    const rest = i.title.startsWith(this.cut) ? i.title.slice(this.cut.length) : i.title;
    this.cut = i.scrollWidth > i.clientWidth ? `${i.value} · ` : '';
    if (i.title !== this.cut + rest) i.title = this.cut + rest;
  }

  /** Take what was typed, if anything was; false when it is not a value. */
  protected commit(): boolean {
    if (this.typed && !this.take(this.input.value)) {
      this.input.setAttribute('aria-invalid', 'true');
      return false;
    }
    this.write();
    return true;
  }

  /** Steps of a drag or a wheel, gathered so the flight is not worked out anew for each. */
  private queue(delta: number): void {
    this.pending += delta;
    this.flushTimer ??= setTimeout(() => this.flush(), 70);
  }

  protected flush(): void {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    const d = this.pending;
    this.pending = 0;
    if (d !== 0) this.step(d);
  }

  private wireInput(): void {
    const i = this.input;
    i.addEventListener('input', () => { this.typed = true; });
    i.addEventListener('pointerenter', () => this.sayCut()); // (after PartField's tooltip, which its root's makes)
    i.addEventListener('change', () => this.commit());
    i.addEventListener('blur', () => this.flush());
    i.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        if (this.commit()) i.blur(); // (else it stays, to be put right or taken back)
      } else if (e.key === 'Escape' && this.typed) {
        // (The first Escape only takes back the typing; the next one is the window's or the map's.)
        e.stopPropagation();
        this.write();
      } else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        e.stopPropagation();
        if (this.commit()) this.step((e.key === 'ArrowUp' ? 1 : -1) * this.size(e));
      }
    });
    let wheel = new WheelSteps();
    i.addEventListener('focus', () => { wheel = new WheelSteps(); });
    i.addEventListener('wheel', (e) => {
      if (document.activeElement !== i || e.ctrlKey || e.metaKey) return;
      e.preventDefault();
      const steps = wheel.turn(e);
      if (steps !== 0 && this.commit()) this.queue(steps * this.size(e));
    }, { passive: false });
  }

  private repeatButton(sign: 1 | -1): HTMLButtonElement {
    const b = button(sign < 0 ? '−' : '+', null, `icon ui-step-btn ${sign < 0 ? 'dec' : 'inc'}`);
    let timer: ReturnType<typeof setTimeout> | null = null;
    let fired = false;
    let open = false;
    let pointer = -1;
    /** Where the button was when it was pressed, until it is let go. */
    let held: DOMRect | null = null;
    const inside = (r: DOMRect, e: PointerEvent) => e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
    // A step can change the height of what is above, and move the button away under a pointer that has not moved (#304):
    // while it is held, the place it was pressed at counts as well.
    const off = (e: PointerEvent) => !inside(b.getBoundingClientRect(), e) && !(held && inside(held, e));
    const stop = () => {
      if (timer) clearTimeout(timer);
      timer = null;
      held = null;
    };
    const close = () => {
      stop();
      if (!open) return;
      open = false;
      this.opts.gesture?.(false);
      document.removeEventListener('pointerdown', elsewhere, true);
      document.removeEventListener('pointermove', move, true);
      for (const t of ['pointerup', 'pointercancel'] as const) window.removeEventListener(t, release, true);
      window.removeEventListener('blur', close);
    };
    // Also ends when the player presses anywhere else (covers a button hidden under a resting pointer).
    const elsewhere = (e: PointerEvent) => {
      if (e.target instanceof Node && b.contains(e.target)) return;
      close();
    };
    // The pointer has slid off; or it was let go where the page did not hear of it.
    const move = (e: PointerEvent) => {
      if (e.pointerId === pointer && (off(e) || (held && !(e.buttons & 1)))) close();
    };
    const release = (e: PointerEvent) => {
      if (e.pointerId !== pointer) return;
      stop();
      if (e.type === 'pointercancel' || off(e)) close();
    };
    /** It is no button to hold any more: taken away, hidden, or out of reach. */
    const gone = () => !b.isConnected || b.disabled || !b.getClientRects().length || !!b.closest('[inert]');
    // (What is typed in this field counts first; it still has the focus if the button does not take it.)
    const fire = (e: Mods) => {
      if (document.activeElement !== this.input || this.commit()) this.step(sign * this.size(e));
    };
    b.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      stop();
      fired = false;
      pointer = e.pointerId;
      held = b.getBoundingClientRect();
      if (!open) {
        this.opts.gesture?.(true);
        document.addEventListener('pointerdown', elsewhere, true);
        document.addEventListener('pointermove', move, true);
        for (const t of ['pointerup', 'pointercancel'] as const) window.addEventListener(t, release, true);
        window.addEventListener('blur', close);
      }
      open = true;
      const repeat = (delay: number) => {
        timer = setTimeout(() => {
          if (gone()) return close();
          fired = true;
          fire(e);
          // (The step can have ended it.)
          if (held) repeat(Math.max(60, delay * 0.8));
        }, delay);
      };
      repeat(450);
    });
    // Releasing stops the repeat but keeps the interaction open while the pointer stays on the button
    // (more clicks on it are the same burst); leaving the button or losing focus ends it.
    b.addEventListener('pointerleave', move);
    b.addEventListener('blur', close);
    // Click covers taps, mouse clicks and keyboard; skip it if holding already repeated.
    b.addEventListener('click', (e) => {
      stop();
      if (!fired) fire(e);
      fired = false;
    });
    return b;
  }

  private wireScrub(label: HTMLElement): void {
    let drag: { x: number; steps: DragSteps; id: number; moved: boolean } | null = null;
    label.addEventListener('pointerdown', (e) => {
      if (drag || (e.pointerType === 'mouse' && e.button !== 0)) return;
      // What is being typed somewhere is an edit of its own, before this one.
      if (document.activeElement instanceof HTMLInputElement) document.activeElement.blur();
      this.opts.gesture?.(true);
      drag = { x: e.clientX, steps: new DragSteps(), id: e.pointerId, moved: false };
      try {
        label.setPointerCapture(e.pointerId);
      } catch {
        /* synthetic */
      }
      this.root.classList.add('dragging');
      e.preventDefault();
    });
    label.addEventListener('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      if (e.clientX !== drag.x) drag.moved = true;
      const steps = drag.steps.move(e.clientX - drag.x);
      drag.x = e.clientX;
      if (steps !== 0) this.queue(steps * this.size(e));
    });
    const end = (e: PointerEvent) => {
      if (!drag || e.pointerId !== drag.id) return;
      const { moved } = drag;
      drag = null;
      this.root.classList.remove('dragging');
      this.flush();
      this.opts.gesture?.(false);
      if (!moved && e.type === 'pointerup') this.input.focus();
    };
    label.addEventListener('pointerup', end);
    label.addEventListener('pointercancel', end);
  }
}

export class Tuner extends Stepper {
  constructor(private readonly o: TunerOptions) {
    super(o);
    const quiet = (text: string, title: string, f: () => void) => button(text, f, 'icon', { title, ariaLabel: `${o.name ?? o.label}: ${title.toLowerCase()}` });
    // In the box, before the number, which keeps clear of them.
    const box = el('span', { className: 'ui-time-box' });
    this.input.replaceWith(box);
    if (o.zero && o.negate) box.append(el('span', { className: 'ui-step-quiet' }, quiet('0', 'Set to zero', () => o.zero!()), quiet('±', 'Flip sign', () => o.negate!())));
    box.append(this.input);
    const sync = () => this.sayStep(o.choice.text);
    o.choice.onChange(sync);
    sync();
  }

  setValue(text: string): void {
    this.show(text);
  }

  protected size(e: Mods): number {
    return this.o.choice.size(e);
  }

  protected step(total: number): void {
    this.o.nudge(total);
  }

  protected take(text: string): boolean {
    return this.o.commit(text) === null;
  }
}
