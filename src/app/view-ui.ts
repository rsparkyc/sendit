/**
 * What the map draws and how it labels it, for the Map window: distances and
 * times, how much of the flight path is drawn, the bodies' orbit lines, the
 * ascending / descending nodes and Lagrange points, and the reference
 * geometry; each group a fold that says on its line what is set. Display
 * settings persist (view-settings.ts).
 */
import { button, checkbox, checkRow, el, groupParent, note, section, setText, setValue, slider, sliderRow } from './dom';
import { DurationField } from './duration-field';
import { keptFold } from './folds';
import { foldNote } from './planner-widgets';
import { BODIES } from './physics';
import type { AppState, Store } from './store';
import { DAY } from './time';
import { onDistanceMode, setDistanceMode } from './units';
import { burnCountdown, onBurnCountdown } from './burn-countdown';
import { onTimeMode, setTimeMode, timeMode } from './timefmt';
import type { PathMode } from './orbit-lines';
import { VIRTUAL, VIRTUAL_NAME, withThe } from './target';
import { saveViewSettings, type DrawSpan, type ViewSettings } from './view-settings';

/** What each body's orbit line can be, and what that means. */
const PATH_MODES: readonly (readonly [PathMode, string, string])[] = [['auto', 'Auto', 'drawn when relevant to the mission and view'], ['show', 'Show', 'always drawn'], ['hide', 'Hide', 'never drawn']];

export class ViewOptions {
  readonly root: HTMLElement;
  private readonly drawn: DurationField;
  /** What the reference plane is for: with a target set, the node markers are against its plane, not this one. */
  private readonly planeName = el('span');
  private readonly planeNote = note('hint', '', 'plane-note');
  private readonly nodeSummary = note('hint', '', 'node-summary');

