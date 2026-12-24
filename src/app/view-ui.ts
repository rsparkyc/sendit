/**
 * What the map draws and how it labels it, for the Map window: distances and
 * times, how much of the flight path is drawn, the bodies' orbit lines, the
 * ascending / descending nodes and Lagrange points, and the reference
 * geometry; each group a fold that says on its line what is set. Display
 * settings persist (view-settings.ts). `flightLength` (the plan's duration,
 * replayed and scored: an ordinary plan edit) goes to the Launch window.
 */
import { el, groupParent, section, setText, setValue } from './dom';
import { keptFold } from './folds';
import { foldNote } from './planner-widgets';
import { missionById } from './missions';
import { BODIES } from './physics';
import type { AppState, Store } from './store';
import type { Editor } from './editor';
import { DAY } from './time';
import { onDistanceMode, setDistanceMode } from './units';
import { onTimeMode, setTimeMode, timeMode } from './timefmt';
import type { PathMode } from './orbit-lines';
import { VIRTUAL, VIRTUAL_NAME, withThe } from './target';
import { saveViewSettings, type DrawSpan, type ViewSettings } from './view-settings';

export class ViewOptions {
  readonly root: HTMLElement;
  /** The flight's length: steps, and the mission's maximum. */
  readonly flightLength: HTMLElement;
  private readonly durText = el('span', { className: 'dur-text' });
  private readonly durNote = el('div', { className: 'hint dur-note' });
  private readonly daysRow: HTMLElement;
  /** What the reference plane is for: with a target set, the node markers are against its plane, not this one. */
  private readonly planeName = el('span');
  private readonly planeNote = el('div', { className: 'hint plane-note' });
  private readonly nodeSummary = el('div', { className: 'hint node-summary' });

