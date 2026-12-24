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
 * How much a step is comes from the StepChoice the rows share; Alt (fine) and Shift (coarse) go over it for one
 * click, key, wheel turn or drag.
 */
import { el } from './dom';
import { DragSteps, levelOf, WheelSteps, type StepLevel } from './step';

type Mods = { shiftKey: boolean; altKey: boolean };

/** The step size chosen for a set of rows; each view is a fine / medium / coarse switch showing it. */
export class StepChoice {
  private chosen: StepLevel = 1;
  private readonly listeners: (() => void)[] = [];

  /** `hints`: what fine, medium and coarse are, e.g. "0.1 m/s or 1 s". */
  constructor(private readonly hints: readonly [string, string, string]) {}

  get level(): StepLevel {
    return this.chosen;
  }

  onChange(f: () => void): void {
    this.listeners.push(f);
  }

  view(): HTMLElement {
    const names = ['Fine', 'Medium', 'Coarse'];
    const held = ['Alt: for one click, key or drag', '', 'Shift: for one click, key or drag'];
    const btns = names.map((n, k) => {
      const b = el('button', { type: 'button', textContent: n, title: `Steps of ${this.hints[k]}${held[k] ? ` (${held[k]})` : ''}` });
      b.onclick = () => {
        this.chosen = k as StepLevel;
        for (const f of this.listeners) f();
      };
      return b;
    });
    const sync = () => btns.forEach((b, k) => b.setAttribute('aria-pressed', String(k === this.chosen)));
    this.onChange(sync);
    sync();
    const root = el('div', { className: 'ui-seg' }, ...btns);
    root.setAttribute('role', 'group');
    root.setAttribute('aria-label', 'Step size');
    return root;
  }
}

export interface TunerOptions {
  label: string;
  /** What the buttons' accessible names call it, when the label alone is not enough. */
  name?: string;
  /** Color of the mark before the label: the value's own on the map. */
  mark?: string;
  /** Accessible name / tooltip of the input (also what tests select by). */
  title: string;
  inputClass: string;
  inputMode: 'decimal' | 'text';
  /** Fine, medium and coarse step. */
  levels: readonly [number, number, number];
  choice: StepChoice;
  /** Text of a step, e.g. "1 m/s" or "10 min". */
  levelText(v: number): string;
  /** Change by delta (one nudge or a drag increment). */
  nudge(delta: number): void;
  /** Direct entry; return an error message or null. */
  commit(text: string): string | null;
  /** Negate (signed values only). */
  negate?(): void;
  /** Reset to zero (signed values only). */
  zero?(): void;
  /**
   * A pointer interaction starts (true) or ends (false): pressing − or + until the pointer leaves it (so a hold, or a
   * burst of clicks on it, is one interaction however slow), or a drag of the label. The editor groups the undo
   * history by it.
   */
  gesture?(open: boolean): void;
}

