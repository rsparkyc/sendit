/**
 * Orbit panel: the spacecraft's state and osculating orbit at the time
 * cursor, relative to a reference body (the dominant body by default, or one
 * the player pins, the Sun included), in the reference plane shared with the
 * AN / DN markers (View: the body's equator, the ecliptic, or a target's
 * orbital plane). Updates as the cursor moves (scrub, play, event or node
 * selection, a picked trajectory point). Values are selectable text.
 *
 * The numbers come from orbit-elements.ts (pure). Where the replay knows a
 * real upcoming apsis about the body, it is shown next to the osculating one.
 */
import { bestEstimate } from './ahead';
import { metersPerSecond, readout, span, type ReadoutSource } from './readouts';
import { timeEl } from './time-el';
import { el, section, setText } from './dom';
import { fmtTime, otherTime, parseTime, timeMode, onTimeMode, setTimeMode, nextTimeMode, TIME_MODE_LABEL, setTimeEpoch } from './timefmt';
import { latLon, osculating, planeBasis, type OrbitState } from './orbit-elements';
import { BODIES, bodyIndex } from './physics';
import type { AppState, Store } from './store';
import { distanceRow, fromCenter, onDistanceMode } from './units';
import type { OverGround } from './over-ground';
import { groundOf } from './virtual-place';
import type { TrajectoryEvent } from './mission-layer';

export interface OrbitSource {
  /** Spacecraft [x y z vx vy vz mass] (ICRF barycentric) at absolute time t, or false. */
  craft(t: number, out: Float64Array): boolean;
  /** Body positions and velocities at t (3 per body), or false. */
  bodies(t: number, pos: Float64Array, vel: Float64Array): boolean;
  /** Dominant body id at mission time (as the events list uses). */
  dominant(tMission: number): string;
  /** Reference-plane normal (ICRF) for `center` at t, from the shared node-plane setting; null if none. */
  planeNormal(center: number, t: number, pos: Float64Array, vel: Float64Array): { n: number[]; label: string } | null;
  /** Body-fixed -> ICRF rotation (row-major) at t; NaN if the body has no orientation model. */
  orientation(center: number, t: number, out: Float64Array): number;
  /** Stage active at mission time t and its tag / name. */
  stage(tMission: number): { tag: string; name: string } | null;
}

/** The spacecraft's orbit at the time cursor, as the Orbit panel and the readouts (readouts.ts) show it. */
export interface OrbitAtCursor {
  /** The reference body's id and name. */
  body: string;
  name: string;
  o: OrbitState;
  /** Altitude above the body's reference radius, m. */
  alt: number;
  /** The plane the angles are in. */
  plane: string;
  mass: number;
  latLon: { latDeg: number; lonDeg: number } | null;
  stage: { tag: string; name: string } | null;
  /** Against the body's ground, on average (over-ground.ts); null: not a closed orbit, or no ground. */
  over: OverGround | null;
}

/**
 * The osculating orbit of the spacecraft about body `id` at absolute time t,
 * angles in the given plane ('equator': the body's equator, as the status
 * line uses; 'setting': the shared node-plane setting, as the Orbit panel
 * uses). The one place the app turns the flown state into an orbit: the
 * Orbit panel and the status line both read it.
 */
export function orbitAbout(src: OrbitSource, t: number, id: string, plane: 'equator' | 'setting' = 'setting'): { body: string; o: OrbitState; rel: number[]; mass: number; plane: string } | null {
  const c = bodyIndex(id);
  const pos = new Float64Array(3 * BODIES.length), vel = new Float64Array(3 * BODIES.length), sc = new Float64Array(7);
  if (c < 0 || !src.craft(t, sc) || !src.bodies(t, pos, vel)) return null;
  const B = BODIES[c];
  const rel = [0, 1, 2].map((k) => sc[k] - pos[3 * c + k]).concat([0, 1, 2].map((k) => sc[3 + k] - vel[3 * c + k]));
  let n: number[] | null = null;
  let label = 'ICRF equator';
  if (plane === 'equator') {
    const rot = new Float64Array(9);
    if (Number.isFinite(src.orientation(c, t, rot))) { n = [rot[2], rot[5], rot[8]]; label = `${B.name}'s equator`; }
  } else {
    const pl = src.planeNormal(c, t, pos, vel);
    if (pl) { n = pl.n; label = pl.label; }
  }
  return { body: id, o: osculating(B.gm, rel, planeBasis(n ?? [0, 0, 1])), rel, mass: sc[6], plane: label };
}

