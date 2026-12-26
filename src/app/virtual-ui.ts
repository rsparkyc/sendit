/** The Target window's part about the virtual orbit (#265): make one or load a well-known one, shape it on the map or by numbers, remove it. */
import { el, fillBodySelect, setText, setValue } from './dom';
import { keptFold } from './folds';
import { BODIES, bodyIndex } from './physics';
import { button, foldNote } from './planner-widgets';
import { span } from './readouts';
import { VIRTUAL, withThe } from './target';
import { bodyRadius, distanceMode, fromCenter } from './units';
import type { VirtualOrbitMap } from './virtual-map';
import { choiceOf, choiceText, defaults, presetOrbit, presetsFor, type Choice, type Preset, type PresetPlace } from './virtual-presets';
import { driftText, isSlot, lonText, slowOverGround } from './over-ground';
import { STILL, limits, setEnd, tilt, turnNode, turnPeriapsis, wrap360, type VirtualOrbit } from './virtual-orbit';

export interface VirtualActions {
  /** The time cursor, s. */
  t(): number;
  reach(i: number): number;
  pole(i: number, t: number): readonly number[];
  /** What the presets around body i go by (none: the body a new orbit is made around); null: not known yet. */
  place(i?: number): PresetPlace | null;
  target(): string;
  /** What the button that goes to the frame the orbit holds still in says, or back from it; null: there already. */
  still(): string | null;
  viewStill(): void;
  /** Make this the virtual orbit and the target, ready to be shaped. */
  load(o: VirtualOrbit): void;
  create(): void;
  remove(): void;
}

type Field = 'rp' | 'ra' | 'incDeg' | 'raanDeg' | 'argPeDeg' | 'nuDeg';

