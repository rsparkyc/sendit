/** Small controls the planner's panes share: labeled fields, the closest-approach distance, the pass side, progress. */
import { el } from './dom';
import { BODIES } from './physics';
import type { MissionPlan } from './mission-layer';
import { tidy } from './editor';
import { followBurn } from './nodes';
import { NumberField, type Way } from './number-field';
import { wrapDegrees } from './number-parts';
import { lowPassText } from './low-pass';
import { lowestPass } from './lowest-pass';
import { TimeField } from './time-field';
import { PASS_SIDES } from './transfer';
import { bodyRadius, distanceMode, onDistanceMode } from './units';

export function button(text: string, onClick: () => void, cls = ''): HTMLButtonElement {
  const b = el('button', { className: `ui-btn ${cls}`, textContent: text, type: 'button' });
  b.onclick = onClick;
  return b;
}

export function field2(label: string, ctl: HTMLElement): HTMLElement {
  return el('label', { className: 'pl-field' }, el('span', { textContent: label }), ctl);
}

/** One tab of the planner: a part that scrolls over a footer that always shows. */
export function pane(cls: string, body: HTMLElement[], foot: HTMLElement[]): HTMLElement {
  return el('div', { className: cls }, el('div', { className: 'pl-scroll' }, ...body), el('div', { className: 'pl-foot' }, ...foot));
}

/** A part folded away behind its title; `foldNote` says in a few words what is in it. */
export function fold(title: string, ...children: HTMLElement[]): HTMLDetailsElement {
  return el('details', { className: 'ui-fold' }, el('summary', {}, title, el('span', { className: 'ui-fold-note' })), ...children);
}

export function foldNote(f: HTMLDetailsElement, text: string): void {
  f.querySelector('.ui-fold-note')!.textContent = text;
}

/**
 * A result box that knows which plan its numbers are for. The plan can be edited on the map while the planner is
 * open: the result then says so and, if it can be worked out again, offers that. Undo back to its plan and it is
 * current again.
 */
export class Stale {
  private plan: MissionPlan | null = null;
  private last: MissionPlan | null = null;
  private burn = -1;
  private at: number | null = null;
  private redo: ((burn: number) => void) | null = null;
  private readonly note = el('div', { className: 'pl-stale', role: 'status' });
  constructor(readonly out: HTMLElement) {}

  /** What the box shows now is for `plan`; `redo` works it out again for burn `burn`, wherever that is by then. */
  of(plan: MissionPlan, burn = -1, redo: ((burn: number) => void) | null = null): void {
    this.plan = this.last = plan;
    this.burn = this.at = burn;
    this.redo = redo;
    this.mark('');
  }

  /** The plan is `plan` now. `aged`: another reason the numbers are out of date, in a sentence. */
  check(plan: MissionPlan, aged = ''): void {
    if (!this.plan || !this.last) return;
    if (plan === this.plan) this.at = this.burn;
    else if (this.at !== null && this.burn >= 0 && plan !== this.last) this.at = followBurn(this.last.burns, plan.burns, this.at);
    this.last = plan;
    this.mark(plan !== this.plan ? 'The plan has changed since.' : aged);
  }

  clear(): void {
    this.plan = null;
    this.out.classList.remove('stale');
    this.out.replaceChildren();
  }

  /** A message about no plan in particular. */
  show(html: string): void {
    this.clear();
    this.out.innerHTML = html;
  }

  private mark(why: string): void {
    this.out.classList.toggle('stale', why !== '');
    if (!why) return this.note.remove();
    const again = this.redo !== null && this.at !== null;
    // Called on every step of a drag or of the clock: leave a button being pressed alone.
    if (this.note.parentElement === this.out && this.note.dataset.shows === why + again) return;
    this.note.dataset.shows = why + again;
    this.note.replaceChildren(el('span', { textContent: why }), ...(again ? [button('Recalculate', () => { if (this.at !== null) this.redo?.(this.at); })] : []));
    this.out.prepend(this.note);
  }
}

