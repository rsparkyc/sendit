/** Small controls the planner's panes share: labeled fields, the closest-approach distance, the pass side, progress. */
import { el } from './dom';
import { BODIES } from './physics';
import { PASS_SIDES } from './transfer';
import { bodyRadius, distanceMode, onDistanceMode } from './units';

export function button(text: string, onClick: () => void, cls = ''): HTMLButtonElement {
  const b = el('button', { className: `btn pl-btn ${cls}`, textContent: text, type: 'button' });
  b.onclick = onClick;
  return b;
}

export function field2(label: string, ctl: HTMLElement): HTMLElement {
  return el('label', { className: 'pl-field' }, el('span', { textContent: label }), ctl);
}

export function dateInput(title: string, v: string): HTMLInputElement {
  return el('input', { type: 'date', className: 'pl-input', title, value: v });
}

/**
 * A closest-approach distance field that follows the View setting (units.ts): altitude above the
 * surface, or radius from the center. The value shown is converted when the setting changes; `metersAlt`
 * always returns the altitude the planner works with.
 */
export class FlybyDistance {
  readonly input: HTMLInputElement;
  readonly label = el('span');
  readonly root: HTMLElement;
  private mode = distanceMode();
  constructor(defaultAltKm: string, private readonly body: () => string) {
    this.input = numIn('Closest-approach altitude, km', defaultAltKm, '10');
    this.root = el('label', { className: 'pl-field' }, this.label, this.input);
    this.sync();
    onDistanceMode(() => {
      const v = Number(this.input.value);
      const R = bodyRadius(this.body()) / 1e3;
      const next = distanceMode();
      if (next !== this.mode && this.input.value.trim() !== '' && Number.isFinite(v)) this.input.value = String(Math.round(next === 'radius' ? v + R : v - R));
      this.mode = next;
      this.sync();
    });
  }
  private sync(): void {
    const radius = this.mode === 'radius';
    this.input.title = radius ? 'Closest-approach radius, km' : 'Closest-approach altitude, km';
    this.input.setAttribute('aria-label', this.input.title);
    this.label.textContent = radius ? 'Radius, km' : 'Altitude, km';
  }
  setMeters(alt: number): void {
    this.input.value = String(Math.round((this.mode === 'radius' ? alt + bodyRadius(this.body()) : alt) / 1e3));
  }
  /** The requested closest approach as an altitude above the surface, m. */
  metersAlt(): number {
    const v = Number(this.input.value) * 1e3;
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
  readonly select = el('select', { className: 'pl-input', title: 'Pass side' });
  readonly angle = numIn('Pass side angle, deg (0 prograde, 90 south, 180 retrograde, 270 north)', '0', '0.1');
  readonly angleField = field2('Side angle, deg', this.angle);
  private chain: ChainSide[] = [];
  constructor() {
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
    if (t !== null) this.angle.value = String(Math.round(t * 10) / 10);
  }
  private preset(v: string): number | null {
    if (v.startsWith('chain:')) return this.chain[Number(v.slice(6))]?.theta ?? null;
    return PASS_SIDES.find((s) => s.value === v)?.theta ?? null;
  }
  /** Side angle in degrees, null to keep the current side, NaN for an invalid angle. */
  theta(): number | null {
    if (this.select.value !== 'angle') return this.preset(this.select.value);
    const a = this.angle.value.trim() === '' ? NaN : Number(this.angle.value);
    return Number.isFinite(a) ? ((a % 360) + 360) % 360 : NaN;
  }
}

export function numIn(title: string, v: string, step = 'any'): HTMLInputElement {
  return el('input', { type: 'number', className: 'pl-input', title, value: v, step, inputMode: 'decimal' });
}

export class Progress {
  readonly root = el('div', { className: 'pl-progress' });
  private readonly bar = el('div', { className: 'pl-bar' });
  private readonly text = el('div', { className: 'pl-ptext' });
  constructor(onCancel: () => void) {
    const cancel = button('Cancel', onCancel, 'bad');
    this.root.append(el('div', { className: 'pl-track' }, this.bar), this.text, cancel);
    this.hide();
  }
  show(label: string, done: number, total: number): void {
    this.root.style.display = '';
    this.bar.style.width = `${total > 0 ? Math.round((100 * done) / total) : 0}%`;
    this.text.textContent = label;
  }
  hide(): void {
    this.root.style.display = 'none';
  }
}