  constructor(
    private readonly store: Store<AppState>,
    private readonly editor: Editor,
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
    const span = el('select', { className: 'span-sel', title: 'How much of the flight after the last burn is drawn (display only; the whole flight is still replayed and scored)' });
    for (const [v, t] of [['auto', 'Auto (escape: all; orbit: 3 revs + faint rest)'], ['rev1', '1 revolution'], ['rev3', '3 revolutions'], ['time', 'A chosen time'], ['all', 'Everything']] as const) span.append(el('option', { value: v, textContent: t }));
    span.value = s.span;
    this.spanSel = span;
    span.onchange = () => {
      s.span = span.value as DrawSpan;
      commit();
    };
    const days = el('input', { type: 'text', inputMode: 'decimal', className: 'num', title: 'Days drawn after the last burn', value: String(s.spanDays) });
    days.onchange = () => {
      const v = Number(days.value);
      if (Number.isFinite(v) && v > 0) {
        s.spanDays = v;
        commit();
      }
    };
    this.daysRow = el('label', { className: 'frow' }, el('span', { textContent: 'Days' }), days);
    const bright = el('input', { type: 'checkbox', id: 'show-all-revs' });
    bright.checked = s.brightAll;
    bright.onchange = () => {
      s.brightAll = bright.checked;
      commit();
    };
    // Flight length.
    const b = (t: string, title: string, f: () => void) => {
      const x = el('button', { className: 'btn small', type: 'button', textContent: t, title });
      x.setAttribute('aria-label', title);
      x.onclick = f;
      return x;
    };
    const setDur = (d: number) => {
      const max = this.maxDuration();
      const v = Math.max(3600, Math.min(max ?? Infinity, d));
      if (Number.isFinite(v)) editor.setDuration(Math.round(v));
    };
    const dur = () => store.get().plan.duration;
    const durRow = el('div', { className: 'dur-row' },
      b('÷2', 'Halve the flight length', () => setDur(dur() / 2)),
      b('−1 d', 'Flight length −1 day', () => setDur(dur() - DAY)),
      this.durText,
      b('+1 d', 'Flight length +1 day', () => setDur(dur() + DAY)),
      b('×2', 'Double the flight length', () => setDur(dur() * 2)),
      b('Max', 'Flight length: the mission maximum', () => { const m = this.maxDuration(); if (m) setDur(m); }));
    // Nodes.
    const nodes = el('input', { type: 'checkbox', id: 'show-plane-nodes' });
    nodes.checked = s.showNodes;
    nodes.onchange = () => {
      s.showNodes = nodes.checked;
      commit();
    };
    const plane = el('select', { className: 'plane-sel', title: 'Reference plane of the ascending and descending node markers and of the Orbit panel (inclination, node)' });
    plane.append(el('option', { value: 'equator', textContent: 'Equator of the reference body' }), el('option', { value: 'ecliptic', textContent: 'Ecliptic' }));
    for (const bd of BODIES) if (bd.id !== 'sun') plane.append(el('option', { value: bd.id, textContent: `Orbital plane of ${bd.name}` }));
    plane.value = s.nodePlane;
    plane.onchange = () => {
      s.nodePlane = plane.value;
      commit();
    };
    // Lagrange points.
    const lag = el('select', { className: 'lagrange-sel', title: 'Lagrange points L1–L5 drawn on the map (tap one for what it is)' });
    lag.append(el('option', { value: 'rotating', textContent: 'Of the rotating frame\'s pair' }), el('option', { value: 'focus', textContent: 'Also of the focused body and its parent' }), el('option', { value: 'off', textContent: 'Off' }));
    lag.value = s.lagrange;
    lag.onchange = () => {
      s.lagrange = lag.value as ViewSettings['lagrange'];
      commit();
    };
    // Overlays.
    const ob = el('select', { className: 'overlay-body', title: 'Body whose axis and equator are drawn' });
    ob.append(el('option', { value: '', textContent: 'Focused body' }));
    for (const bd of BODIES) ob.append(el('option', { value: bd.id, textContent: bd.name }));
    ob.value = s.overlayBody;
    ob.onchange = () => {
      s.overlayBody = ob.value;
      commit();
    };
    const chk = (id: string, key: 'showAxis' | 'showEquator' | 'showTargetPlane', text: string) => {
      const c = el('input', { type: 'checkbox', id });
      c.checked = s[key];
      c.onchange = () => {
        s[key] = c.checked;
        commit();
      };
      return el('label', { className: 'check' }, c, ` ${text}`);
    };
    const radius = el('input', { type: 'range', min: '1.05', max: '15', step: '0.05', className: 'disc-radius', title: 'Equator disc radius, body radii' });
    radius.value = String(s.discRadius || 8);
    const radiusText = el('span', { className: 'hint' });
    radius.oninput = () => {
      s.discRadius = Number(radius.value);
      commit();
    };
    const opacity = el('input', { type: 'range', min: '0.05', max: '0.8', step: '0.05', className: 'disc-opacity', title: 'Disc opacity' });
    opacity.value = String(s.discOpacity);
    opacity.oninput = () => {
      s.discOpacity = Number(opacity.value);
      commit();
    };
    this.radiusText = radiusText;
    this.radiusInput = radius;
    const dist = el('select', { className: 'dist-sel', title: 'How distances to bodies are shown everywhere (objectives, markers, events, readouts)' });
    dist.append(el('option', { value: 'alt', textContent: 'Altitude above the surface' }), el('option', { value: 'radius', textContent: 'Radius from the center' }));
    dist.value = s.distances;
    dist.onchange = () => {
      s.distances = dist.value === 'radius' ? 'radius' : 'alt';
      saveViewSettings(s);
      setDistanceMode(s.distances);
    };
    const tm = el('select', { className: 'time-sel', title: 'How points in time are shown everywhere (timeline, nodes, events, markers, readouts); durations stay durations' });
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
    this.animate.onchange = () => {
      s.animateOrbits = this.animate.checked ? 'on' : 'off';
      commit();
    };
    const check = (c: HTMLElement, text: string, title = '') => el('label', { className: 'check', title }, c, ` ${text}`);
    const row = (text: string, c: HTMLElement) => el('label', { className: 'frow' }, el('span', { textContent: text }), c);
    this.flightLength = el('div', { className: 'flight-length' }, durRow, this.durNote);
    this.folds = {
      units: keptFold('map-units', 'Distances and times', true, row('Distances', dist), row('Times', tm)),
      path: keptFold('map-path', 'Flight path', false, row('After last burn', span), this.daysRow, this.spanNote, check(bright, 'Every revolution bright (else only the one at the cursor)')),
      points: keptFold('map-points', 'Nodes and Lagrange points', false, check(nodes, 'Mark ascending and descending nodes'), el('label', { className: 'frow' }, this.planeName, plane), this.planeNote, this.nodeSummary, row('Lagrange', lag)),
      geometry: keptFold('map-geometry', 'Axes and planes', false, row('Body', ob),
        chk('show-axis', 'showAxis', 'Rotation axis (red north, blue south)'),
        chk('show-equator', 'showEquator', 'Equatorial plane'),
        chk('show-target-plane', 'showTargetPlane', 'Node plane disc (when it is an orbital plane)'),
        row('Radius', radius), radiusText, row('Opacity', opacity)),
    };
    const { units, path, points, geometry } = this.folds;
    this.root = section('Map display', 'traj-view', units, path, this.buildPathList(commit, check(this.animate, 'Animate orbits', 'A soft glow travels along each orbit in the direction of motion, slower on longer orbits (display only)')), points, geometry);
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

  private readonly animate = el('input', { type: 'checkbox', id: 'animate-orbits' });
  /** Show whether orbits are animated now (the caller resolves the default with the system's reduced-motion setting). */
  setAnimated(on: boolean): void {
    this.animate.checked = on;
  }

  private readonly folds: Record<'units' | 'path' | 'points' | 'geometry', HTMLDetailsElement>;
  private readonly radiusText: HTMLElement;
  private readonly pathRows: { id: string; state: HTMLElement; buttons: HTMLButtonElement[] }[] = [];
  private pathFold!: HTMLDetailsElement;
  /** The list in parts: the Sun's own, then each planet's moons. */
  private readonly pathGroups: { fold: HTMLDetailsElement; rows: number[] }[] = [];
  private pathAuto: readonly boolean[] = [];

  /** "Orbit lines": per body, Auto / Show / Hide (orbit-lines.ts): the planets, then each one's moons folded away. */
  private buildPathList(commit: () => void, animate: HTMLElement): HTMLElement {
    const modes = this.settings.pathModes;
    const parts = new Map<number, { list: HTMLElement; rows: number[] }>();
    BODIES.forEach((bd, i) => {
      const state = el('span', { className: 'path-state hint' });
      const buttons = (['auto', 'show', 'hide'] as const).map((m) => {
        const b = el('button', { type: 'button', className: 'btn small path-mode', textContent: m === 'auto' ? 'Auto' : m === 'show' ? 'Show' : 'Hide', title: `${bd.name}'s orbit line: ${m === 'auto' ? 'drawn when relevant to the mission and view' : m === 'show' ? 'always drawn' : 'never drawn'}` });
        b.dataset.mode = m;
        b.onclick = () => {
          if (m === 'auto') delete modes[bd.id];
          else modes[bd.id] = m;
          commit();
          this.syncPaths();
        };
        return b;
      });
      this.pathRows.push({ id: bd.id, state, buttons });
      const of = groupParent(i);
      let part = parts.get(of);
      if (!part) parts.set(of, (part = { list: el('div', { className: 'path-list' }), rows: [] }));
      part.rows.push(i);
      part.list.append(el('div', { className: 'path-row', dataset: { body: bd.id } }, el('span', { className: 'path-name' }, bd.name, ' ', state), el('div', { className: 'path-seg', role: 'group' }, ...buttons)));
    });
    const groups = [...parts].sort(([a], [b]) => a - b).map(([of, { list, rows }]) => {
      const f = of < 0 ? keptFold('orbits-sun', 'Around the Sun', false, list) : keptFold(`orbits-${BODIES[of].id}`, `Around ${BODIES[of].name}`, false, list);
      this.pathGroups.push({ fold: f, rows });
      return f;
    });
    const reset = el('button', { type: 'button', className: 'btn small path-reset', textContent: 'All to Auto', title: 'Clear every orbit-line override' });
    reset.onclick = () => {
      for (const k of Object.keys(modes)) delete modes[k];
      commit();
      this.syncPaths();
    };
    this.pathFold = keptFold('map-orbits', 'Orbit lines', false, animate, ...groups, reset);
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
      for (const b of r.buttons) b.setAttribute('aria-pressed', String(b.dataset.mode === m));
      setText(r.state, m === 'auto' ? (on ? '· shown' : '· hidden') : '');
    });
    for (const g of this.pathGroups) foldNote(g.fold, `${g.rows.filter((i) => isOn[i]).length} of ${g.rows.length} drawn`);
    foldNote(this.pathFold, `${drawn} drawn${overrides ? `, ${overrides} set by hand` : ''}`);
  }
  private readonly radiusInput: HTMLInputElement;

  /** Disc radius in body radii and its km readout (the caller knows the body). */
  showRadius(radii: number, km: number): void {
    setValue(this.radiusInput, String(radii));
    setText(this.radiusText, `${radii.toFixed(2)} radii · ${Math.round(km).toLocaleString('en-US')} km from the center`);
  }

  private spanSel!: HTMLSelectElement;
  private readonly spanNote = el('div', { className: 'hint span-note' });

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

  maxDuration(): number | null {
    const def = missionById(this.store.get().missionId)?.def;
    return def?.maxDuration ?? null;
  }

  private sync(): void {
    const st = this.store.get();
    this.daysRow.hidden = this.settings.span !== 'time';
    const v = this.settings;
    foldNote(this.folds.units, `${v.distances === 'alt' ? 'Altitude' : 'Radius'}, ${{ met: 'T+', utc: 'UTC', tdb: 'TDB' }[v.timeMode]}`);
    foldNote(this.folds.path, { auto: 'Auto', rev1: '1 revolution', rev3: '3 revolutions', time: `${v.spanDays} d`, all: 'Everything' }[v.span] + (v.brightAll ? ', all bright' : ''));
    foldNote(this.folds.points, [v.showNodes ? 'AN / DN' : 'No AN / DN', v.lagrange === 'off' ? '' : 'L1–L5'].filter(Boolean).join(', '));
    foldNote(this.folds.geometry, [v.showAxis && 'axis', v.showEquator && 'equator', v.showTargetPlane && 'node plane'].filter(Boolean).join(', ') || 'None drawn');
    const max = this.maxDuration();
    setText(this.durText, `${(st.plan.duration / DAY).toFixed(2)} d${max ? ` / ${(max / DAY).toFixed(1)} max` : ''}`);
    setText(this.durNote, max ? 'Capped by the mission maximum. An objective that needs time in orbit needs the flight to run long enough.' : 'Sandbox: no limit (long flights take longer to replay).');
  }
}