/** A day the planner works with (timefmt.ts dayStart); `changed` once the player has set another. */
export function dayField(label: string, name: string, t: number, changed: () => void): TimeField {
  const f: TimeField = new TimeField({ label, name, precision: 'day', part: 'day', set: (x) => { f.setValue(x); changed(); } });
  f.setValue(t);
  return f;
}

/** Altitudes above the surface, m. */
export interface FlybyDistanceOptions {
  /** What it is of, if not a closest approach: "Periapsis". */
  name?: string;
  /** Where a step down stops, if not at the surface, and what that is. */
  lowest?(): number;
  lowestIs?(): string;
  /** Why it cannot be this. (Without it: not below the surface.) */
  refuse?(alt: number, dir: Way): string | null;
  set?(alt: number, dir: Way): void;
  gesture?(open: boolean): void;
}

/**
 * A distance field, of a closest approach unless `name` says otherwise, that follows the View setting (units.ts): altitude above the
 * surface, or radius from the center. The value shown is converted when the setting changes; `metersAlt`
 * always returns the altitude the planner works with.
 */
export class FlybyDistance {
  readonly field: NumberField;
  readonly label = el('span');
  readonly root: HTMLElement;
  private mode = distanceMode();
  private called: string;
  /** Says that the altitude is too low, where one may be (without `refuse`): goes under the field. */
  readonly low = el('div', { className: 'pl-warn pl-lowpass', role: 'status', hidden: true });
  /** Set by the player: from then on it is theirs, and only said to be too low. */
  private own = false;
  constructor(private readonly defaultAltKm: number, private readonly body: () => string, private readonly o: FlybyDistanceOptions = {}) {
    this.called = o.name ?? '';
    this.field = new NumberField({
      label: '', name: 'Closest-approach altitude, km', unit: 'km', digits: [0, 3], step: 1, compact: true, grouped: true, gesture: o.gesture,
      limits: (dir) => [dir ? this.surface() + (o.lowest?.() ?? 0) / 1e3 : -Infinity, Infinity], least: () => o.lowestIs?.() ?? 'the surface',
      refuse: (km, dir) => (o.refuse ? o.refuse(this.altOf(km), dir) : km >= this.surface() ? null : 'It cannot be below the surface.'),
      set: (km, dir) => {
        this.field.setValue(km);
        this.own = true;
        this.check();
        o.set?.(this.altOf(km), dir);
      },
    });
    this.field.setValue(defaultAltKm);
    this.root = el('label', { className: 'pl-field' }, this.label, this.field.root);
    this.sync();
    onDistanceMode(() => {
      const next = distanceMode();
      if (next !== this.mode) this.field.setValue(tidy(this.field.value + (next === 'radius' ? 1 : -1) * (bodyRadius(this.body()) / 1e3)));
      this.mode = next;
      this.sync();
      this.check();
    });
  }
  /** What the surface is in the field, km. */
  private surface(): number {
    return this.mode === 'radius' ? bodyRadius(this.body()) / 1e3 : 0;
  }
  private sync(): void {
    const radius = this.mode === 'radius';
    this.field.rename(`${this.called || 'Closest-approach'} ${radius ? 'radius' : 'altitude'}, km`);
    this.label.textContent = this.called ? `${this.called} ${radius ? 'radius' : 'alt'}` : radius ? 'Radius' : 'Altitude';
  }
  /** Another body: the altitude to begin with is one that is safe there; one the player has set stays, and is said to be too low. */
  bodyChanged(): void {
    if (!this.own && !this.o.refuse) this.show(Math.max(this.defaultAltKm * 1e3, lowestPass(this.body())));
    this.check();
  }
  private check(): void {
    if (this.o.refuse) return;
    const text = this.body() ? lowPassText(this.body(), this.metersAlt()) : null;
    this.low.hidden = !text;
    if (this.low.textContent !== (text ?? '')) this.low.textContent = text ?? '';
  }
  /** Call it something else. */
  rename(name: string): void {
    this.called = name;
    this.sync();
  }
  setMeters(alt: number): void {
    this.show(Math.round(alt / 1e3) * 1e3);
  }
  /** The same, with what is finer than a kilometer. */
  show(alt: number): void {
    this.field.setValue(tidy(alt / 1e3 + this.surface()));
    this.check();
  }
  /** The requested closest approach as an altitude above the surface, m; not a number while the field holds none. */
  metersAlt(): number {
    return this.altOf(this.field.entered);
  }
  private altOf(km: number): number {
    const v = km * 1e3;
    return this.mode === 'radius' ? v - bodyRadius(this.body()) : v;
  }
}

