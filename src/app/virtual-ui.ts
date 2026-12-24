/** The Target window's part about the virtual orbit (#265): make one, shape it on the map or by numbers, remove it. */
import { el, fillBodySelect, setText, setValue } from './dom';
import { keptFold } from './folds';
import { BODIES, bodyIndex } from './physics';
import { button, foldNote } from './planner-widgets';
import { span } from './readouts';
import { VIRTUAL, withThe } from './target';
import { bodyRadius, distanceMode, fromCenter } from './units';
import type { VirtualOrbitMap } from './virtual-map';
import { limits, setEnd, tilt, turnNode, turnPeriapsis, wrap360, type VirtualOrbit } from './virtual-orbit';

export interface VirtualActions {
  /** The time cursor, s. */
  t(): number;
  reach(i: number): number;
  pole(i: number, t: number): readonly number[];
  target(): string;
  create(): void;
  remove(): void;
}

type Field = 'rp' | 'ra' | 'incDeg' | 'raanDeg' | 'argPeDeg' | 'nuDeg';

export class VirtualPanel {
  readonly root = el('div', { className: 'vo-panel' });
  private readonly make: HTMLButtonElement;
  private readonly shape: HTMLButtonElement;
  private readonly body: HTMLElement;
  private readonly note = el('p', { className: 'hint' });
  private readonly low = el('p', { className: 'hint vo-low' });
  private readonly fold: HTMLDetailsElement;
  private readonly about = el('select', { className: 'ui-input', title: 'The body it is around' });
  private readonly inputs = {} as Record<Field, { input: HTMLInputElement; name: HTMLElement }>;
  private readonly period = el('b', { className: 'sel' });

  constructor(private readonly orbit: VirtualOrbitMap, private readonly act: VirtualActions) {
    this.make = button('New virtual orbit', () => act.create(), 'vo-new');
    this.make.title = 'An orbit of your own to compare yours with: shape it by dragging it on the map';
    this.shape = button('', () => orbit.edit(!orbit.editing), 'vo-shape');
    const remove = button('Remove', () => act.remove(), 'vo-remove');
    const row = (name: HTMLElement, ctl: HTMLElement) => el('label', { className: 'vo-row' }, name, ctl);
    const field = (k: Field, label: string, title: string) => {
      const input = el('input', { className: 'ui-input', type: 'text', inputMode: 'decimal', title, dataset: { field: k } });
      const name = el('span', { textContent: label });
      input.onchange = () => this.typed(k, input.value);
      input.onkeydown = (e) => { if (e.key === 'Enter') input.blur(); };
      this.inputs[k] = { input, name };
      return row(name, input);
    };
    fillBodySelect(this.about, (i) => BODIES[i].id);
    this.about.onchange = () => this.move(this.about.value);
    this.fold = keptFold('virtual-values', 'Exact values', false, el('div', { className: 'vo-fields' },
      row(el('span', { textContent: 'Around' }), this.about),
      field('rp', '', 'Lowest point'), field('ra', '', 'Highest point'),
      field('incDeg', 'Inclination, °', "Against the body's equator, as in the Orbit window"),
      field('raanDeg', 'Ascending node, °', 'Longitude of the ascending node, as in the Orbit window'),
      field('argPeDeg', 'Arg. of periapsis, °', 'From the ascending node to the periapsis, along the orbit'),
      field('nuDeg', 'True anomaly, °', 'Where the virtual craft is at the time cursor, from the periapsis along the orbit'),
      el('div', { className: 'kv orbit-kv' }, el('span', { textContent: 'Period' }), this.period)));
    this.body = el('div', { className: 'vo-body' }, el('div', { className: 'vo-buttons' }, this.shape, remove), this.low, this.fold, this.note);
    this.root.append(this.make, this.body);
  }

  show(): void {
    const o = this.orbit.orbit, on = !!o && this.act.target() === VIRTUAL;
    this.make.hidden = this.act.target() !== '';
    this.make.textContent = o ? 'Virtual orbit' : 'New virtual orbit';
    this.body.hidden = !on;
    if (!o || !on) return;
    this.shape.textContent = this.orbit.editing ? 'Done shaping' : 'Shape on the map';
    this.shape.setAttribute('aria-pressed', String(this.orbit.editing));
    const radius = distanceMode() === 'radius' || o.body === 'sun', R = radius ? 0 : bodyRadius(o.body);
    setText(this.inputs.rp.name, `Periapsis ${radius ? 'radius' : 'alt'}, km`);
    setText(this.inputs.ra.name, `Apoapsis ${radius ? 'radius' : 'alt'}, km`);
    const say: Record<Field, string> = {
      rp: String(+((o.rp - R) / 1000).toFixed(3)), ra: String(+((o.ra - R) / 1000).toFixed(3)), incDeg: String(+o.incDeg.toFixed(4)),
      raanDeg: String(+o.raanDeg.toFixed(4)), argPeDeg: String(+o.argPeDeg.toFixed(4)), nuDeg: String(+this.orbit.nuDeg(this.act.t()).toFixed(3)),
    };
    for (const k of Object.keys(say) as Field[]) setValue(this.inputs[k].input, say[k]);
    setValue(this.about, o.body);
    setText(this.period, span(this.orbit.period));
    const name = withThe(BODIES[bodyIndex(o.body)].name);
    setText(this.low, `Its periapsis is below ${name === 'Earth' ? "Earth's" : `${name}'s`} surface.`);
    this.low.hidden = o.rp >= bodyRadius(o.body);
    setText(this.note, `A plain two-body orbit around ${name}. Your flight also feels other bodies and ${name}'s bulge, so a craft matched to it drifts away over time.`);
    foldNote(this.fold, `${fromCenter(o.rp, o.body)} × ${fromCenter(o.ra, o.body)}, ${o.incDeg.toFixed(1)}°`);
  }

  private typed(k: Field, text: string): void {
    const o = this.orbit.orbit, x = Number(text.replace(/,/g, '').replace('−', '-').trim());
    const i = o ? bodyIndex(o.body) : -1;
    if (o && text.trim() && Number.isFinite(x)) {
      const { min, max } = limits(BODIES[i].refRadius, this.act.reach(i));
      const R = distanceMode() === 'radius' || o.body === 'sun' ? 0 : bodyRadius(o.body);
      const r = Math.max(min, Math.min(max, 1000 * x + R)), t = this.act.t();
      this.orbit.set(t, (q) => {
        switch (k) {
          case 'rp': return setEnd(q, 1, r).orbit;
          case 'ra': return setEnd(q, -1, r).orbit;
          case 'incDeg': return tilt(q, x);
          case 'raanDeg': return turnNode(q, x - q.raanDeg);
          case 'argPeDeg': return turnPeriapsis(q, x - q.argPeDeg);
          case 'nuDeg': return { ...q, nuDeg: wrap360(x), epoch: t };
        }
      });
    }
    // Also when nothing came of it: the field shows what is so.
    const { input } = this.inputs[k];
    if (document.activeElement === input) input.blur();
    this.show();
  }

  /** The same shape around another body: as many of its radii out, against its own equator. */
  private move(id: string): void {
    const i = bodyIndex(id), t = this.act.t();
    this.orbit.set(t, (o): VirtualOrbit => {
      const k = BODIES[i].refRadius / bodyRadius(o.body), max = this.act.reach(i), p = this.act.pole(i, t);
      const ra = Math.min(max, o.ra * k);
      return { ...o, body: id, pole: [p[0], p[1], p[2]], ra, rp: Math.min(ra, o.rp * k) };
    });
    this.orbit.lookAt();
  }
}
