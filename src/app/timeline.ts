/**
 * The timeline under the map: a playhead to scrub through the mission, zoomable.
 *
 *  - Two lanes that share no hit areas. The marks lane above has the burns, nodes, events, plane crossings and
 *    separations; the ruler below is where the playhead is dragged: a press anywhere on it moves the playhead there.
 *    Nothing on the ruler can edit the plan. (The empty places between the marks scrub as well.)
 *  - The playhead (white: a line through both lanes, its grip on the ruler) is the time cursor, `store.t`. It is always
 *    placed from that and the window. "Now" (green) is how far the flight has been flown, and is not dragged.
 *  - The visible window [w0, w1] is a part of the flight [a, b]. Wheel or a trackpad pinch over the track zooms about
 *    the pointer, horizontal wheel pans; on touch a two-finger pinch zooms and pans. Buttons: zoom in, zoom out, fit
 *    all, and presets fit burn / event / revolution. All of them leave the window where they put it: with the playhead
 *    out of view, a button at that edge brings it back. Only when the time itself moves out of the window (playback, a
 *    selection, keys) does the window follow.
 *  - One mapping of time to place for all of it (timeline-scale.ts), over the track's box.
 *  - When zoomed in, an overview strip of the whole flight shows the window;
 *    drag its box to pan, or press beside the box to bring it there.
 *  - The axis labels mission elapsed time in a unit that suits the zoom; the
 *    calendar date of the cursor is in the readout's tooltip.
 *  - Burn spans, nodes, events and plane crossings stay on the axis at every
 *    zoom; ticks closer than a few pixels merge into one.
 *  - Its top edge is dragged to make it taller (timeline-height.ts): the marks get larger, and close ones spread over rows.
 *  - The flight's end is a flag at the right edge (flight-end.ts): drag it, or click it, to set the flight's length.
 *
 * The window only controls what the timeline shows; it never changes what is
 * drawn in 3D (that is the "drawn after the last burn" setting) nor the plan.
 * The window is remembered per flight (mission + plan epoch).
 */
import { bestEstimate } from './ahead';
import { cursorText } from './clock-ui';
import { burnsIgnited, nowT } from './flight';
import { earlyEnd, FlightEnd, type EndEditor } from './flight-end';
import { button, clockButton, el, formatMet, resizeEdge, setText } from './dom';
import { axisTime, fmtTime, otherTime, parseTime, predictedNote, timeMode, onTimeMode, setTimeMode, nextTimeMode, TIME_MODE_LABEL, setTimeEpoch } from './timefmt';
import { stopOfBurn, tourLine } from './kept-tour';
import { nodesOf } from './nodes';
import { Paced } from './paced';
import { stageStyle } from './palette';
import { stageRows } from './vehicle';
import { lookingThrough } from './look-through';
import { WARP_RATES, type AppState, type Store } from './store';
import { centerWindow, clampWindow, followWindow, keyTime, overviewBox, overviewWindow, scrubTime, sideOf, timeAt, xOf, zoomCenter } from './timeline-scale';
import { keepHeight, markRows, MOST, mostHeight, packRows, readHeight, USUAL, type MarkRows } from './timeline-height';
import { formatCalendar, formatRate, tdbToCalendar } from './time';

/** Nice axis steps, s. */
const STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 3 * 3600, 6 * 3600, 12 * 3600, 86400, 2 * 86400, 5 * 86400, 10 * 86400, 30 * 86400, 100 * 86400, 365.25 * 86400, ...[5, 10, 20, 50, 100].map((y) => y * 365.25 * 86400)];
export const MIN_WINDOW = 20; // s
/** Burns of a tour closer than this on average are drawn as one band. */
const BAND_PX = 12;
/** So far either way of the playhead a press takes it, px (.tl-grip is as wide). */
const GRIP_PX = 8;
/** The room at the edge for the button that brings the playhead back, px: no axis label reaches into it. */
const AWAY_PX = 32;

/** Smallest nice step giving at most `maxTicks` ticks over `span` seconds. */
export function niceStep(span: number, maxTicks: number): number {
  for (const s of STEPS) if (span / s <= maxTicks) return s;
  return STEPS[STEPS.length - 1];
}

/**
 * Axis step for a window [w0, w1] (absolute s; labels are mission time from `ep`) drawn `W` px wide:
 * the finest nice step whose longest label (at ~7 px per character of the 11 px monospace font,
 * plus a gap) still fits between neighboring ticks. Long flights get coarse, readable steps.
 */
export function axisStep(w0: number, w1: number, ep: number, W: number, charPx = 7, gapPx = 16): number {
  const span = w1 - w0;
  for (const st of STEPS) {
    const count = span / st;
    if (count > Math.max(2, Math.floor(W / 40))) continue;
    let longest = 0;
    const first = Math.ceil((w0 - ep) / st) * st;
    for (let m = first, k = 0; ep + m <= w1 + 1e-6 && k < 80; m += st, k++) longest = Math.max(longest, axisLabel(m, st).length);
    if (W / Math.max(1, count) >= longest * charPx + gapPx) return st;
  }
  return STEPS[STEPS.length - 1];
}