export class OrbitPanel {
  readonly root: HTMLElement;
  private readonly titleEl = el('div', { className: 'orbit-title' });
  private readonly pin = el('select', { className: 'orbit-body', title: 'Reference body of the orbit readout' });
  private readonly grid = el('div', { className: 'orbit-grid' });
  private readonly note = el('div', { className: 'hint orbit-note', textContent: 'Osculating elements: the two-body orbit that matches the position and velocity at this instant. This is an N-body flight, so they drift as other bodies and the planet’s oblateness pull; the replay’s real next apsis is shown alongside when known.' });
  /**
   * The same readout as one line, for the strip above the timeline: the orbit at the time cursor,
   * labeled so, next to the map. "Details" opens the Orbit window.
   */
  readonly strip = el('div', { className: 'orbit-strip', role: 'status' });
  private readonly stripText = el('span', { className: 'os-text' });
  onDetails: () => void = () => {};
  private pinned = '';
  private raf = 0;
  /** Last computed state (tests and the status line read it). */
  last: OrbitAtCursor | null = null;
  /** Called when `last` has been worked out anew. */
  onOrbit: () => void = () => {};
  private readonly pos = new Float64Array(3 * BODIES.length);
  private readonly vel = new Float64Array(3 * BODIES.length);
  private readonly sc = new Float64Array(7);
  private readonly rot = new Float64Array(9);

  constructor(private readonly store: Store<AppState>, private readonly src: OrbitSource) {
    this.pin.append(el('option', { value: '', textContent: 'Auto (dominant body)' }));
    for (const b of BODIES) this.pin.append(el('option', { value: b.id, textContent: b.name }));
    this.pin.onchange = () => { this.pinned = this.pin.value; this.schedule(); };
    const det = el('button', { className: 'btn small os-more', type: 'button', textContent: 'Details', title: 'Open the full Orbit readout' });
    det.onclick = () => this.onDetails();
    this.strip.append(el('span', { className: 'os-label', textContent: 'At cursor' }), this.stripText, det);
    this.root = section('Orbit', 'orbit', el('div', { className: 'row wrap' }, this.titleEl, this.pin), this.grid, this.note);
    store.subscribe((s, p) => { if (s.t !== p.t || s.replay !== p.replay || s.ahead !== p.ahead || s.fmt !== p.fmt) this.schedule(); });
    onDistanceMode(() => this.schedule());
    this.schedule();
  }

