/** The Target window's part about the virtual orbit (#265): make one or load a well-known one, shape it on the map or by numbers, remove it. */
import { el, fillBodySelect, setText, setValue } from './dom';
import { keptFold } from './folds';
import { BODIES, bodyIndex } from './physics';
import { button, foldNote } from './planner-widgets';
import { span } from './readouts';
import { VIRTUAL, withThe } from './target';
import { NumberField, type NumberFieldOptions, type Way } from './number-field';
import { TimeField } from './time-field';
import { bodyRadius, distanceMode, fromCenter } from './units';
import type { VirtualOrbitMap } from './virtual-map';
import { choiceFault, defaults, eastward, presetOrbit, presetsFor, type Choice, type Preset, type PresetPlace } from './virtual-presets';
import { driftText, isSlot, lonText, loopLon, slowOverGround } from './over-ground';
import { spinOf } from './virtual-place';
import { isPhasing, shipsOf, slotOf, type NoPhasing, type Phasing } from './virtual-slots';
import { MAX_SHIPS, STILL, limits, setEnd, tilt, turnNode, turnPeriapsis, wrap360, type VirtualOrbit } from './virtual-orbit';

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
  /** The virtual orbit, a step of a control along; `key`: those of one run are one to take back. */
  tune(o: VirtualOrbit, key: string | null): void;
  /** A control of its numbers is held down or dragged. */
  gesture(open: boolean): void;
  create(): void;
  remove(): void;
  /** A time of the flight, as the app shows times. */
  when(t: number): string;
  /** A readout about the target. */
  reads(id: 'tdrop'): string;
}

type Field = 'rp' | 'ra' | 'incDeg' | 'raanDeg' | 'argPeDeg' | 'nuDeg';

interface Loaded { preset: Preset; values: Record<string, number>; orbit: VirtualOrbit | null }

export class VirtualPanel {
  readonly root = el('div', { className: 'vo-panel' });
  private readonly make: HTMLButtonElement;
  private readonly shape: HTMLButtonElement;
  private readonly still: HTMLButtonElement;
  private readonly body: HTMLElement;
  private readonly note = el('p', { className: 'hint' });
  private readonly low = el('p', { className: 'hint vo-low' });
  private readonly ships: NumberField;
  private readonly chips = el('div', { className: 'vo-chips', role: 'group', ariaLabel: 'Compare with' });
  private readonly aims: HTMLElement;
  private readonly ways = el('select', { className: 'ui-input vo-phasing', title: 'An orbit that touches this one, with that part of its period, for one launch to drop the ships off from: each time round, the next slot is at the touching point' });
  private readonly wayRow: HTMLElement;
  private readonly wayNo = el('p', { className: 'hint' });
  private readonly wayFacts = el('div', { className: 'vo-set' });
  private readonly wayMore = el('div', { className: 'vo-set' });
  private readonly wayFold: HTMLDetailsElement;
  private readonly restart: HTMLButtonElement;
  private readonly fold: HTMLDetailsElement;
  private readonly about = el('select', { className: 'ui-input', title: 'The body it is around' });
  private readonly inputs = {} as Record<Field, NumberField>;
  private readonly period = el('b', { className: 'sel' });
  private readonly turning = el('b', { className: 'sel' });
  private readonly overRow: HTMLElement;
  private readonly over = el('b', { className: 'sel' });
  private readonly presets = el('select', { className: 'ui-input vo-presets', title: 'Load a well-known orbit. It is worked out for this body, and can be shaped like any other' });
  private readonly choices = el('div', { className: 'vo-choices ui-rows' });
  /** The preset in place and its choices, until the orbit is changed in another way. */
  private loaded: Loaded | null = null;
  /** What each orbit was loaded as, for one that is put back. */
  private readonly known = new WeakMap<VirtualOrbit, Loaded>();
  /** The controls of the choices: each shows a value. */
  private readonly controls = new Map<string, (x: number) => void>();
  /** An orbit is being put in place that `loaded` does not know yet. */
  private changing = false;
  private listed = '';