/** A flyby chain's pass sides: per flyby, the side that turns toward the next body. */
export interface ChainSide { body: string; next: string; theta: number }

/**
 * Pass-side choice for the corrector: the presets (transfer.ts PASS_SIDES), "toward <next body>"
 * for each flyby of the last Flyby chain result (its required turn, planning/flyby.ts turnSide),
 * or any angle typed in. Picking a preset or a chain side fills the angle field, so Angle starts
 * from it.
 */
export class PassSidePicker {
  readonly select = el('select', { className: 'ui-input', title: 'Pass side' });
  readonly angle: NumberField = new NumberField({
    label: '', name: 'Pass side angle, deg (0 prograde, 90 south, 180 retrograde, 270 north)', unit: '°', digits: [1, 2], step: 0, compact: true, optional: true,
    set: (v, dir) => this.angle.setValue(dir ? wrapDegrees(v) : v),
  });
  readonly angleField = field2('Side angle', this.angle.root);
  private chain: ChainSide[] = [];
  constructor() {
    this.angle.setValue(0);
    this.fill();
    this.select.addEventListener('change', () => this.sync());
    this.sync();
  }
  setChain(sides: ChainSide[]): void {
    const keep = this.select.value;
    this.chain = sides;
    this.fill();
    this.select.value = [...this.select.options].some((o) => o.value === keep) ? keep : 'keep';
    this.sync();
  }
  private fill(): void {
    const name = (id: string) => BODIES.find((b) => b.id === id)?.name ?? id;
    this.select.replaceChildren(
      ...PASS_SIDES.map((s) => el('option', { value: s.value, textContent: s.label })),
      ...this.chain.map((c, i) => el('option', { value: `chain:${i}`, textContent: `${name(c.body)} pass toward ${name(c.next)} (chain, ${c.theta.toFixed(1)}°)` })),
      el('option', { value: 'angle', textContent: 'Angle…' }));
  }
  private sync(): void {
    const v = this.select.value;
    this.angleField.style.display = v === 'angle' ? '' : 'none';
    const t = this.preset(v);
    if (t !== null) this.angle.setValue(Math.round(t * 10) / 10);
  }
  private preset(v: string): number | null {
    if (v.startsWith('chain:')) return this.chain[Number(v.slice(6))]?.theta ?? null;
    return PASS_SIDES.find((s) => s.value === v)?.theta ?? null;
  }
  /** Side angle in degrees, null to keep the current side, NaN for an invalid angle. */
  theta(): number | null {
    if (this.select.value !== 'angle') return this.preset(this.select.value);
    const a = this.angle.entered;
    return Number.isFinite(a) ? ((a % 360) + 360) % 360 : NaN;
  }
}

export class Progress {
  readonly root = el('div', { className: 'pl-progress' });
  private readonly bar = el('div', { className: 'pl-bar' });
  private readonly text = el('div', { className: 'pl-ptext' });
  private wait: ReturnType<typeof setTimeout> | null = null;
  constructor(onCancel: () => void) {
    const cancel = button('Cancel', onCancel);
    this.root.append(el('div', { className: 'pl-track' }, this.bar), this.text, cancel);
    this.hide();
  }
  show(label: string, done: number, total: number): void {
    // Most jobs are over at once: only one that takes a while gets a bar.
    this.wait ??= setTimeout(() => { this.root.style.display = ''; }, 250);
    this.bar.style.width = `${total > 0 ? Math.round((100 * done) / total) : 0}%`;
    this.text.textContent = label;
  }
  hide(): void {
    if (this.wait !== null) clearTimeout(this.wait);
    this.wait = null;
    this.root.style.display = 'none';
  }
}