export class Tuner {
  readonly root: HTMLElement;
  readonly input: HTMLInputElement;
  private readonly labelText: HTMLElement;
  /** The value as last set. */
  private shown = '';
  /** Something was typed since it was shown. It counts even when it reads the same: the field shows a rounded value, and a typed 0 is 0. */
  private typed = false;
  private pending = 0;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly o: TunerOptions) {
    const name = o.name ?? o.label;
    this.input = el('input', { type: 'text', title: o.title, className: `ui-input ${o.inputClass}`, inputMode: o.inputMode, enterKeyHint: 'done', spellcheck: false, autocomplete: 'off' });
    this.input.setAttribute('aria-label', o.title);
    this.wireInput();
    this.labelText = el('span', { textContent: o.label });
    const label = el('span', { className: 'ui-step-label', title: 'Drag sideways to change it' }, el('i', { className: 'ui-step-mark' }), this.labelText);
    if (o.mark) label.style.setProperty('--mark', o.mark);
    this.wireScrub(label);
    const quiet = (text: string, title: string, f: () => void) => {
      const b = el('button', { className: 'ui-btn icon', type: 'button', textContent: text, title });
      b.setAttribute('aria-label', `${name}: ${title.toLowerCase()}`);
      b.onclick = f;
      return b;
    };
    const signed = o.zero && o.negate ? el('span', { className: 'ui-step-quiet' }, quiet('0', 'Set to zero', () => o.zero!()), quiet('±', 'Flip sign', () => o.negate!())) : null;
    const dec = this.repeatButton(-1);
    const inc = this.repeatButton(1);
    const amount = el('span', { className: 'ui-step-amount' });
    const sync = () => {
      const t = o.levelText(o.levels[o.choice.level]);
      amount.textContent = t;
      dec.setAttribute('aria-label', `${name}: −${t}`);
      inc.setAttribute('aria-label', `${name}: +${t}`);
    };
    o.choice.onChange(sync);
    sync();
    this.root = el('div', { className: 'ui-step' }, label, signed, this.input, dec, amount, inc);
  }

  setLabel(t: string): void {
    if (this.labelText.textContent !== t) this.labelText.textContent = t;
  }

  /** Show a value; text being typed is left alone. */
  setValue(text: string): void {
    this.shown = text;
    if (!this.typed || document.activeElement !== this.input) this.write();
  }

  private write(): void {
    if (this.input.value !== this.shown) this.input.value = this.shown;
    this.input.removeAttribute('aria-invalid');
    this.typed = false;
  }

  /** Take what was typed, if anything was; false when it is not a value. */
  private commit(): boolean {
    if (this.typed && this.o.commit(this.input.value)) {
      this.input.setAttribute('aria-invalid', 'true');
      return false;
    }
    this.write();
    return true;
  }

  private delta(sign: number, e: Mods): number {
    return sign * this.o.levels[levelOf(e, this.o.choice.level)];
  }

  /** Steps of a drag or a wheel, gathered so the flight is not worked out anew for each. */
  private queue(delta: number): void {
    this.pending += delta;
    this.flushTimer ??= setTimeout(() => this.flush(), 70);
  }

  private flush(): void {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    const d = this.pending;
    this.pending = 0;
    if (d !== 0) this.o.nudge(d);
  }

  private wireInput(): void {
    const i = this.input;
    i.addEventListener('input', () => { this.typed = true; });
    i.addEventListener('change', () => this.commit());
    i.addEventListener('blur', () => this.flush());
    i.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        this.commit();
        i.blur();
      } else if (e.key === 'Escape' && this.typed) {
        // (The first Escape only takes back the typing; the next one is the window's or the map's.)
        e.stopPropagation();
        i.value = this.shown;
        i.dispatchEvent(new Event('input')); // (what the panel said about the text goes with it)
        this.write();
      } else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        e.stopPropagation();
        if (this.commit()) this.o.nudge(this.delta(e.key === 'ArrowUp' ? 1 : -1, e));
      }
    });
    let wheel = new WheelSteps();
    i.addEventListener('focus', () => { wheel = new WheelSteps(); });
    i.addEventListener('wheel', (e) => {
      if (document.activeElement !== i || e.ctrlKey || e.metaKey) return;
      e.preventDefault();
      const steps = wheel.turn(e);
      if (steps !== 0 && this.commit()) this.queue(this.delta(steps, e));
    }, { passive: false });
  }

  private repeatButton(sign: 1 | -1): HTMLButtonElement {
    const b = el('button', { className: `ui-btn icon ui-step-btn ${sign < 0 ? 'dec' : 'inc'}`, type: 'button', textContent: sign < 0 ? '−' : '+' });
    let timer: ReturnType<typeof setTimeout> | null = null;
    let fired = false;
    let open = false;
    const stop = () => {
      if (timer) clearTimeout(timer);
      timer = null;
    };
    const close = () => {
      stop();
      if (open) this.o.gesture?.(false);
      open = false;
      document.removeEventListener('pointerdown', elsewhere, true);
    };
    // Also ends when the player presses anywhere else (covers a button hidden under a resting pointer).
    const elsewhere = (e: PointerEvent) => {
      if (e.target instanceof Node && b.contains(e.target)) return;
      close();
    };
    const fire = (e: Mods) => this.o.nudge(this.delta(sign, e));
    b.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      fired = false;
      if (!open) {
        this.o.gesture?.(true);
        document.addEventListener('pointerdown', elsewhere, true);
      }
      open = true;
      const repeat = (delay: number) => {
        timer = setTimeout(() => {
          fired = true;
          fire(e);
          repeat(Math.max(60, delay * 0.8));
        }, delay);
      };
      repeat(450);
    });
    // Releasing stops the repeat but keeps the interaction open while the pointer stays on the button
    // (more clicks on it are the same burst); leaving the button or losing focus ends it.
    b.addEventListener('pointerup', stop);
    for (const ev of ['pointerleave', 'pointercancel', 'blur']) b.addEventListener(ev, close);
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
      this.o.gesture?.(true);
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
      if (steps !== 0) this.queue(this.delta(steps, e));
    });
    const end = (e: PointerEvent) => {
      if (!drag || e.pointerId !== drag.id) return;
      const { moved } = drag;
      drag = null;
      this.root.classList.remove('dragging');
      this.flush();
      this.o.gesture?.(false);
      if (!moved && e.type === 'pointerup') this.input.focus();
    };
    label.addEventListener('pointerup', end);
    label.addEventListener('pointercancel', end);
  }
}