  constructor(
    private readonly store: Store<AppState>,
    readonly settings: ViewSettings,
    private readonly changed: () => void,
  ) {
    const s = settings;
    const commit = () => {
      saveViewSettings(s);
      this.sync();
      changed();
    };
    // Drawn span.
    const span = el('select', { className: 'ui-input span-sel', title: 'How much of the flight after the last burn is drawn (display only; the whole flight is still replayed and scored)' });
    for (const [v, t] of [['auto', 'Auto (escape: all; orbit: 3 revs + faint rest)'], ['rev1', '1 revolution'], ['rev3', '3 revolutions'], ['time', 'A chosen time'], ['all', 'Everything']] as const) span.append(el('option', { value: v, textContent: t }));
    span.value = s.span;
    this.spanSel = span;
    span.onchange = () => {
      s.span = span.value as DrawSpan;
      commit();
    };
    this.drawn = new DurationField({
      label: 'Drawn for', name: 'Time drawn after the last burn', precision: 'minute', part: 'hour',
      limits: () => [60, Infinity],
      set: (t) => {
        s.spanDays = t / DAY;
        commit();
      },
    });
    const bright = checkbox({ id: 'show-all-revs' });
    bright.checked = s.brightAll;
    bright.onchange = () => {
      s.brightAll = bright.checked;
      commit();
    };
    const planned = checkbox({ id: 'show-profile' });
    planned.checked = s.showProfile;
    planned.onchange = () => {
      s.showProfile = planned.checked;
      commit();
    };
    // Nodes.
    const nodes = checkbox({ id: 'show-plane-nodes' });
    nodes.checked = s.showNodes;
    nodes.onchange = () => {
      s.showNodes = nodes.checked;
      commit();
    };
    const plane = el('select', { className: 'ui-input plane-sel', title: 'Reference plane of the ascending and descending node markers and of the Orbit panel (inclination, node)' });
    plane.append(el('option', { value: 'equator', textContent: 'Equator of the reference body' }), el('option', { value: 'ecliptic', textContent: 'Ecliptic' }));
    for (const bd of BODIES) if (bd.id !== 'sun') plane.append(el('option', { value: bd.id, textContent: `Orbital plane of ${bd.name}` }));
    plane.value = s.nodePlane;
    plane.onchange = () => {
      s.nodePlane = plane.value;
      commit();
    };
    // Lagrange points.
    const lag = el('select', { className: 'ui-input lagrange-sel', title: 'Lagrange points L1–L5 drawn on the map (tap one for what it is)' });
    lag.append(el('option', { value: 'rotating', textContent: 'Of the rotating frame\'s pair' }), el('option', { value: 'focus', textContent: 'Also of the focused body and its parent' }), el('option', { value: 'off', textContent: 'Off' }));
    lag.value = s.lagrange;
    lag.onchange = () => {
      s.lagrange = lag.value as ViewSettings['lagrange'];
      commit();
    };
    // Overlays.
    const ob = el('select', { className: 'ui-input', title: 'Body whose axis and equator are drawn' });
    ob.append(el('option', { value: '', textContent: 'Focused body' }));
    for (const bd of BODIES) ob.append(el('option', { value: bd.id, textContent: bd.name }));
    ob.value = s.overlayBody;
    ob.onchange = () => {
      s.overlayBody = ob.value;
      commit();
    };
    const chk = (id: string, key: 'showAxis' | 'showEquator' | 'showTargetPlane' | 'lowPowerUnfocused', text: string, title?: string) => {
      const c = checkbox({ id });
      c.checked = s[key];
      c.onchange = () => {
        s[key] = c.checked;
        commit();
      };
      return checkRow(c, text, title);
    };
    const radius = slider({ min: '1.05', max: '15', step: '0.05', className: 'disc-radius', title: 'Equator disc radius, body radii' });
    radius.value = String(s.discRadius || 8);
    radius.oninput = () => {
      s.discRadius = Number(radius.value);
      commit();
    };
    const opacity = slider({ min: '0.05', max: '0.8', step: '0.05', className: 'disc-opacity', title: 'Disc opacity' });
    opacity.value = String(s.discOpacity);
    const opacityText = el('span', { className: 'disc-value' });
    const showOpacity = () => setText(opacityText, `${Math.round(s.discOpacity * 100)}%`);
    showOpacity();
    opacity.oninput = () => {
      s.discOpacity = Number(opacity.value);
      showOpacity();
      commit();
    };
    this.radiusInput = radius;
    const dist = el('select', { className: 'ui-input dist-sel', title: 'How distances to bodies are shown everywhere (objectives, markers, events, readouts)' });
    dist.append(el('option', { value: 'alt', textContent: 'Altitude above the surface' }), el('option', { value: 'radius', textContent: 'Radius from the center' }));
    dist.value = s.distances;
    dist.onchange = () => {
      s.distances = dist.value === 'radius' ? 'radius' : 'alt';
      saveViewSettings(s);
      setDistanceMode(s.distances);
    };
    const tm = el('select', { className: 'ui-input', title: 'How points in time are shown everywhere (timeline, nodes, events, markers, readouts); durations stay durations' });
    tm.append(el('option', { value: 'met', textContent: 'Mission elapsed time (T+)' }), el('option', { value: 'utc', textContent: 'Absolute, UTC' }), el('option', { value: 'tdb', textContent: 'Absolute, TDB (simulation time)' }));
    tm.value = s.timeMode;
    tm.onchange = () => {
      s.timeMode = tm.value as ViewSettings['timeMode'];
      saveViewSettings(s);
      setTimeMode(s.timeMode);
    };
    onTimeMode(() => {
      if (tm.value !== timeMode()) { tm.value = timeMode(); s.timeMode = timeMode(); saveViewSettings(s); }
    });
    onBurnCountdown(() => { s.burnCountdown = burnCountdown(); saveViewSettings(s); });
    this.animate.onchange = () => {
      s.animateOrbits = this.animate.checked ? 'on' : 'off';
      commit();
    };
    const row = (text: string, c: HTMLElement) => el('label', { className: 'frow' }, el('span', { textContent: text }), c);
    this.folds = {
      units: keptFold('map-units', 'Distances and times', true, row('Distances', dist), row('Times', tm)),
      path: keptFold('map-path', 'Flight path', false, row('After last burn', span), this.drawn.root, this.spanNote, checkRow(bright, 'Every revolution bright (else only the one at the cursor)'),
        checkRow(planned, 'The flight as planned (gray), beside the one expected now', 'Where the flight would go had every burn gone exactly as commanded. It is kept in the Transfer window, under Correct course.')),
      points: keptFold('map-points', 'Nodes and Lagrange points', false, checkRow(nodes, 'Mark ascending and descending nodes'), el('label', { className: 'frow' }, this.planeName, plane), this.planeNote, this.nodeSummary, row('Lagrange', lag)),
      geometry: keptFold('map-geometry', 'Axes and planes', false, row('Body', ob),
        chk('show-axis', 'showAxis', 'Rotation axis (red north, blue south)'),
        chk('show-equator', 'showEquator', 'Equatorial plane'),
        chk('show-target-plane', 'showTargetPlane', 'Node plane disc (when it is an orbital plane)'),
        row('Radius', sliderRow(radius, this.radiusText)), this.radiusNote, row('Opacity', sliderRow(opacity, opacityText))),
    };
    const { units, path, points, geometry } = this.folds;
    this.root = section('Map display', 'traj-view', units, path, this.buildPathList(commit, checkRow(this.animate, 'Animate orbits', 'A glow travels along each orbit in the direction of motion, slower on longer orbits, and along the whole flight with a tail of 10 orbits; the lines of the flight are dimmer meanwhile (display only)'),
      chk('low-power', 'lowPowerUnfocused', 'Save power when this window is not in use', 'While another window has the focus: paused, the animations stop at once; playing, the map draws at most 30 times a second')), points, geometry);
    onDistanceMode(() => this.sync());
    onTimeMode(() => this.sync());
    store.subscribe((st, p) => {
      if (st.plan !== p.plan || st.missionId !== p.missionId || st.replay !== p.replay || st.fmt !== p.fmt) this.sync();
    });
    this.sync();
    this.targetChanged();
  }