  constructor(private readonly orbit: VirtualOrbitMap, private readonly act: VirtualActions) {
    this.make = button('New virtual orbit', () => act.create(), 'vo-new');
    this.make.title = 'An orbit of your own to compare yours with: shape it by dragging it on the map';
    this.shape = button('', () => orbit.edit(!orbit.editing), 'vo-shape');
    const remove = button('Remove', () => act.remove(), 'vo-remove');
    const row = (name: HTMLElement, ctl: HTMLElement) => el('label', { className: 'vo-row' }, name, ctl);
    const gesture = (open: boolean) => act.gesture(open);
    const field = (k: Field, label: string, name: string, o: Pick<NumberFieldOptions, 'unit' | 'digits' | 'step'> & Partial<NumberFieldOptions>) => {
      const f = this.inputs[k] = new NumberField({ label, name: `Virtual orbit: ${name}`, buttons: `Virtual orbit: ${label}`, gesture, set: (x, dir) => this.change(k, x, dir), ...o });
      f.input.dataset.field = k;
      return f.root;
    };
    const DEGREES = { unit: '°', digits: [0, 4], step: 0 } as const, KM = { unit: 'km', digits: [0, 3], step: 1, grouped: true } as const;
    fillBodySelect(this.about, (i) => BODIES[i].id);
    this.about.onchange = () => this.move(this.about.value);
    this.overRow = el('div', { className: 'kv orbit-kv' }, el('span', { textContent: 'Over the ground' }), this.over);
    this.fold = keptFold('virtual-values', 'Exact values', false, el('div', { className: 'vo-fields ui-rows' },
      row(el('span', { textContent: 'Around' }), this.about),
      field('rp', 'Periapsis', 'periapsis, km', { ...KM, limits: (dir) => this.reach('rp', dir), most: (dir) => (dir ? 'the apoapsis' : this.edge()) }),
      field('ra', 'Apoapsis', 'apoapsis, km', { ...KM, limits: (dir) => this.reach('ra', dir), least: (dir) => (dir ? 'the periapsis' : 'the least it can be'), most: () => this.edge() }),
      field('incDeg', 'Inclination', "inclination against the body's equator, as in the Orbit window", { ...DEGREES, limits: () => [0, 180] }),
      field('raanDeg', 'Ascending node', 'longitude of the ascending node, as in the Orbit window', DEGREES),
      field('argPeDeg', 'Arg. of periapsis', 'argument of periapsis, from the ascending node to the periapsis along the orbit', DEGREES),
      field('nuDeg', 'True anomaly', 'true anomaly, where the virtual craft is at the time cursor, from the periapsis along the orbit', { ...DEGREES, digits: [0, 3] }),
      el('div', { className: 'kv orbit-kv' }, el('span', { textContent: 'Period' }), this.period),
      this.overRow,
      el('div', { className: 'kv orbit-kv', title: 'How fast the bulge of the body turns the ascending node and the periapsis' }, el('span', { textContent: 'Node, periapsis turn' }), this.turning), this.note));
    this.ships = new NumberField({
      label: 'Ships, evenly spaced', name: 'How many ships share this orbit, evenly spaced', buttons: 'Ships', unit: '', digits: [0, 0], step: 0, inputClass: 'vo-ships', gesture,
      limits: () => [1, MAX_SHIPS], refuse: (n, dir) => (dir || n >= 1 ? null : 'There is at least one ship: your virtual craft.'),
      set: (n, dir) => {
        orbit.setShips(n, dir ? 'ships' : null);
        this.show();
      },
    });
    this.aims = el('div', { className: 'vo-set' }, el('span', { className: 'vo-row', textContent: 'Compare with slot' }), this.chips);
    this.ways.onchange = () => { orbit.setPhasing((this.ways.value || null) as 'in' | 'out' | null, act.t()); this.ways.blur(); };
    this.wayFold = keptFold('virtual-phasing', 'The phasing orbit', false, this.wayMore);
    this.wayRow = row(el('span', { textContent: 'Phasing orbit' }), this.ways);
    this.restart = button('Start at the cursor', () => orbit.setPhasing(orbit.orbit?.phase?.way ?? null, act.t()), 'vo-restart');
    this.restart.title = 'Drop the first ship off at the time cursor, or as soon after it as a slot is there';
    this.still = button('', () => act.viewStill(), 'vo-still');
    this.still.title = 'Turn the map with what this orbit keeps step with: the ground, the Sun or the stars';
    this.body = el('div', { className: 'vo-body' }, el('div', { className: 'vo-buttons' }, this.shape, remove), this.still, this.ships.root, this.aims, this.wayRow, this.wayNo, this.wayFacts, this.wayFold, this.low, this.fold);
    this.presets.setAttribute('aria-label', 'Load a preset orbit');
    this.presets.onchange = () => this.pick(this.presets.value);
    // (What there is depends on what is known by now of the bodies: asked again whenever the list is opened.)
    this.presets.onpointerdown = this.presets.onfocus = () => this.list();
    this.root.append(this.make, el('div', { className: 'vo-preset' }, this.presets, this.choices), this.body);
  }