  /** Re-render on the next frame (the plane setting changed, etc.). */
  schedule(): void {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => { this.raf = 0; this.render(); this.onOrbit(); });
  }

  private render(): void {
    const s = this.store.get();
    const r = bestEstimate(s);
    const t = s.t;
    if (!r || !this.src.craft(t, this.sc) || !this.src.bodies(t, this.pos, this.vel)) {
      setText(this.titleEl, 'Orbit: no flight at the cursor');
      setText(this.stripText, 'no flight at the cursor');
      this.grid.replaceChildren();
      this.last = null;
      return;
    }
    const id = this.pinned || this.src.dominant(t - s.plan.epoch);
    const c = bodyIndex(id);
    const cur = c < 0 ? null : orbitAbout(this.src, t, id, 'setting');
    if (!cur) return;
    const B = BODIES[c];
    const { o, rel, plane } = cur;
    const ll = Number.isFinite(this.src.orientation(c, t, this.rot)) ? latLon(rel, this.rot) : null;
    const stage = this.src.stage(t - s.plan.epoch);
    const now: OrbitAtCursor = (this.last = { body: id, name: B.name, o, alt: o.r - B.refRadius, plane, mass: this.sc[6], latLon: ll, stage, over: groundOf(c, rel, t) });
    setText(this.titleEl, `Orbit about ${B.name}${this.pinned ? ' (pinned)' : ''} · at cursor`);
    const kg = `${Math.round(now.mass).toLocaleString('en-US')} kg`;
    const [dl, dv] = distanceRow(o.r, id, B.name);
    setText(this.stripText, [
      `${B.name}${this.pinned ? ' (pinned)' : ''}`,
      `Pe ${fromCenter(o.rp, id)}`,
      `Ap ${o.bound ? fromCenter(o.ra, id) : 'escape'}`,
      `i ${o.incDeg.toFixed(2)}°`,
      o.bound ? `T ${span(o.period)}` : `v∞ ${metersPerSecond(o.vInf)}`,
      /^Altitude/.test(dl) ? `at ${dv} alt` : /^Radius/.test(dl) ? `at ${dv} radius` : `at ${dv} from the center`,
      metersPerSecond(o.speed),
      stage ? `${stage.tag} ${kg}` : '',
    ].filter(Boolean).join(' · '));
    // Now.
    const rows: [string, string | (string | Node)[], string?][] = [];
    const head = (x: string) => rows.push([x, '', 'h']);
    const x: ReadoutSource = { s, orbit: now, target: null, frame: [], shownDv: () => null };
    /** A row that is a readout of its own (readouts.ts). */
    const take = (key: string, name?: string, cls?: string) => rows.push([name ?? readout(key).name, readout(key).value(x) ?? '—', cls]);
    head('Now');
    rows.push([dl, dv]);
    take('speed', `Speed relative to ${B.name}`);
    rows.push(['Vertical speed · flight-path angle', `${readout('vspeed').value(x)} · ${readout('fpa').value(x)}`]);
    if (ll) {
      const z = (v: number) => v.toFixed(3).replace(/^-(0\.0+)$/, '$1'); // no "-0.000°"
      rows.push(['Latitude · longitude (surface)', `${z(ll.latDeg)}° · ${z(ll.lonDeg)}°`]);
    }
    if (stage) rows.push(['Active stage · mass', `${stage.tag} ${stage.name} · ${kg}`]);
    else rows.push(['Mass', kg]);
    // Orbit.
    head(`Orbit (osculating, ${plane})`);
    take('pe');
    take('ap', undefined, o.bound ? undefined : 'na');
    take('sma');
    take('ecc');
    take('inc');
    take('lan', undefined, o.raanDeg === null ? 'na' : undefined);
    take('argpe', undefined, o.argPeDeg === null ? 'na' : undefined);
    take('anomaly', o.anomalyKind[0].toUpperCase() + o.anomalyKind.slice(1));
    take('period', undefined, o.bound ? undefined : 'na');
    if (readout('gdrift').value(x)) take('gdrift');
    if (!o.bound) {
      take('vinf');
      take('c3');
      if (o.asymptote) rows.push(['Outgoing asymptote (lon · lat in the plane)', `${o.asymptote.lonDeg.toFixed(2)}° · ${o.asymptote.latDeg.toFixed(2)}°`]);
    }
    // Next.
    head('Next');
    const ev = this.nextEvent(r.result.events, id, t);
    const at = (dt: number): string | (string | Node)[] => (Number.isFinite(dt) ? [`in ${span(dt)} · `, timeEl(t + dt - s.plan.epoch)] : '—');
    rows.push(['Periapsis (osculating)', at(o.toPeriapsis)]);
    if (ev.peri) rows.push(['Periapsis (replay)', `in ${span(ev.peri.t - t)} · ${fromCenter(ev.peri.distance, id)}`, 'real']);
    rows.push(['Apoapsis (osculating)', o.bound ? at(o.toApoapsis) : '— (not bound)', o.bound ? undefined : 'na']);
    if (ev.apo) rows.push(['Apoapsis (replay)', `in ${span(ev.apo.t - t)} · ${fromCenter(ev.apo.distance, id)}`, 'real']);
    rows.push(['Ascending node', o.raanDeg === null ? 'undefined (equatorial)' : at(o.toAscending)]);
    rows.push(['Descending node', o.raanDeg === null ? 'undefined (equatorial)' : at(o.toDescending)]);
    this.grid.replaceChildren(...rows.map(([k, v, cls]) => cls === 'h'
      ? el('div', { className: 'orbit-h', textContent: k })
      : el('div', { className: `kv orbit-kv${cls ? ` ${cls}` : ''}` }, el('span', { textContent: k }), el('b', { className: 'sel' }, ...(typeof v === 'string' ? [v] : v)))));
  }

  private nextEvent(events: readonly TrajectoryEvent[], body: string, t: number): { peri?: TrajectoryEvent; apo?: TrajectoryEvent } {
    let peri: TrajectoryEvent | undefined, apo: TrajectoryEvent | undefined;
    for (const e of events) {
      if (e.body !== body || e.t <= t) continue;
      if (!peri && e.kind === 'periapsis') peri = e;
      if (!apo && e.kind === 'apoapsis') apo = e;
      if (peri && apo) break;
    }
    return { peri, apo };
  }
}