  /** A target has been set or cleared. */
  targetChanged(): void {
    const name = this.settings.target === VIRTUAL ? VIRTUAL_NAME : BODIES.find((b) => b.id === this.settings.target)?.name;
    setText(this.planeName, name ? 'Orbit window' : 'Relative to');
    setText(this.planeNote, name ? `AN / DN are against the orbital plane of the target, ${withThe(name)}. The Orbit window’s angles are against the plane chosen here.` : '');
    this.planeNote.hidden = !name;
  }

  private readonly animate = checkbox({ id: 'animate-orbits' });
  /** Show whether orbits are animated now (the caller resolves the default with the system's reduced-motion setting). */
  setAnimated(on: boolean): void {
    this.animate.checked = on;
  }

  private readonly folds: Record<'units' | 'path' | 'points' | 'geometry', HTMLDetailsElement>;
  /** The disc's radius, beside its slider, and in km under it. */
  private readonly radiusText = el('span', { className: 'disc-value' });
  private readonly radiusNote = note('hint');
  private readonly pathRows: { id: string; name: string; state: HTMLElement; select: HTMLSelectElement }[] = [];
  private pathFold!: HTMLDetailsElement;
  /** The list in parts: the Sun's own, then each planet's moons. */
  private readonly pathGroups: { fold: HTMLDetailsElement; rows: number[] }[] = [];
  private pathAuto: readonly boolean[] = [];

  /** "Orbit lines": per body, Auto / Show / Hide (orbit-lines.ts): the planets, then each one's moons folded away. */
  private buildPathList(commit: () => void, ...options: HTMLElement[]): HTMLElement {
    const modes = this.settings.pathModes;
    const parts = new Map<number, { list: HTMLElement; rows: number[] }>();
    BODIES.forEach((bd, i) => {
      const state = el('span', { className: 'hint path-state' }); // (a word beside the name, not a note of its own)
      const select = el('select', { className: 'ui-input path-mode', ariaLabel: `${bd.name}'s orbit line` }, ...PATH_MODES.map(([value, textContent]) => el('option', { value, textContent })));
      select.onchange = () => {
        const m = select.value as PathMode;
        if (m === 'auto') delete modes[bd.id];
        else modes[bd.id] = m;
        commit();
        this.syncPaths();
      };
      this.pathRows.push({ id: bd.id, name: bd.name, state, select });
      const of = groupParent(i);
      let part = parts.get(of);
      if (!part) parts.set(of, (part = { list: el('div', { className: 'path-list' }), rows: [] }));
      part.rows.push(i);
      part.list.append(el('div', { className: 'path-row', dataset: { body: bd.id } }, el('span', { className: 'path-name' }, bd.name, ' ', state), select));
    });
    const groups = [...parts].sort(([a], [b]) => a - b).map(([of, { list, rows }]) => {
      const f = of < 0 ? keptFold('orbits-sun', 'Around the Sun', false, list) : keptFold(`orbits-${BODIES[of].id}`, `Around ${BODIES[of].name}`, false, list);
      this.pathGroups.push({ fold: f, rows });
      return f;
    });
    const reset = button('All to Auto', () => {
      for (const k of Object.keys(modes)) delete modes[k];
      commit();
      this.syncPaths();
    }, 'small path-reset', { title: 'Clear every orbit-line override' });
    this.pathFold = keptFold('map-orbits', 'Orbit lines', false, ...options, ...groups, reset);
    this.pathFold.classList.add('path-lines');
    this.syncPaths();
    return this.pathFold;
  }