  show(): void {
    if (this.changing) return;
    const o = this.orbit.now(this.act.t()), on = !!o && this.act.target() === VIRTUAL;
    this.make.hidden = this.act.target() !== '';
    // (A body that is the target is compared with; the presets are for the virtual orbit.)
    this.presets.parentElement!.hidden = !on && this.act.target() !== '';
    if (!on) {
      if (this.loaded) this.unload();
    } else if (this.loaded?.orbit !== this.orbit.orbit) {
      const l = this.known.get(this.orbit.orbit!);
      if (l) this.restore(l);
      else if (this.loaded && !this.follow()) this.unload();
    }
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
    this.showSet(o);
    const loop = this.orbit.moving && loopLon(this.orbit.moving, this.act.t(), spinOf(bodyIndex(o.body), this.act.t()));
    if (g) setText(this.over, loop !== null ? `loops over ${lonText(loop)}` : isSlot(g) ? `stays over ${lonText(g.lonDeg)}` : `drifts ${driftText(g.dayDeg)}`);
    const R = this.from(o), radius = R === 0;
    for (const [k, name, r] of [['rp', 'Periapsis', o.rp], ['ra', 'Apoapsis', o.ra]] as const) {
      this.inputs[k].setLabel(`${name} ${radius ? 'radius' : 'alt'}`);
      this.inputs[k].rename(`Virtual orbit: ${name.toLowerCase()} ${radius ? 'radius' : 'altitude'}, km`);
      this.inputs[k].setValue((r - R) / 1000);
    }
    for (const k of ['incDeg', 'raanDeg', 'argPeDeg', 'nuDeg'] as const) this.inputs[k].setValue(o[k]);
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

  /** The ships on it, which one is the target, and the phasing orbit. */
  private showSet(o: VirtualOrbit): void {
    const n = shipsOf(o), ways = this.orbit.phasings(), aside = this.orbit.atPhasing, shown = this.orbit.phasing;
    this.ships.setValue(n);
    this.aims.hidden = this.wayRow.hidden = n < 2;
    this.wayNo.hidden = this.wayFacts.hidden = this.wayFold.hidden = true;
    if (n < 2) return;
    const sig = `${n} ${!!shown}`;
    if (this.chips.dataset.list !== sig) {
      this.chips.dataset.list = sig;
      this.chips.replaceChildren(
        ...Array.from({ length: n }, (_, k) => { const b = button(String(k + 1), () => this.orbit.aim(k + 1), 'small'); b.dataset.slot = String(k + 1); b.ariaLabel = `Slot ${k + 1}`; return b; }),
        ...(shown ? [button('Phasing orbit', () => this.orbit.aimPhasing(), 'small vo-aim-phasing')] : []));
    }
    for (const b of this.chips.children as Iterable<HTMLElement>) b.setAttribute('aria-pressed', String(b.dataset.slot ? !aside && Number(b.dataset.slot) === slotOf(o) : aside));
    if (!ways) return;
    const name = (p: Phasing | NoPhasing) => `${p.way === 'in' ? 'Inner' : 'Outer'}, ${p.way === 'in' ? n - 1 : n + 1}/${n}`;
    const both = [ways.in, ways.out], list = both.map((p) => `${n}${isPhasing(p)}`).join();
    if (this.ways.dataset.list !== list) {
      this.ways.dataset.list = list;
      this.ways.replaceChildren(el('option', { value: '', textContent: both.some(isPhasing) ? 'None' : 'None possible' }), ...both.map((p) => el('option', { value: p.way, textContent: name(p), disabled: !isPhasing(p) })));
    }
    this.ways.disabled = !both.some(isPhasing);
    setValue(this.ways, shown ? shown.way : '');
    const no = both.filter((p): p is NoPhasing => !isPhasing(p)), body = BODIES[bodyIndex(o.body)].name;
    const why = (p: NoPhasing) => ({
      surface: 'it would go below the surface', air: `it would dip to ${fromCenter(p.at, o.body)}, into the air`,
      sphere: `it would go out to ${fromCenter(p.at, o.body)}, beyond ${body}'s sphere of influence`, moon: `it would go out to ${fromCenter(p.at, o.body)}, too near a moon`,
    })[p.why];
    setText(this.wayNo, no.map((p) => `No ${p.way === 'in' ? 'inner' : 'outer'} one: ${why(p)}.`).join(' '));
    this.wayNo.hidden = !no.length;
    this.wayFacts.hidden = this.wayFold.hidden = !shown;
    if (!shown) return;
    const q = shown.motion.orbit, fact = (k: string, v: string, id = '') => el('div', { className: 'kv orbit-kv', dataset: id ? { readout: id } : {} }, el('span', { textContent: k }), el('b', { className: 'sel', textContent: v }));
    const from = o.phase!.from, t = this.act.t(), late = Math.abs(t - from) > 60;
    this.wayFacts.replaceChildren(
      fact('Into a slot', this.act.reads('tdrop'), 'tdrop'),
      fact('First ship off', this.act.when(shown.first)),
      ...(late ? [this.restart] : []));
    foldNote(this.wayFold, `${fromCenter(q.rp, q.body)} × ${fromCenter(q.ra, q.body)}`);
    this.wayMore.replaceChildren(
      fact('Once round, a ship each time', span(shown.motion.period)),
      fact('Fills slots', shown.order.join(', ')),
      ...(shown.apartDeg >= 0.01 ? [fact('Planes apart by the last', `${shown.apartDeg.toFixed(2)}°`)] : []));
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

  /** A stationary orbit moved along the equator, or another of its ships targeted, or either put back: still that preset, over another longitude. */
  private follow(): boolean {
    const l = this.loaded!, a = l.orbit, b = this.orbit.orbit, t = this.act.t(), m = this.orbit.moving;
    if (!a || !b || !m || a.body !== b.body) return false;
    // Another number of ships, slot or phasing orbit is not another shape.
    const same = (['rp', 'ra', 'incDeg', 'raanDeg', 'argPeDeg', 'epoch'] as const).every((k) => a[k] === b[k]) && (a.nuDeg === b.nuDeg || slotOf(a) !== slotOf(b));
    const lon = l.preset.id === 'stationary' ? this.orbit.slot(t) : same && 'lon' in l.values ? loopLon(m, t, spinOf(bodyIndex(b.body), t)) : null;
    if (lon === null) {
      if (same) this.keep({ ...l, orbit: b });
      return same;
    }
    this.keep({ ...l, orbit: b, values: { ...l.values, lon } });
    this.controls.get('lon')?.(lon);
    return true;
  }

  private keep(l: Loaded): void {
    this.loaded = l;
    if (l.orbit) this.known.set(l.orbit, l);
  }

  /** An orbit is back that was loaded as this. */
  private restore(l: Loaded): void {
    if (this.loaded?.preset.id !== l.preset.id) this.offer(l.preset);
    this.loaded = l;
    for (const [k, x] of Object.entries(l.values)) this.controls.get(k)?.(x);
  }

  private unload(): void {
    this.loaded = null;
    this.controls.clear();
    this.choices.replaceChildren();
    this.presets.value = '';
  }

  private pick(id: string): void {
    this.presets.blur(); // (Ctrl+Z is the orbit's again)
    const p = this.act.place(this.around()), preset = p && presetsFor(p).find((x) => x.id === id);
    if (!p || !preset) {
      if (this.orbit.orbit) this.known.delete(this.orbit.orbit);
      return this.unload();
    }
    const values = defaults(preset) as Record<string, number>;
    this.loaded = null;
    this.changing = true;
    this.act.load(presetOrbit(p, id, values)!);
    this.changing = false;
    this.offer(preset);
    this.keep({ preset, values, orbit: this.orbit.orbit });
    this.show();
  }

  /** What there is to choose of a preset, at first as it is by itself. */
  private offer(preset: Preset): void {
    this.controls.clear();
    this.choices.replaceChildren(el('p', { className: 'hint', textContent: `${preset.name}: ${preset.about}.` }), ...preset.choices.map((c) => {
      const { key } = c;
      if (key === 'hour') {
        const f = new TimeField({
          label: c.label, name: c.title, buttons: c.label, precision: 'clock', part: 'hour', inputClass: 'vo-hour',
          local: 'Local solar time: at 12:00 the Sun is highest',
          gesture: (open) => this.act.gesture(open),
          set: (t, dir) => this.choose(key, t / 3600, dir),
        });
        f.input.dataset.choice = key;
        const show = (x: number) => f.setValue(3600 * x);
        show(c.value);
        this.controls.set(key, show);
        return f.root;
      }
      const f = new NumberField({
        label: c.label, name: c.title, buttons: c.label, digits: [0, 3], gesture: (open) => this.act.gesture(open),
        ...(key === 'alt' ? { unit: 'km', step: 1, grouped: true } : { unit: '°', step: 0 }),
        refuse: (x, dir) => (dir ? null : choiceFault(key, x)) ?? (this.with(key, x) ? null : `There is no such orbit at ${x}${key === 'alt' ? ' km' : '°'}.`),
        set: (x, dir) => this.choose(key, dir && key === 'lon' ? eastward(x) : x, dir),
      });
      f.input.dataset.choice = key;
      const show = (x: number) => f.setValue(x);
      show(c.value);
      this.controls.set(key, show);
      return f.root;
    }));
  }

  /** The orbit of the preset in place with another choice; null: there is none. */
  private with(k: Choice['key'], x: number): VirtualOrbit | null {
    const l = this.loaded, p = this.act.place(this.around());
    return l && p && presetOrbit(p, l.preset.id, { ...l.values, [k]: x });
  }

  /** The same preset with another choice. */
  private choose(k: Choice['key'], x: number, dir: Way): string | null {
    const l = this.loaded, o = this.with(k, x);
    if (!l || !o) return 'There is no such orbit.';
    this.changing = true;
    this.act.tune(o, dir ? k : null);
    this.changing = false;
    this.keep({ ...l, values: { ...l.values, [k]: x }, orbit: this.orbit.orbit });
    this.controls.get(k)?.(x);
    this.show();
    return null;
  }

  /** What its distances are measured from, m from the center. */
  private from(o: VirtualOrbit): number { return distanceMode() === 'radius' || o.body === 'sun' ? 0 : bodyRadius(o.body); }

  /** How near and how far an end can go, as its field has it, km. A step stops at the other end; a typed number goes past it, and is that end then. */
  private reach(k: 'rp' | 'ra', dir: Way): [number, number] {
    const o = this.orbit.orbit!, i = bodyIndex(o.body), { min, max } = limits(BODIES[i].refRadius, this.act.reach(i));
    const km = (r: number) => (r - this.from(o)) / 1000;
    return [km(dir && k === 'ra' ? Math.max(min, o.rp) : min), km(dir && k === 'rp' ? Math.min(max, o.ra) : max)];
  }

  private edge(): string {
    const i = bodyIndex(this.orbit.orbit!.body), far = this.act.reach(i);
    return i > 0 && far > 0 && limits(BODIES[i].refRadius, far).max === far ? `the edge of ${withThe(BODIES[i].name)}'s sphere of influence` : 'the most it can be';
  }

  private change(k: Field, x: number, dir: Way): void {
    const i = bodyIndex(this.orbit.orbit!.body), { min, max } = limits(BODIES[i].refRadius, this.act.reach(i)), t = this.act.t();
    this.orbit.set(t, (q) => {
      const r = Math.max(min, Math.min(max, 1000 * x + this.from(q)));
      switch (k) {
        case 'rp': return setEnd(q, 1, r).orbit;
        case 'ra': return setEnd(q, -1, r).orbit;
        case 'incDeg': return tilt(q, x);
        case 'raanDeg': return turnNode(q, x - q.raanDeg);
        case 'argPeDeg': return turnPeriapsis(q, x - q.argPeDeg);
        case 'nuDeg': return { ...q, nuDeg: wrap360(x), epoch: t };
      }
    }, dir ? k : null);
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