export class VirtualPanel {
  readonly root = el('div', { className: 'vo-panel' });
  private readonly make: HTMLButtonElement;
  private readonly shape: HTMLButtonElement;
  private readonly still: HTMLButtonElement;
  private readonly body: HTMLElement;
  private readonly note = el('p', { className: 'hint' });
  private readonly low = el('p', { className: 'hint vo-low' });
  private readonly fold: HTMLDetailsElement;
  private readonly about = el('select', { className: 'ui-input', title: 'The body it is around' });
  private readonly inputs = {} as Record<Field, { input: HTMLInputElement; name: HTMLElement }>;
  private readonly period = el('b', { className: 'sel' });
  private readonly turning = el('b', { className: 'sel' });
  private readonly overRow: HTMLElement;
  private readonly over = el('b', { className: 'sel' });
  private readonly presets = el('select', { className: 'ui-input vo-presets', title: 'Load a well-known orbit. It is worked out for this body, and can be shaped like any other' });
  private readonly choices = el('div', { className: 'vo-choices' });
  private readonly wrong = el('p', { className: 'hint vo-low', hidden: true });
  /** The preset in place and its choices, until the orbit is changed in another way. */
  private loaded: { preset: Preset; values: Record<string, number>; orbit: VirtualOrbit | null } | null = null;
  private listed = '';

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
    this.overRow = el('div', { className: 'kv orbit-kv' }, el('span', { textContent: 'Over the ground' }), this.over);
    this.fold = keptFold('virtual-values', 'Exact values', false, el('div', { className: 'vo-fields' },
      row(el('span', { textContent: 'Around' }), this.about),
      field('rp', '', 'Lowest point'), field('ra', '', 'Highest point'),
      field('incDeg', 'Inclination, °', "Against the body's equator, as in the Orbit window"),
      field('raanDeg', 'Ascending node, °', 'Longitude of the ascending node, as in the Orbit window'),
      field('argPeDeg', 'Arg. of periapsis, °', 'From the ascending node to the periapsis, along the orbit'),
      field('nuDeg', 'True anomaly, °', 'Where the virtual craft is at the time cursor, from the periapsis along the orbit'),
      el('div', { className: 'kv orbit-kv' }, el('span', { textContent: 'Period' }), this.period),
      this.overRow,
      el('div', { className: 'kv orbit-kv', title: 'How fast the bulge of the body turns the ascending node and the periapsis' }, el('span', { textContent: 'Node, periapsis turn' }), this.turning)));
    this.still = button('', () => act.viewStill(), 'vo-still');
    this.still.title = 'Turn the map with what this orbit keeps step with: the ground, the Sun or the stars';
    this.body = el('div', { className: 'vo-body' }, el('div', { className: 'vo-buttons' }, this.shape, remove), this.still, this.low, this.fold, this.note);
    this.presets.setAttribute('aria-label', 'Load a preset orbit');
    this.presets.onchange = () => this.pick(this.presets.value);
    // (What there is depends on what is known by now of the bodies: asked again whenever the list is opened.)
    this.presets.onpointerdown = this.presets.onfocus = () => this.list();
    this.root.append(this.make, el('div', { className: 'vo-preset' }, this.presets, this.choices, this.wrong), this.body);
  }

  show(): void {
    const o = this.orbit.now(this.act.t()), on = !!o && this.act.target() === VIRTUAL;
    this.make.hidden = this.act.target() !== '';
    // (A body that is the target is compared with; the presets are for the virtual orbit.)
    this.presets.parentElement!.hidden = !on && this.act.target() !== '';
    if (this.loaded && (!on || (this.loaded.orbit !== this.orbit.orbit && !this.follow()))) this.unload();
    this.list(this.key());
    this.make.textContent = o ? 'Virtual orbit' : 'New virtual orbit';
    this.body.hidden = !on;
    if (!o || !on) return;
    this.shape.textContent = this.orbit.editing ? 'Done shaping' : 'Shape on the map';
    this.shape.setAttribute('aria-pressed', String(this.orbit.editing));
    const still = this.act.still();
    this.still.hidden = still === null;
    setText(this.still, still ?? '');
    const g = this.orbit.overGround(this.act.t());
    this.overRow.hidden = !g || !slowOverGround(g);
    if (g) setText(this.over, isSlot(g) ? `stays over ${lonText(g.lonDeg)}` : `drifts ${driftText(g.dayDeg)}`);
    const radius = distanceMode() === 'radius' || o.body === 'sun', R = radius ? 0 : bodyRadius(o.body);
    setText(this.inputs.rp.name, `Periapsis ${radius ? 'radius' : 'alt'}, km`);
    setText(this.inputs.ra.name, `Apoapsis ${radius ? 'radius' : 'alt'}, km`);
    const say: Record<Field, string> = {
      rp: String(+((o.rp - R) / 1000).toFixed(3)), ra: String(+((o.ra - R) / 1000).toFixed(3)), incDeg: String(+o.incDeg.toFixed(4)),
      raanDeg: String(+o.raanDeg.toFixed(4)), argPeDeg: String(+o.argPeDeg.toFixed(4)), nuDeg: String(+o.nuDeg.toFixed(3)),
    };
    for (const k of Object.keys(say) as Field[]) setValue(this.inputs[k].input, say[k]);
    setValue(this.about, o.body);
    setText(this.period, span(this.orbit.period));
    const { drift } = this.orbit, day = (x: number) => `${((x * 86400 * 180) / Math.PI).toFixed(3).replace('-', '−')}°`;
    setText(this.turning, `${day(drift.node)}, ${day(drift.peri)} a day`);
    const name = withThe(BODIES[bodyIndex(o.body)].name);
    setText(this.low, `Its periapsis is below ${name}'s surface.`);
    this.low.hidden = o.rp >= bodyRadius(o.body);
    setText(this.note, `${drift === STILL ? `A plain two-body orbit around ${name}: nothing turns it.` : `Its plane and periapsis turn as ${name}'s bulge turns a real orbit.`} Your flight feels other bodies and the rest of the gravity field too, so a craft matched to it still drifts away slowly.`);
    foldNote(this.fold, `${fromCenter(o.rp, o.body)} × ${fromCenter(o.ra, o.body)}, ${o.incDeg.toFixed(1)}°`);
  }

  /** The body the presets are around: the virtual orbit's, or the one a new one would be. */
  private around(): number | undefined {
    const o = this.orbit.orbit;
    return o ? bodyIndex(o.body) : undefined;
  }
  private key(): string { return `${this.orbit.orbit?.body ?? ''} ${this.loaded?.preset.id ?? ''}`; }

  /** The presets there are; with `key`, only if it is not the list for that already. */
  private list(key = ''): void {
    if (key && key === this.listed) return;
    const p = this.act.place(this.around());
    if (!p) return; // (nothing is known yet: next time)
    this.listed = this.key();
    const xs = presetsFor(p), name = withThe(BODIES[bodyIndex(p.body)].name);
    const sig = `${p.body}:${xs.map((x) => x.id).join()}`;
    if (this.presets.dataset.list !== sig) {
      this.presets.dataset.list = sig;
      this.presets.replaceChildren(el('option', { value: '', textContent: xs.length ? `Load a preset around ${name}…` : `No presets around ${name}` }), ...xs.map((x) => el('option', { value: x.id, textContent: x.name, title: x.about })));
    }
    this.presets.disabled = !xs.length;
    setValue(this.presets, this.loaded?.preset.id ?? '');
  }

  /** A stationary orbit moved along the equator, or put back: still that preset, over another longitude. */
  private follow(): boolean {
    const l = this.loaded!, lon = l.preset.id === 'stationary' && l.orbit?.body === this.orbit.orbit?.body ? this.orbit.slot(this.act.t()) : null;
    if (lon === null) return false;
    this.loaded = { ...l, orbit: this.orbit.orbit, values: { ...l.values, lon } };
    const input = this.choices.querySelector<HTMLInputElement>('[data-choice="lon"]');
    if (input && document.activeElement !== input) setValue(input, choiceText('lon', lon));
    return true;
  }

  private unload(): void {
    this.loaded = null;
    this.choices.replaceChildren();
    this.wrong.hidden = true;
    this.presets.value = '';
  }

  private pick(id: string): void {
    this.presets.blur(); // (Ctrl+Z is the orbit's again)
    const p = this.act.place(this.around()), preset = p && presetsFor(p).find((x) => x.id === id);
    if (!p || !preset) return this.unload();
    const values = defaults(preset) as Record<string, number>;
    this.loaded = null;
    this.act.load(presetOrbit(p, id, values)!);
    this.loaded = { preset, values, orbit: this.orbit.orbit };
    this.choices.replaceChildren(el('p', { className: 'hint', textContent: `${preset.name}: ${preset.about}.` }), ...preset.choices.map((c) => {
      const input = el('input', { className: 'ui-input', type: 'text', title: c.title, value: choiceText(c.key, c.value), dataset: { choice: c.key } });
      input.onkeydown = (e) => { if (e.key === 'Enter') input.blur(); };
      input.onchange = () => this.choose(c, input);
      return el('label', { className: 'vo-row' }, el('span', { textContent: c.label }), input);
    }));
    this.wrong.hidden = true;
    this.show();
  }

  /** The same preset with another choice. */
  private choose(c: Choice, input: HTMLInputElement): void {
    const l = this.loaded, p = this.act.place(this.around());
    if (!l || !p) return;
    const x = choiceOf(c.key, input.value), values = { ...l.values, [c.key]: x };
    const o = Number.isFinite(x) ? presetOrbit(p, l.preset.id, values) : null;
    this.wrong.hidden = !!o;
    if (o) {
      this.act.load(o);
      this.loaded = { ...l, values, orbit: this.orbit.orbit };
    } else setText(this.wrong, Number.isFinite(x) ? `There is no such orbit at ${input.value} km.` : `Not a ${c.key === 'hour' ? 'time of day' : 'number that fits'}: ${input.value}`);
    input.value = choiceText(c.key, this.loaded!.values[c.key]);
    this.show();
  }

  private typed(k: Field, text: string): void {
    const o = this.orbit.now(this.act.t()), x = Number(text.replace(/,/g, '').replace('−', '-').trim());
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