  /** The auto rule's current result per body (BODIES order), for the list's labels. */
  setPathAuto(auto: readonly boolean[]): void {
    if (auto.length === this.pathAuto.length && auto.every((v, i) => v === this.pathAuto[i])) return;
    this.pathAuto = auto.slice();
    this.syncPaths();
  }

  private syncPaths(): void {
    const modes = this.settings.pathModes;
    let drawn = 0, overrides = 0;
    const isOn: boolean[] = [];
    this.pathRows.forEach((r, i) => {
      const m: PathMode = modes[r.id] ?? 'auto';
      if (m !== 'auto') overrides++;
      const on = m === 'show' || (m === 'auto' && !!this.pathAuto[i]);
      if (on) drawn++;
      isOn.push(on);
      // (What is left on Auto reads as quiet text: the ones set by hand stand out.)
      r.select.classList.toggle('quiet', m === 'auto');
      r.select.value = m;
      r.select.title = `${r.name}'s orbit line: ${PATH_MODES.find(([k]) => k === m)![2]}`;
      setText(r.state, m === 'auto' ? (on ? '· shown' : '· hidden') : '');
    });
    for (const g of this.pathGroups) foldNote(g.fold, `${g.rows.filter((i) => isOn[i]).length} of ${g.rows.length} drawn`);
    foldNote(this.pathFold, `${drawn} drawn${overrides ? `, ${overrides} set by hand` : ''}`);
  }
  private readonly radiusInput: HTMLInputElement;

  /** Disc radius in body radii and its km readout (the caller knows the body). */
  showRadius(radii: number, km: number): void {
    setValue(this.radiusInput, String(radii));
    setText(this.radiusText, `${radii.toFixed(2)} radii`);
    setText(this.radiusNote, `${Math.round(km).toLocaleString('en-US')} km from the center`);
  }

  private spanSel!: HTMLSelectElement;
  private readonly spanNote = note('hint', '', 'span-note');

  /**
   * Tell the span control whether the flight ends on a closed orbit (period in s, NaN if not).
   * Revolutions of a closed orbit retrace one ellipse, so 1 and 3 revolutions look the same: the
   * 3-revolution choice is then marked as such and a note says what does differ.
   */
  setOrbitContext(period: number): void {
    const closed = Number.isFinite(period) && period > 0;
    const rev3 = this.spanSel.querySelector('option[value="rev3"]') as HTMLOptionElement;
    const rev1 = this.spanSel.querySelector('option[value="rev1"]') as HTMLOptionElement;
    setText(rev1, closed ? '1 revolution (one ellipse)' : '1 revolution');
    setText(rev3, closed ? '3 revolutions (same ellipse retraced)' : '3 revolutions');
    const p = period >= 86400 ? `${(period / 86400).toFixed(2)} d` : `${(period / 3600).toFixed(2)} h`;
    setText(this.spanNote, closed && ['auto', 'rev1', 'rev3'].includes(this.settings.span)
      ? `Closed orbit, period ${p}: every revolution retraces the same ellipse, so 1 and 3 revolutions look alike; perturbations show only over longer spans ("Everything").`
      : '');
  }

  setNodeSummary(text: string): void {
    setText(this.nodeSummary, text);
  }

  private sync(): void {
    const v = this.settings;
    this.drawn.root.hidden = v.span !== 'time';
    this.drawn.setValue(v.spanDays * DAY);
    foldNote(this.folds.units, `${v.distances === 'alt' ? 'Altitude' : 'Radius'}, ${{ met: 'T+', utc: 'UTC', tdb: 'TDB' }[v.timeMode]}`);
    foldNote(this.folds.path, { auto: 'Auto', rev1: '1 revolution', rev3: '3 revolutions', time: `${+v.spanDays.toFixed(2)} d`, all: 'Everything' }[v.span] + (v.brightAll ? ', all bright' : '') + (v.showProfile ? ', as planned too' : ''));
    foldNote(this.folds.points, [v.showNodes ? 'AN / DN' : 'No AN / DN', v.lagrange === 'off' ? '' : 'L1–L5'].filter(Boolean).join(', '));
    foldNote(this.folds.geometry, [v.showAxis && 'axis', v.showEquator && 'equator', v.showTargetPlane && 'node plane'].filter(Boolean).join(', ') || 'None drawn');
  }
}