/** Axis label for mission time `t` (s) at step `step`: drops units finer than the step. */
export function axisLabel(t: number, step: number): string {
  const sign = t < 0 ? '−' : '';
  const a = Math.abs(t);
  const d = Math.floor(a / 86400);
  const h = Math.floor((a % 86400) / 3600);
  const m = Math.floor((a % 3600) / 60);
  const s = Math.round(a % 60);
  if (step >= 86400) return `${sign}${(a / 86400).toFixed(step % 86400 ? 1 : 0)}d`;
  if (step >= 3600) return `${sign}${d ? `${d}d ` : ''}${h}h`;
  if (step >= 60) return `${sign}${d ? `${d}d ` : ''}${h}:${String(m).padStart(2, '0')}`;
  return `${sign}${d || h ? `${d ? `${d}d ` : ''}${h}:` : ''}${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/** Zoom window [w0, w1] by factor f (< 1 zooms in) about time c, clamped to [a, b]. */
export function zoomWindow(w0: number, w1: number, c: number, f: number, a: number, b: number): [number, number] {
  const span = Math.min(b - a, Math.max(MIN_WINDOW, (w1 - w0) * f));
  const u = w1 > w0 ? (c - w0) / (w1 - w0) : 0.5;
  return clampWindow(c - u * span, c - u * span + span, a, b);
}

export interface TimelineMarks {
  /** A burn is being dragged on the map: the marks that come with each new flight may wait a moment (paced.ts). */
  busy(): boolean;
  /** Listed events to tick (absolute time, short label, css kind). `old`: of the flight before an edit, whose own is not here yet (dimmed). */
  events(): { t: number; label: string; kind: string; words?: string; old?: boolean }[];
  /** Plane-node crossings (absolute time, ascending, optional plain-words description). */
  crossings(): { t: number; ascending: boolean; words?: string; old?: boolean }[];
  /** Orbital period at absolute time t (NaN if unbound). */
  period(t: number): number;
  /** Separations (absolute time, label): drawn as draggable markers. */
  separations?(): { t: number; label: string }[];
  /** A separation marker was dragged to absolute time t (on release: one edit). */
  moveSeparation?(j: number, t: number): void;
  /**
   * Where separation j would land if dropped at absolute time t (`last`: where it shows now, a valid time): a time no
   * burn is firing at. The drag preview follows it live, and the drop commits it.
   */
  snapSeparation?(j: number, t: number, last: number): number;
  /** A separation marker was tapped. */
  selectSeparation?(j: number): void;
  /** A burn or separation was double-clicked. */
  openBurn?(): void;
}

interface Mark { x: number; t: number; kind: string; /** Plain words for the tooltip (no time). */ words: string; old?: boolean }

/** Tooltip text for a cluster of marks: one line per mark with its time, capped, "+N more". */
export function tipText(marks: readonly { words: string; t: number }[], when: (t: number) => string, cap = 5): string {
  if (marks.length === 1) return `${marks[0].words} · ${when(marks[0].t)}`;
  const lines = marks.slice(0, cap).map((m) => `${m.words} · ${when(m.t)}`);
  if (marks.length > cap) lines.push(`+${marks.length - cap} more`);
  return `${marks.length} marks here:\n${lines.join('\n')}`;
}

/** The timeline's play: the time cursor runs by itself (look-through.ts). */
export interface TimelinePlay {
  toggle(): void;
  /** The warp rate, which flying shares, a step up or down. */
  warp(d: 1 | -1): void;
}

export class Timeline {
  readonly root: HTMLElement;
  private readonly met = clockButton('', () => setTimeMode(nextTimeMode(timeMode())), 'scrub-met');
  private readonly track = el('div', { className: 'scrub-track' });
  /** The marks above, the ruler below, and the lines through both. */
  private readonly lanes = el('div', { className: 'tl-lanes' });
  private readonly ticks = el('div', { className: 'scrub-ticks' });
  /** In it: the burns, then the marks in rows, then the separations and the end. A tall timeline has hundreds of marks: they are made anew only when they are others (`rowsOf`). */
  private readonly spans = el('div', { className: 'tl-group' });
  private readonly rows = el('div', { className: 'tl-group' });
  private readonly over = el('div', { className: 'tl-group' });
  private rowsOf = '';
  /** Where the playhead is dragged, and the slider of the keyboard. */
  private readonly ruler = el('div', { className: 'tl-ruler', role: 'slider', tabIndex: 0, title: 'Time cursor: press or drag to look anywhere along the flight. Nothing is flown or changed.', ariaLabel: 'Time cursor' });
  private readonly grip = el('div', { className: 'tl-grip' });
  private readonly headLine = el('div', { className: 'tl-headline', ariaHidden: 'true' });
  /** With the playhead out of view: at the edge it is off, brings it back. */
  private readonly away = button('←', () => this.setWindow(centerWindow(this.window(), this.shown(this.store.get()), this.span())), 'small tl-away');
  private readonly axis = el('div', { className: 'scrub-axis', ariaHidden: 'true' });
  private readonly overview = el('div', { className: 'scrub-overview', title: 'Whole flight: drag the box to pan the zoomed timeline, or press where it should go' });
  private readonly ovWin = el('div', { className: 'ov-win' });
  private readonly ovCursor = el('div', { className: 'ov-cursor' });
  private readonly ovNow = el('div', { className: 'ov-now' });
  /** The flown part of the track, and its end: now. */
  private readonly flown = el('div', { className: 'tl-flown', ariaHidden: 'true' });
  private readonly nowMark = el('div', { className: 'tl-now', title: 'Now: the flight has been flown up to here' }, el('span', { textContent: 'Now' }));
  /** The end of the flight as planned: its line on the scale, what a drag of it cuts off, and the flag that sets it. */
  private readonly endLine = el('div', { className: 'tl-endline', ariaHidden: 'true' });
  private readonly endCut = el('div', { className: 'tl-endcut', ariaHidden: 'true' });
  private readonly end: FlightEnd;
  /** Where the flight ends by itself before that, in words. */
  private readonly endedEarly = el('div', { className: 'tl-early', ariaHidden: 'true' });
  /** While the end is dragged: the scale, held as it is, and where the end is. */
  private held: { scale: [number, number]; end: number } | null = null;
  /** The height the player gave the lanes, px. A small browser window shows less of it, and keeps it. */
  private height = readHeight();
  private readonly edge = resizeEdge({
    label: 'Height of the timeline', title: 'Drag to make the timeline taller; double-click for its usual height',
    height: () => this.lanes.getBoundingClientRect().height,
    limits: () => [USUAL, mostHeight(window.innerHeight)],
    set: (h, done) => this.setHeight(h, done),
    giveUp: () => this.setHeight(this.height, false),
    reset: () => this.setHeight(USUAL, true),
  });
  private readonly playBtn: HTMLButtonElement;
  private readonly rate = el('span', { className: 'warp' });
  /** Visible window, absolute s; null = the whole flight. */
  private win: [number, number] | null = null;
  private winKey = '';
  /** The time the window last followed. */
  private followed: number | null = null;
  /** Two fingers are on the track: neither scrubs. */
  private pinching = false;

  constructor(private readonly store: Store<AppState>, private readonly marks: TimelineMarks, editor: EndEditor, play: TimelinePlay, private readonly resized: () => void = () => {}) {
    const b = (text: string, title: string, f: () => void, cls = '') => button(text, f, `small ${cls}`, { title, ariaLabel: title });
    const start = b('⏮', 'Look at the flight’s start (moves the time cursor only)', () => {
      const [a] = this.span();
      store.set({ t: a, paused: true, loadingTarget: a });
    });
    this.playBtn = b('▶', '', () => play.toggle(), 'tl-play');
    // Space on it, reached with the keyboard, is its own: the map's would fly on. After a press with the pointer the keyboard is the map's.
    this.playBtn.addEventListener('keydown', (e) => { if (e.key === ' ' || e.key === 'Enter') e.stopPropagation(); });
    this.playBtn.addEventListener('click', (e) => { if (e.detail > 0) this.playBtn.blur(); });
    const slower = b('«', 'Play slower (Shift+J or ,)', () => play.warp(-1));
    const faster = b('»', 'Play faster (Shift+K or .)', () => play.warp(1));
    const zin = b('+', 'Zoom the timeline in (about the cursor)', () => this.zoom(0.25), 'tl-zin');
    const zout = b('−', 'Zoom the timeline out', () => this.zoom(4), 'tl-zout');
    const fit = b('⤢', 'Fit the whole flight', () => this.setWindow(null), 'tl-fit');
    const presets = el('select', { className: 'ui-input tl-presets', title: 'Fit the timeline to…' });
    for (const [v, t] of [['', 'Fit…'], ['in', 'Zoom in ×4'], ['out', 'Zoom out ×4'], ['all', 'Whole flight'], ['burn', 'Selected burn'], ['event', 'Selected event'], ['rev', 'Current revolution']]) presets.append(el('option', { value: v, textContent: t }));
    presets.onchange = () => {
      this.preset(presets.value);
      presets.value = '';
    };
    this.overview.append(this.ovWin, this.ovNow, this.ovCursor);
    this.ticks.append(this.spans, this.rows, this.over);
    this.ruler.append(this.flown, this.axis, this.grip);
    this.lanes.append(this.ruler, this.nowMark, this.endLine, this.ticks, this.headLine, this.endCut, this.endedEarly, this.away);
    this.track.append(this.overview, this.lanes);
    this.end = new FlightEnd(store, editor, {
      endScale: () => {
        const { plan } = store.get();
        const end = plan.epoch + plan.duration;
        const w = this.window();
        return Math.abs(w[1] - end) < 1e-3 ? w : [plan.epoch, end];
      },
      hold: (scale, end) => {
        this.held = scale && end !== undefined ? { scale, end } : null;
        this.render(store.get());
      },
      width: () => this.width(),
    });
    this.root = el('div', { className: 'panel scrubber' }, el('div', { className: 'tl-play-row' }, start, this.playBtn, el('div', { className: 'tl-rate' }, slower, this.rate, faster)), this.track, this.end.root, el('div', { className: 'tl-zoom' }, zout, zin, fit, presets), this.met, this.edge.root);
    this.setHeight(this.height, false);
    this.wireZoom();
    this.wireRuler();
    this.wireTicks();
    const follow = new Paced(() => this.render(store.get()), () => marks.busy());
    this.renderPlay(store.get());
    store.subscribe((s, p) => {
      if (s.paused !== p.paused || s.clock !== p.clock || s.warpIndex !== p.warpIndex) this.renderPlay(s);
      if (s.t !== p.t && this.ready) this.placeHead(s); // (at once, also where the marks may wait)
      if (s.t !== p.t || s.now !== p.now || s.replay !== p.replay || s.ahead !== p.ahead || s.fmt !== p.fmt || s.selectedNode !== p.selectedNode || s.selectedSeparation !== p.selectedSeparation || s.plan !== p.plan || s.tour !== p.tour || s.selectedEvent !== p.selectedEvent || s.missionId !== p.missionId) follow.ask();
    });
    // First render after the app has finished setting up (the mark getters read state created later).
    requestAnimationFrame(() => {
      this.ready = true;
      this.render(store.get());
      new ResizeObserver(() => this.render(store.get())).observe(this.track);
    });
  }

  private renderPlay(s: AppState): void {
    const plays = lookingThrough(s);
    setText(this.playBtn, plays ? '❚❚' : '▶');
    this.playBtn.ariaLabel = this.playBtn.title = plays ? 'Pause the time cursor (Shift+Space)' : 'Look through the flight from the time cursor: past, now and projected. Nothing is flown (Shift+Space)';
    setText(this.rate, formatRate(WARP_RATES[s.warpIndex]));
    this.rate.title = 'Flight time per real second, the same as the time warp at the top';
  }

  /** The flight span the scrubber covers (absolute s): plan epoch to the end of flight. */
  flightSpan(): [number, number] {
    return this.span();
  }

  private span(): [number, number] {
    const s = this.store.get();
    const a = s.plan.epoch;
    if (this.held) return [a, this.held.scale[1]];
    // Its planned end, unless it ends by itself before that. (A new length counts at once: the scale does not wait for
    // the replay, nor does it follow a preview, which ends where it was cut.)
    return [a, Math.max(earlyEnd(s)?.t ?? a + s.plan.duration, a + 1)];
  }

  /** The visible window, absolute s. */
  window(): [number, number] {
    if (this.held) return this.held.scale;
    const [a, b] = this.span();
    if (!this.win) return [a, b];
    return clampWindow(this.win[0], this.win[1], a, b);
  }

  /** Make the lanes this tall. (The marks follow when the track has its new size: the observer's render.) `done`: not still being dragged. */
  private setHeight(h: number, done: boolean): void {
    this.root.classList.toggle('tall', h > USUAL);
    this.lanes.style.height = `clamp(${USUAL}px, ${h}px, ${MOST * 100}vh)`;
    if (!done) return;
    this.height = h;
    keepHeight(h);
    this.resized();
  }

  /** The track's width, px. */
  private width(): number {
    return this.lanes.getBoundingClientRect().width || 300;
  }

  /** How far into the track a pointer is, px. */
  private xIn(clientX: number): number {
    return clientX - this.lanes.getBoundingClientRect().left;
  }

  /** The time the playhead stands at: the cursor's, on the flight. */
  private shown(s: AppState): number {
    const [a, b] = this.span();
    return Math.max(a, Math.min(b, s.t));
  }

  setWindow(w: [number, number] | null): void {
    if (this.sepDrag) return; // (the scale stands still under it)
    const [a, b] = this.span();
    this.win = w && w[1] - w[0] < (b - a) * 0.999 ? clampWindow(w[0], w[1], a, b) : null;
    this.persist();
    this.render(this.store.get());
  }

  /** Zoom about a time; without one, about the playhead (zoomCenter). */
  zoom(f: number, at?: number): void {
    const [a, b] = this.span();
    const [w0, w1] = this.window();
    const about = at ?? zoomCenter([w0, w1], this.store.get().t);
    this.setWindow(zoomWindow(w0, w1, Math.max(a, Math.min(b, about)), f, a, b));
  }

  private preset(kind: string): void {
    const s = this.store.get();
    const ep = s.plan.epoch;
    if (kind === 'all') return this.setWindow(null);
    if (kind === 'in') return this.zoom(0.25);
    if (kind === 'out') return this.zoom(4);
    if (kind === 'burn') {
      const nodes = nodesOf(s.plan);
      const n = nodes[s.selectedNode ?? 0];
      if (!n) return;
      const r = bestEstimate(s);
      const flown = r?.plan === s.plan ? r.result.burns[s.selectedNode ?? 0]?.burnTime : undefined;
      const t0 = ep + n.burn.start, t1 = t0 + (flown ?? n.burn.duration);
      const m = Math.max(30, 0.25 * (t1 - t0));
      return this.setWindow([t0 - m, t1 + m]);
    }
    if (kind === 'event') {
      const ev = s.selectedEvent !== null ? bestEstimate(s)?.result.events[s.selectedEvent] : undefined;
      const t = ev?.t ?? s.selectedCrossing?.t ?? s.t;
      const P = this.marks.period(t);
      const half = Number.isFinite(P) ? P / 8 : 3600;
      return this.setWindow([t - half, t + half]);
    }
    if (kind === 'rev') {
      const P = this.marks.period(s.t);
      if (!Number.isFinite(P)) return this.setWindow([s.t - 43200, s.t + 43200]);
      return this.setWindow([s.t - 0.1 * P, s.t + 0.9 * P]);
    }
  }

  private persist(): void {
    try {
      const all = JSON.parse(localStorage.getItem('sendit.timeline.v1') ?? '{}') as Record<string, [number, number] | null>;
      if (this.win) all[this.winKey] = this.win;
      else delete all[this.winKey];
      const keys = Object.keys(all);
      for (const k of keys.slice(0, Math.max(0, keys.length - 20))) delete all[k];
      localStorage.setItem('sendit.timeline.v1', JSON.stringify(all));
    } catch {
      /* not persistent */
    }
  }

  private restore(key: string): void {
    this.winKey = key;
    this.win = null;
    try {
      const all = JSON.parse(localStorage.getItem('sendit.timeline.v1') ?? '{}');
      const w = all[key];
      if (Array.isArray(w) && w.length === 2 && w.every(Number.isFinite)) this.win = [w[0], w[1]];
    } catch {
      /* none */
    }
  }

  private wireZoom(): void {
    const tAtX = (clientX: number) => timeAt(this.xIn(clientX), this.window(), this.width());
    this.track.addEventListener('wheel', (e) => {
      e.preventDefault();
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        const [w0, w1] = this.window();
        const dt = (e.deltaX / this.width()) * (w1 - w0);
        this.setWindow([w0 + dt, w1 + dt]);
      } else this.zoom(Math.exp(e.deltaY * (e.ctrlKey ? 0.01 : 0.002)), tAtX(e.clientX));
    }, { passive: false });
    // Two-finger pinch / pan on touch.
    const pts = new Map<number, number>();
    let pinch: { d: number; mid: number; w: [number, number] } | null = null;
    this.track.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'touch') return;
      pts.set(e.pointerId, e.clientX);
      if (pts.size === 2) {
        const [x0, x1] = [...pts.values()];
        this.pinching = true;
        pinch = { d: Math.max(20, Math.abs(x1 - x0)), mid: tAtX((x0 + x1) / 2), w: this.window() };
      }
    }, true);
    this.track.addEventListener('pointermove', (e) => {
      if (!pts.has(e.pointerId)) return;
      pts.set(e.pointerId, e.clientX);
      if (pinch && pts.size === 2) {
        e.preventDefault();
        const [x0, x1] = [...pts.values()];
        const d = Math.max(20, Math.abs(x1 - x0));
        const [a, b] = this.span();
        const [p0, p1] = pinch.w;
        const span = Math.min(b - a, Math.max(MIN_WINDOW, ((p1 - p0) * pinch.d) / d));
        const u = this.xIn((x0 + x1) / 2) / this.width();
        this.setWindow([pinch.mid - u * span, pinch.mid - u * span + span]);
      }
    }, true);
    const up = (e: PointerEvent) => {
      pts.delete(e.pointerId);
      if (pts.size < 2) pinch = null;
      if (!pts.size) this.pinching = false;
    };
    this.track.addEventListener('pointerup', up, true);
    this.track.addEventListener('pointercancel', up, true);
    this.wireOverview();
  }

  /** The overview strip: its box is dragged by where it is taken; a press beside it brings its middle there first. */
  private wireOverview(): void {
    const strip = this.overview;
    // (`at`: the place in the box that is under the pointer, 0 to 1 from its left. Each move goes by it, not by the move before.)
    let drag: { id: number; x: number; at: number } | null = null;
    const xIn = (clientX: number) => clientX - strip.getBoundingClientRect().left;
    const box = () => overviewBox(this.window(), this.span(), this.width());
    const bring = (x: number, at: number) => this.setWindow(overviewWindow(x - at * box().w, this.window(), this.span(), this.width()));
    strip.addEventListener('pointerdown', (e) => {
      if (drag || e.button !== 0) return;
      e.preventDefault();
      try { strip.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
      const x = xIn(e.clientX), was = box();
      if (x < was.x || x > was.x + was.w) bring(x, 0.5);
      // (At an end of the flight the box stops short of the pointer's: what is under it then is what is held.)
      const now = box();
      drag = { id: e.pointerId, x: e.clientX, at: (x - now.x) / now.w };
      strip.classList.add('dragging');
    });
    strip.addEventListener('pointermove', (e) => {
      if (drag?.id !== e.pointerId || e.clientX === drag.x) return;
      drag.x = e.clientX;
      bring(xIn(e.clientX), drag.at);
    });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) strip.addEventListener(type, (e) => {
      if (drag?.id !== e.pointerId) return;
      drag = null;
      strip.classList.remove('dragging');
    });
  }

  /** The ruler: a press moves the playhead there, a drag scrubs. Taken by its grip, it keeps its place under the pointer. */
  private wireRuler(): void {
    const { ruler, store } = this;
    let drag: { id: number; off: number } | null = null;
    const to = (clientX: number) => {
      const t = scrubTime(this.xIn(clientX) - drag!.off, this.window(), this.width());
      if (t !== store.get().t) this.seek(t);
    };
    this.lanes.addEventListener('pointerdown', (e) => {
      // (Between the marks too: whoever reaches for the playhead's line there means the playhead. A mark has its own press.)
      if (drag || e.button !== 0 || !(e.target === this.lanes || ruler.contains(e.target as Node))) return;
      e.preventDefault(); // (selects no text)
      ruler.focus({ preventScroll: true });
      ruler.classList.add('pointed');
      try { ruler.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
      const off = this.xIn(e.clientX) - xOf(this.shown(store.get()), this.window(), this.width()), held = Math.abs(off) <= GRIP_PX;
      drag = { id: e.pointerId, off: held ? off : 0 };
      ruler.classList.add('dragging');
      // (Held still, the playhead stands still too, also in playback.)
      if (held) this.seek(store.get().t);
      else to(e.clientX);
    });
    ruler.addEventListener('pointermove', (e) => { if (drag?.id === e.pointerId && !this.pinching) to(e.clientX); });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) ruler.addEventListener(type, (e) => {
      if (drag?.id !== e.pointerId) return;
      drag = null;
      ruler.classList.remove('dragging');
    });
    // (J and K are the app's, wherever the focus is: time-keys.ts.)
    ruler.addEventListener('blur', () => ruler.classList.remove('pointed'));
    ruler.addEventListener('keydown', (e) => {
      ruler.classList.remove('pointed'); // (the focus ring is for the keys)
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const t = keyTime(e.key, e.shiftKey, this.shown(store.get()), this.window(), this.width(), this.span());
      if (t === null) return;
      e.preventDefault();
      e.stopPropagation();
      this.seek(t);
    });
  }

  /** The playhead, from the time and the window alone. */
  private placeHead(s: AppState): void {
    const win = this.window(), [a, b] = this.span(), t = this.shown(s), side = sideOf(t, win);
    const left = `${Math.max(0, Math.min(100, xOf(t, win, 100)))}%`;
    for (const e of [this.grip, this.headLine]) {
      e.hidden = side !== 0;
      e.style.left = left;
    }
    this.away.hidden = side === 0;
    if (side) {
      setText(this.away, side < 0 ? '←' : '→');
      this.away.classList.toggle('after', side > 0);
      this.away.title = `The time cursor is ${side < 0 ? 'before' : 'after'} the part shown (${fmtTime(t - a, 0)}): bring it into view`;
      this.away.setAttribute('aria-label', 'Bring the time cursor into view');
    }
    const say = (k: string, v: string) => { if (this.ruler.getAttribute(k) !== v) this.ruler.setAttribute(k, v); };
    say('aria-valuemin', '0');
    say('aria-valuemax', String(Math.round(b - a)));
    say('aria-valuenow', String(Math.round(t - a)));
    say('aria-valuetext', `${fmtTime(t - a, 0)}. ${cursorText(s)}`);
  }

  /** The mark tooltip (one, on the page body so the panel cannot clip it). */
  private readonly tip = el('div', { className: 'tl-tip', role: 'tooltip' });
  private tipTimer = 0;
  /** Repeated clicks on one cluster step through its marks. */
  private cycle: { key: string; i: number } | null = null;

  private showTip(target: HTMLElement, text: string, autoHide: number): void {
    if (!this.tip.isConnected) document.body.append(this.tip);
    this.tip.textContent = text;
    this.tip.hidden = false;
    const r = target.getBoundingClientRect();
    const w = this.tip.offsetWidth, h = this.tip.offsetHeight;
    const x = Math.max(6, Math.min(window.innerWidth - w - 6, r.left + r.width / 2 - w / 2));
    const y = r.top - h - 14 >= 4 ? r.top - h - 14 : r.bottom + 8;
    this.tip.style.left = `${x}px`;
    this.tip.style.top = `${y}px`;
    clearTimeout(this.tipTimer);
    if (autoHide) this.tipTimer = window.setTimeout(() => this.hideTip(), autoHide);
  }

  private hideTip(): void {
    clearTimeout(this.tipTimer);
    this.tip.hidden = true;
  }

  /** Move the time cursor to absolute time t, as a scrub does. */
  private seek(t: number): void {
    const [a, b] = this.span();
    const c = Math.max(a, Math.min(b, t));
    this.store.set({ t: c, paused: true, loadingTarget: c });
  }

  /**
   * Ticks and burn spans: hover (mouse) shows the tooltip; a click / tap moves the
   * cursor to the mark (a cluster: the first, then the next on each repeated click)
   * and shows the tooltip. A drag that starts on a mark scrubs, as on the ruler.
   * Separation markers have their own handlers (they stop propagation).
   */
  private wireTicks(): void {
    const markOf = (e: Event) => (e.target as HTMLElement).closest?.<HTMLElement>('[data-tip]') ?? null;
    this.ticks.addEventListener('pointerover', (e) => {
      const m = markOf(e);
      if (m && e.pointerType === 'mouse' && !press) this.showTip(m, m.dataset.tip ?? '', 0);
    });
    this.ticks.addEventListener('pointerout', (e) => {
      if (e.pointerType === 'mouse' && markOf(e) && !press) this.hideTip();
    });
    let press: { id: number; x0: number; times: number[]; tip: string; key: string; moved: boolean; el: HTMLElement } | null = null;
    this.ticks.addEventListener('pointerdown', (e) => {
      const m = markOf(e);
      if (!m || (e.pointerType === 'mouse' && e.button !== 0)) return;
      e.preventDefault();
      try { this.ticks.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
      const times = (m.dataset.times ?? '').split(',').map(Number).filter(Number.isFinite);
      press = { id: e.pointerId, x0: e.clientX, times, tip: m.dataset.tip ?? '', key: m.dataset.times ?? '', moved: false, el: m };
    });
    this.ticks.addEventListener('pointermove', (e) => {
      if (!press || press.id !== e.pointerId) return;
      if (!press.moved && Math.abs(e.clientX - press.x0) > 4) {
        press.moved = true;
        this.hideTip();
      }
      if (press.moved) this.seek(scrubTime(this.xIn(e.clientX), this.window(), this.width()));
    });
    const end = (e: PointerEvent, commit: boolean) => {
      if (!press || press.id !== e.pointerId) return;
      const p = press;
      press = null;
      if (!commit || p.moved || !p.times.length) return;
      if (p.el.dataset.fit) {
        const [a, b] = p.el.dataset.fit.split(',').map(Number);
        this.hideTip();
        this.seek(p.times[0]);
        return this.setWindow([a, b]);
      }
      const i = this.cycle && this.cycle.key === p.key ? (this.cycle.i + 1) % p.times.length : 0;
      this.cycle = { key: p.key, i };
      this.seek(p.times[i]);
      // The mark element may have been re-rendered by the seek: place the tip from the fresh one.
      const fresh = [...this.ticks.querySelectorAll<HTMLElement>('[data-tip]')].find((x) => x.dataset.times === p.key) ?? p.el;
      const lines = p.tip;
      this.showTip(fresh.isConnected ? fresh : this.grip, lines, e.pointerType === 'mouse' ? 0 : 3500);
    };
    // The first click draws the marks anew, so the double click's own target says nothing: go by what was pressed.
    let burn = false;
    this.ticks.addEventListener('pointerdown', (e) => { burn = !!(e.target as Element).closest('.span.burn, .tick.node, .tick.sep'); }, { capture: true });
    this.ticks.addEventListener('dblclick', () => { if (burn) this.marks.openBurn?.(); });
    this.ticks.addEventListener('pointerup', (e) => end(e, true));
    this.ticks.addEventListener('pointercancel', (e) => end(e, false));
    this.track.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse' && !press) this.hideTip(); });
  }

  private ready = false;
  /** A separation marker being dragged: index, pointer start, and the time it shows. */
  private sepDrag: { j: number; x0: number; t0: number; t: number; moved: boolean; el: HTMLElement } | null = null;

  private wireSeparation(tk: HTMLElement, j: number, t: number): void {
    tk.addEventListener('pointerdown', (e) => {
      if (this.sepDrag || e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      try { tk.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
      this.sepDrag = { j, x0: e.clientX, t0: t, t, moved: false, el: tk };
      tk.classList.add('dragging');
      window.addEventListener('keydown', giveUp, true);
    });
    tk.addEventListener('pointermove', (e) => {
      const d = this.sepDrag;
      if (!d || d.j !== j) return;
      const [w0, w1] = this.window();
      const dx = e.clientX - d.x0;
      if (Math.abs(dx) > 3) d.moved = true;
      if (!d.moved) return;
      const [a, b] = this.span();
      const raw = Math.max(a, Math.min(b, d.t0 + (dx / this.width()) * (w1 - w0)));
      d.t = this.marks.snapSeparation ? this.marks.snapSeparation(j, raw, d.t) : raw;
      tk.style.left = `${xOf(d.t, [w0, w1], 100)}%`;
      tk.title = `Separation → ${fmtTime(d.t - this.store.get().plan.epoch, 0)} (release to move, Esc to put it back)`;
    });
    const end = (commit: boolean) => {
      const d = this.sepDrag;
      if (!d || d.j !== j) return;
      this.sepDrag = null;
      window.removeEventListener('keydown', giveUp, true);
      tk.classList.remove('dragging');
      if (!commit) return this.render(this.store.get());
      if (d.moved) this.marks.moveSeparation?.(j, this.marks.snapSeparation ? d.t : Math.round(d.t));
      else this.marks.selectSeparation?.(j);
      this.refresh(); // (what came while it was held, also when it is put down where it was)
    };
    const giveUp = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      end(false);
    };
    tk.addEventListener('pointerup', () => end(true));
    for (const type of ['pointercancel', 'lostpointercapture'] as const) tk.addEventListener(type, () => end(false));
  }

  /** Draw again: the marks have changed. */
  refresh(): void {
    this.render(this.store.get());
  }

  private render(s: AppState): void {
    if (!this.ready || this.sepDrag) return;
    const key = `${s.missionId}:${s.plan.epoch}`;
    if (key !== this.winKey) this.restore(key);
    const [a, b] = this.span();
    let [w0, w1] = this.window();
    // Follow the cursor when it has moved, and only then: a zoom or a pan stays where it is put.
    if (this.win && !this.held && this.followed !== null && s.t !== this.followed) this.win = [w0, w1] = followWindow([w0, w1], s.t, [a, b]);
    if (!this.held) this.followed = s.t;
    const zoomed = !!this.win;
    this.root.classList.toggle('zoomed', zoomed);
    this.placeHead(s);
    const clock = (t: number) => `${fmtTime(t - s.plan.epoch, 0)}${timeMode() === 'met' ? ' MET' : ''}`;
    setText(this.met, clock(s.t));
    // (As wide as at the planned end: "1d" coming in would make the track narrower in the middle of a drag. Nor does it change while the end is dragged.
    // One more: in some fonts "MET" is wider than three digits.)
    if (!this.held) this.met.style.minWidth = `${clock(s.plan.epoch + s.plan.duration).length + 1}ch`;
    const cal = tdbToCalendar(s.t);
    this.met.title = otherTime(s.t - s.plan.epoch) + predictedNote(s.t - s.plan.epoch);
    // Overview.
    const box = overviewBox([w0, w1], [a, b], this.width()); // (the strip is as wide as the track, and not laid out yet when it first shows)
    this.ovWin.style.left = `${box.x}px`;
    this.ovWin.style.width = `${box.w}px`;
    this.ovCursor.style.left = `${((s.t - a) / (b - a)) * 100}%`;
    // Now, and what has been flown.
    const now = nowT(s);
    const nx = ((now - w0) / (w1 - w0)) * 100;
    this.ovNow.style.left = `${((now - a) / (b - a)) * 100}%`;
    this.flown.style.width = `${Math.max(0, Math.min(100, nx))}%`;
    this.nowMark.hidden = nx < 0 || nx > 100;
    this.nowMark.style.left = `${nx}%`;
    // The end.
    const ended = earlyEnd(s);
    const end = this.held?.end ?? s.plan.epoch + s.plan.duration;
    const ex = ((end - w0) / (w1 - w0)) * 100;
    const off = !this.held && ex > 100.001;
    this.endLine.hidden = off;
    this.endLine.style.left = `${Math.min(100, ex)}%`;
    this.root.classList.toggle('end-off', off && !ended);
    this.endCut.hidden = !this.held || ex >= 99.5;
    this.endCut.style.left = `${Math.max(0, ex)}%`;
    this.end.render(s);
    const early = ended ? ((ended.t - w0) / (w1 - w0)) * 100 : NaN;
    this.endedEarly.hidden = !(early >= 0 && early <= 100.001);
    if (ended) setText(this.endedEarly, `Ends early: ${ended.how.toLowerCase()}`);
    const W = this.width();
    // (It stands before its mark, or after it where that is off the scale's start or on "Now".)
    const wide = (this.endedEarly.textContent!.length * 7 * 100) / W, room = nx < early - 0.1 ? nx + 3000 / W : 0;
    const after = early - wide < room && early + wide < 100;
    this.endedEarly.classList.toggle('after', after);
    this.endedEarly.style.left = `${after ? Math.max(early, room) : early}%`; // (clear of "Now" also where that is just before it)
    // Axis.
    const step = axisStep(w0, w1, s.plan.epoch, W);
    const ep = s.plan.epoch;
    const first = Math.ceil((w0 - ep) / step) * step;
    const labels: HTMLElement[] = [], awayTo = sideOf(this.shown(s), [w0, w1]);
    for (let m = first; ep + m <= w1 + 1e-6; m += step) {
      const x = xOf(ep + m, [w0, w1], W), lab = el('span', { className: 'ax', textContent: axisTime(m, step, axisLabel) }), half = (lab.textContent!.length * 7) / 2;
      if (awayTo && (awayTo < 0 ? x : W - x) - half < AWAY_PX) continue;
      lab.style.left = `${(x / W) * 100}%`;
      // (The last one ends before the box at the end of the scale, 21 px on; its mark stays at its time.)
      const over = x - W + half - 18;
      if (over > 0) {
        lab.style.marginLeft = `${-over}px`;
        lab.style.setProperty('--in', `${over}px`);
      }
      labels.push(lab);
      if (labels.length > 60) break;
    }
    this.axis.replaceChildren(...labels);
    // Ticks: burn spans, nodes, events, crossings; in rows, and clustered.
    this.edge.sync();
    const infos = nodesOf(s.plan);
    const size = markRows(this.lanes.getBoundingClientRect().height, infos.length > 0);
    this.lanes.style.setProperty('--burn-h', `${size.burn}px`);
    this.lanes.style.setProperty('--mark-h', `${size.mark}px`);
    /** What marks of one point in time keep clear of where there are more rows: the burns, and the tags over them (from, to, and up to which row), px. */
    const taken: [number, number, number][] = [];
    const out: HTMLElement[] = [];
    const r = bestEstimate(s);
    const flown = r && r.plan === s.plan && r.preview === null ? r.result.burns : null;
    const rows = stageRows(s.plan);
    const staged = rows.length > 1;
    const fired = burnsIgnited(s.plan);
    const px = (t: number) => xOf(t, [w0, w1], W);
    // A tour of moons: one band while its burns are too close to tell apart; a click fits it, and its burns show by themselves.
    const stopOf = stopOfBurn(s.tour);
    const tourTimes = infos.flatMap((n, i) => (stopOf.has(i) ? [ep + n.burn.start] : []));
    const ends = [Math.min(...tourTimes), Math.max(...tourTimes)] as const;
    const banded = tourTimes.length > 5 && (px(ends[1]) - px(ends[0])) / (tourTimes.length - 1) < BAND_PX;
    const hidden = (i: number) => banded && stopOf.has(i) && s.selectedNode !== i;
    if (banded && px(ends[1]) > 0 && px(ends[0]) < W) {
      const [x0, x1] = [Math.max(0, px(ends[0])), Math.min(W, px(ends[1]))];
      const text = tourLine(s.tour!, tourTimes.length);
      const band = markEl('tl-tour', `${text} · ${fmtTime(ends[0] - ep, 0)} to ${fmtTime(ends[1] - ep, 0)}\nClick to see its burns`, [ends[0]], text);
      const m = 0.03 * (ends[1] - ends[0]);
      band.dataset.fit = `${ends[0] - m},${ends[1] + m}`;
      band.style.left = `${(x0 / W) * 100}%`;
      band.style.width = `${((x1 - x0) / W) * 100}%`;
      taken.push([x0, x1, 0]);
      out.push(band);
    }
    infos.forEach((n, i) => {
      if (hidden(i)) return;
      const row = rows[n.stage];
      const ss = stageStyle(n.stage, !row || row.isSpacecraft, row?.tag);
      const t0 = ep + n.burn.start;
      const dur = flown?.[i] ? flown[i].burnTime : n.burn.duration;
      const short = !!flown?.[i] && flown[i].burnTime < n.burn.duration * 0.999;
      const x0 = ((t0 - w0) / (w1 - w0)) * 100;
      const w = (dur / (w1 - w0)) * 100;
      const left = (x0 * W) / 100, tagged = staged && w > 3;
      taken.push([left, left + (w * W) / 100, 0]);
      if (x0 > 100 || x0 + w < 0) return;
      if (tagged) taken.push([Math.max(0, left), Math.max(0, left) + 8 * ss.tag.length, 1]);
      const burnTip = `Burn ${i + 1}${i < fired ? ' (flown)' : ''}${staged ? ` · fired by ${row?.name ?? ss.tag} (${ss.tag})` : ''} · ${fmtTime(n.burn.start, 0)} to ${fmtTime(n.burn.start + dur, 0)}${short ? ' (cut short: out of propellant)' : ''}`;
      const sp = markEl(`span burn${short ? ' short' : ''}${s.selectedNode === i ? ' selected' : ''}`, burnTip, [t0]);
      if (touchUi()) sp.removeAttribute('role');
      sp.style.setProperty('--stage', ss.color);
      sp.dataset.stage = ss.tag;
      // The tag written on the span when there is room (CSS hides it on narrow spans); color is the second cue.
      if (tagged) sp.append(el('span', { className: 'span-tag', textContent: ss.tag }));
      sp.style.left = `${Math.max(0, x0)}%`;
      sp.style.width = `${Math.min(100 - Math.max(0, x0), Math.max(w, 0))}%`;
      out.push(sp);
    });
    const pts: Mark[] = [];
    // (At its ignition, the time it says.)
    infos.forEach((n, i) => hidden(i) || pts.push({ x: px(ep + n.burn.start), t: ep + n.burn.start, kind: 'node', words: `Maneuver node ${i + 1}${staged ? ` · ${stageStyle(n.stage, !rows[n.stage] || rows[n.stage].isSpacecraft, rows[n.stage]?.tag).tag}` : ''}` }));
    for (const e of this.marks.events()) pts.push({ x: px(e.t), t: e.t, kind: e.kind, words: e.words ?? e.label, old: e.old });
    for (const c of this.marks.crossings()) pts.push({ x: px(c.t), t: c.t, kind: c.ascending ? 'pnode an' : 'pnode dn', words: c.words ?? `${c.ascending ? 'Ascending' : 'Descending'} node (crosses the reference plane)`, old: c.old });
    const when = (t: number) => fmtTime(t - ep, 0);
    // (Its passes and turns are as close as its burns: they come with them, and what ended the flight always shows.)
    const covered = (p: Mark) => banded && p.kind !== 'node' && p.kind !== 'failure' && p.t >= ends[0] && p.t <= ends[1];
    const endedAt = r && r.result.outcome !== 'completed' && Number.isFinite(r.result.finalT) ? r.result.finalT : null;
    if (endedAt !== null) taken.push([px(endedAt), px(endedAt), 0]);
    const clear = size.mark / 2 + 2;
    // (A node stands on its burn.)
    const inTheWay = (p: Mark, row: number) => size.rows > 1 && (p.kind === 'node' ? row > 0 : taken.some(([from, to, up]) => row <= up && p.x > from - clear && p.x < to + clear));
    const shown = pts.filter((p) => !covered(p));
    const rowsOf = JSON.stringify([w0, w1, W, size, ep, timeMode(), taken, shown.map((p) => [p.t, p.kind, p.words, p.old])]);
    if (rowsOf !== this.rowsOf) this.rows.replaceChildren(...this.drawRows(shown, size, W, inTheWay, when));
    this.rowsOf = rowsOf;
    const over: HTMLElement[] = [];
    // Separations: draggable (release moves it: one edit, one undo step); a tap selects it.
    (this.marks.separations?.() ?? []).forEach((sp, j) => {
      const x = px(sp.t);
      if (x < -2 || x > W + 2) return;
      const tk = el('span', { className: `tick sep${s.selectedSeparation === j && s.selectedNode === null ? ' selected' : ''}`, title: `${sp.label} ${fmtTime(sp.t - ep, 0)}: drag to move, double-click to edit` });
      tk.dataset.sep = String(j);
      tk.setAttribute('aria-label', `${sp.label} at ${fmtTime(sp.t - ep, 0)}`);
      tk.append(el('span', { className: 'sep-glyph', textContent: '✂' }));
      tk.style.left = `${(x / W) * 100}%`;
      if (sp.t <= now && s.now !== null) {
        // Already dropped: it can be looked at, not moved.
        tk.title = `${sp.label} ${fmtTime(sp.t - ep, 0)}: done`;
        tk.classList.add('done');
        tk.addEventListener('click', () => this.marks.selectSeparation?.(j));
      } else this.wireSeparation(tk, j, sp.t);
      over.push(tk);
    });
    if (endedAt !== null && endedAt <= w1) {
      const t = markEl('tick end', `End of flight · ${fmtTime(endedAt - ep, 0)}`, [endedAt]);
      t.style.left = `${((endedAt - w0) / (w1 - w0)) * 100}%`;
      over.push(t);
    }
    this.spans.replaceChildren(...out);
    this.over.replaceChildren(...over);
  }

  /** The marks of points in time, in their rows; those that no row has room for as one. */
  private drawRows(shown: readonly Mark[], size: MarkRows, W: number, inTheWay: (p: Mark, row: number) => boolean, when: (t: number) => string): HTMLElement[] {
    const out: HTMLElement[] = [];
    for (const { row, marks } of packRows(shown, size.rows, size.mark + 2, inTheWay)) {
      const g = marks.filter((p) => p.x >= -2 && p.x <= W + 2);
      if (!g.length) continue;
      const kinds = new Set(g.map((p) => p.kind));
      const k = kinds.has('failure') ? 'failure' : kinds.has('node') ? 'node' : [...kinds][0];
      const tip = tipText(g, when);
      const tk = markEl(`tick ${k}${g.length > 1 ? ' many' : ''}${g.every((p) => p.old) ? ' old' : ''}`, tip, g.map((p) => p.t));
      tk.style.left = `${(g[0].x / W) * 100}%`;
      tk.style.setProperty('--foot', `${size.foot(row)}px`);
      // (Up to the row above, or from the highest one over the line above it.)
      if (row < size.rows - 1) tk.style.setProperty('--up', `${size.foot(row + 1) - size.foot(row) - size.mark}px`);
      out.push(tk);
    }
    return out;
  }
}

/** A mark that explains itself and is clicked (wireTicks): its tooltip and the times it stands for. */
function markEl(className: string, tip: string, times: readonly number[], name = tip.replace(/\n/g, '; ')): HTMLElement {
  const e = el('span', { className, role: 'button', tabIndex: -1 });
  e.setAttribute('aria-label', name);
  e.dataset.tip = tip;
  e.dataset.times = times.join(',');
  return e;
}

/** Touch layouts: burn bars are not tap targets (too thin; the node mark at their center is). */
function touchUi(): boolean {
  return document.documentElement.classList.contains('touch');
}
