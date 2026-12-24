/**
 * The planner: a window over the map (layout.ts addWindow), which stays live
 * around it, with four tabs:
 *  - Transfer: porkchop heatmap with contours, readout by hover or drag, a
 *    selected cell that stays selected; from the selection, launch timing and
 *    azimuth into a plane containing the departure asymptote, an inserted
 *    departure node, and refinement by the corrector.
 *  - Target flyby: the corrector on any burn toward a closest-approach
 *    altitude at a chosen body (mid-course corrections, next leg).
 *  - Flyby chain: plausibility check of a body sequence, flown by "Use this chain".
 *  - Correct course: the next correction, from what is known of the flight now (course-ui.ts).
 * Everything it changes in the plan is an ordinary node (editor.replacePlan);
 * every closest approach it reports is measured in the scoring replay.
 *
 * Each tab is a scrolling part (what to look at first, the rest below or
 * folded away) over a footer that always shows: the numbers chosen and the
 * button that puts them in the plan. The plan can change under an open
 * planner: results say when they are for an earlier version of it (Stale), and
 * the burn being refined is followed to its new place (nodes.ts followBurn).
 *
 * Keys: fields and the window's own buttons keep theirs; every other shortcut
 * acts on the map, as it does from a docked panel. Escape leaves a field
 * first, then closes the window.
 */
import type { ChunkPool } from './chunk-pool';
import { el, esc, fillBodySelect, formatMet } from './dom';
import { errorCount, planErrors } from './mission-layer';
import { addNode, addSeparation, followBurn, splitAcrossSeparation } from './nodes';
import type { FeatureWindow, Layout } from './layout';
import { stageRows } from './vehicle';
import { fmtTime, otherTime, parseTime, plannerDate, timeMode, onTimeMode, setTimeMode, nextTimeMode, TIME_MODE_LABEL, setTimeEpoch } from './timefmt';
import type { Editor } from './editor';
import { geocentricLatitudeDeg, launchSite, type MissionPlan } from './mission-layer';
import { launchOf, missionById, withLaunch, withLaunchRule } from './missions';
import { chainLegSteps, correctionTime, CORRECTION_GUESS_DV, declinationDeg, type ChainLegStep } from './chain-apply';
import type { ChainResult } from './planning-layer';
import { dvMagnitude, nodePrecision, nodesOf, removeNode } from './nodes';
import { BODIES, type Ephemeris } from './physics';
import { bodyRadius, convertText, distanceMode, fromCenter, fromSurface, onDistanceMode } from './units';
import { Canceled, PlannerClient } from './planner-client';
import { button, dateInput, field2, fold, foldNote, FlybyDistance, numIn, pane, PassSidePicker, Progress, Stale, type ChainSide } from './planner-widgets';
import { CoursePane } from './course-ui';
import { withAim, type Aim } from './aims';
import { argMin, cellAt, colorRange, contour, contourLevels, field, monthTicks, porkchopRequest, QUANTITIES, transferType, viridis, vInfVector, type Grid, type Quantity } from './porkchop-view';
import type { FromPlanner, StageReport } from './protocol';
import { bestEstimate } from './ahead';
import { planningLevels } from './tracking';
import { burnsIgnited, flightRecord, nowT, pastChange } from './flight';
import type { AppState, Store } from './store';
import { calendarToTdb, DAY, formatCalendar, tdbToCalendar } from './time';
import { earliestDeparture, missionDeadline, suggestDates, transferBodies } from './porkchop-dates';
import { ChainEditor } from './chain-editor';
import type { LegSpec } from './planning-layer';
import { defaultInclination, flownTolerance, launchOpportunities, PASS_SIDES, type LaunchOpportunity } from './transfer';
import type { FlybyTarget } from './protocol';

const DEG = 180 / Math.PI;
/** Planner dates stay absolute, with MET alongside (timefmt.ts plannerDate). */
const fmtDate = (t: number) => plannerDate(t);
type Range4 = [number, number, number, number];
/** Smallest zoom: ranges of this many days on both axes. */
const ZOOM_FLOOR_DAYS = 4;
const dayStr = (t: number) => {
  const c = tdbToCalendar(t);
  return `${c.year}-${String(c.month).padStart(2, '0')}-${String(c.day).padStart(2, '0')}`;
};
const parseDay = (s: string): number | null => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s.trim());
  return m ? calendarToTdb({ year: +m[1], month: +m[2], day: +m[3], hour: 0, minute: 0, second: 0 }) : null;
};

function stageTable(stages: StageReport[]): string {
  if (!stages.length) return '';
  return `<table class="pl-table"><tr><th>Stage</th><th>Result</th><th>B-plane miss</th><th>Time</th></tr>${stages
    .map((s) => `<tr><td>${esc(s.label)}</td><td>${s.converged ? 'converged' : '<b class="bad">not converged</b>'}</td><td>${Number.isFinite(s.miss) ? `${(s.miss / 1e3).toFixed(2)} km` : '—'}</td><td>${s.ms.toFixed(0)} ms</td></tr>`)
    .join('')}</table>`;
}

/** The outcome in a line or two; what bears it out is folded away, unless something is wrong. `ms`: the whole wait. */
function correctionSummary(r: Extract<FromPlanner, { type: 'correct' }>, body: string, want: number, applied: boolean, ms: number): string {
  const name = BODIES.find((b) => b.id === body)?.name ?? body;
  const more = (html: string) => `<details class="ui-fold"><summary>Details</summary>${html}${stageTable(r.stages)}<div class="hint">${(r.ms / 1000).toFixed(2)} s in the worker, ${(ms / 1000).toFixed(2)} s including ephemeris.${applied ? ' The pass is remembered: after the burn has fired, Correct course aims for it again.' : ''}</div></details>`;
  if (!r.ok) return `<div class="pl-fail">${esc(convertText(r.message, body))}</div>${more('')}`;
  const flown = asFlown(r.measured, r.onTarget, body, want);
  return (
    `<div class="pl-ok">Burn designed: the exact flight passes ${esc(name)} at ${r.predicted !== null ? `<b>${esc(fromSurface(r.predicted, body))}</b>` : '—'} (requested ${esc(fromSurface(want, body))}).${r.message.includes('not applied') ? ` ${esc(r.message)}` : ''}</div>` +
    (r.onTarget ? more(flown) : flown + more(''))
  );
}

/** The verdict on the flight as flown (with every burn's execution error), from the scoring replay. */
function asFlown(m: Extract<FromPlanner, { type: 'correct' }>['measured'], hit: boolean, body: string, want: number): string {
  const name = BODIES.find((b) => b.id === body)?.name ?? body;
  if (!m) return `<div class="pl-fail pl-flown" data-on-target="false">With the burns flown so far as they went and the rest as planned, the replay shows no approach to ${esc(name)}.</div>`;
  const where = `<b>${esc(fromSurface(m.altitude, body))}</b> at ${esc(fmtDate(m.t))}, ${(m.speed / 1e3).toFixed(2)} km/s${m.impact ? ' — enters the atmosphere or impacts' : ''}`;
  return hit
    ? `<div class="pl-ok pl-flown" data-on-target="true">With the burns flown so far as they went and the rest as planned: closest approach ${where}. On target (within ${(flownTolerance(want) / 1e3).toFixed(0)} km). Each burn's small random error comes when it fires; correct the miss after that. Replay outcome: ${esc(m.outcome)}.</div>`
    : `<div class="pl-fail pl-flown" data-on-target="false">With the burns flown so far as they went and the rest as planned, the closest approach is ${where}: not on target. Once the burns flown are well known, correct the course.</div>`;
}

// ---------------------------------------------------------------------------

class PorkchopChart {
  readonly root = el('div', { className: 'pl-chart' });
  private readonly canvas = el('canvas', { className: 'pl-canvas' });
  private grid: Grid | null = null;
  private q: Quantity = 'c3';
  private f: Float64Array | null = null;
  private range: [number, number] = [0, 1];
  private image: HTMLCanvasElement | null = null;
  probe: number | null = null;
  selected: number | null = null;
  private dpr = 1;
  private css = { w: 0, h: 0 };
  private readonly pad = { l: 76, r: 8, t: 6, b: 38 };

  /** Touch: one-finger drag draws a zoom box instead of reading values (the mouse always can: drag vs click). */
  boxMode = false;
  /** The box being drawn was given up (Escape), though the pointer is still down. */
  private dropped = false;
  /** Zoom box being drawn, CSS px relative to the canvas. */
  private box: { x0: number; y0: number; x1: number; y1: number } | null = null;
  /** The selected transfer's exact dates, kept across zoom levels. */
  selectedTimes: { dep: number; arr: number } | null = null;

  constructor(private readonly onProbe: () => void, private readonly onSelect: () => void, private readonly onZoom: (dep0: number, dep1: number, arr0: number, arr1: number) => void) {
    this.root.append(this.canvas);
    new ResizeObserver(() => this.draw()).observe(this.root);
    let down: { x: number; y: number; type: string; boxing: boolean } | null = null;
    const local = (e: PointerEvent) => {
      const r = this.canvas.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const cell = (e: PointerEvent): number | null => {
      const g = this.grid;
      if (!g) return null;
      const r = this.canvas.getBoundingClientRect();
      const w = r.width - this.pad.l - this.pad.r;
      const h = r.height - this.pad.t - this.pad.b;
      const c = cellAt(g, (e.clientX - r.left - this.pad.l) / w, 1 - (e.clientY - r.top - this.pad.t) / h);
      return c ? c.j * g.nDep + c.i : null;
    };
    this.canvas.addEventListener('pointerdown', (e) => {
      const p = local(e);
      this.dropped = false;
      down = { x: p.x, y: p.y, type: e.pointerType, boxing: false };
      this.canvas.setPointerCapture(e.pointerId);
      if (e.pointerType !== 'mouse' && this.boxMode) return;
      this.probe = cell(e);
      this.draw();
      this.onProbe();
    });
    this.canvas.addEventListener('pointermove', (e) => {
      const p = local(e);
      if (down) {
        // A drag beyond the threshold is a zoom box: always with a mouse or pen, on touch only in box mode.
        const canBox = down.type !== 'touch' || this.boxMode;
        if (canBox && !down.boxing && Math.hypot(p.x - down.x, p.y - down.y) > 6) down.boxing = true;
        if (down.boxing) {
          if (this.dropped) return;
          this.box = { x0: down.x, y0: down.y, x1: p.x, y1: p.y };
          this.draw();
          return;
        }
        if (canBox && down.type !== 'touch') return;
        if (this.boxMode) return;
      } else if (e.pointerType !== 'mouse') return;
      const k = cell(e);
      if (k === this.probe) return;
      this.probe = k;
      this.draw();
      this.onProbe();
    });
    this.canvas.addEventListener('pointerup', (e) => {
      const d = down;
      down = null;
      if (!d) return;
      if (d.boxing && !this.box) return;
      if (d.boxing && this.box) {
        const b = this.box;
        this.box = null;
        this.draw();
        if (Math.abs(b.x1 - b.x0) > 6 && Math.abs(b.y1 - b.y0) > 6) this.zoomBox(b);
        return;
      }
      if (this.boxMode && d.type === 'touch') return;
      const k = cell(e);
      if (k !== null && Number.isFinite(this.grid!.c3[k])) this.select(k);
    });
    this.canvas.addEventListener('pointercancel', () => {
      down = null;
      this.box = null;
      this.draw();
    });
    this.canvas.addEventListener('pointerleave', (e) => {
      if (e.pointerType === 'mouse' && !down) {
        this.probe = null;
        this.draw();
        this.onProbe();
      }
    });
  }

  /** Give up the zoom box being drawn, if there is one. */
  cancelBox(): boolean {
    if (!this.box) return false;
    this.box = null;
    this.dropped = true;
    this.draw();
    return true;
  }

  select(k: number): void {
    const g = this.grid!;
    this.selected = k;
    const i = k % g.nDep;
    this.selectedTimes = { dep: g.depTimes[i], arr: g.arrTimes[(k - i) / g.nDep] };
    this.draw();
    this.onSelect();
  }

  /** Plot geometry: time <-> CSS px (cell centers span the plot less half a cell each side). */
  private geom() {
    const g = this.grid!;
    const P = this.pad;
    const pw = this.css.w - P.l - P.r;
    const ph = this.css.h - P.t - P.b;
    const sx = pw / g.nDep;
    const sy = ph / g.nArr;
    const t0x = g.depTimes[0], t1x = g.depTimes[g.nDep - 1], t0y = g.arrTimes[0], t1y = g.arrTimes[g.nArr - 1];
    return {
      xOf: (t: number) => P.l + 0.5 * sx + ((t - t0x) / (t1x - t0x || 1)) * (pw - sx),
      yOf: (t: number) => P.t + ph - 0.5 * sy - ((t - t0y) / (t1y - t0y || 1)) * (ph - sy),
      tx: (x: number) => t0x + ((x - P.l - 0.5 * sx) / (pw - sx)) * (t1x - t0x),
      ty: (y: number) => t0y + ((P.t + ph - 0.5 * sy - y) / (ph - sy)) * (t1y - t0y),
      t0x, t1x, t0y, t1y,
    };
  }

  private zoomBox(b: { x0: number; y0: number; x1: number; y1: number }): void {
    if (!this.grid) return;
    const G = this.geom();
    const clampX = (t: number) => Math.max(G.t0x, Math.min(G.t1x, t));
    const clampY = (t: number) => Math.max(G.t0y, Math.min(G.t1y, t));
    const d0 = clampX(G.tx(Math.min(b.x0, b.x1))), d1 = clampX(G.tx(Math.max(b.x0, b.x1)));
    const a0 = clampY(G.ty(Math.max(b.y0, b.y1))), a1 = clampY(G.ty(Math.min(b.y0, b.y1)));
    this.onZoom(d0, d1, a0, a1);
  }

  /** After a recompute: mark the kept selection at the nearest cell, if it is in view. */
  restoreSelection(): void {
    const g = this.grid;
    const st = this.selectedTimes;
    this.selected = null;
    if (!g || !st) return;
    const G = this.geom();
    if (st.dep < G.t0x || st.dep > G.t1x || st.arr < G.t0y || st.arr > G.t1y) return;
    const near = (ts: Float64Array, t: number) => {
      let b = 0;
      for (let q = 1; q < ts.length; q++) if (Math.abs(ts[q] - t) < Math.abs(ts[b] - t)) b = q;
      return b;
    };
    this.selected = near(g.arrTimes, st.arr) * g.nDep + near(g.depTimes, st.dep);
    this.draw();
  }

  get data(): Grid | null {
    return this.grid;
  }

  set(g: Grid | null, q: Quantity): void {
    this.grid = g;
    this.q = q;
    this.selected = null;
    this.box = null;
    this.probe = null;
    this.prepare();
  }

  quantity(q: Quantity): void {
    this.q = q;
    this.prepare();
  }

  private prepare(): void {
    const g = this.grid;
    this.image = null;
    this.f = null;
    if (g) {
      this.f = field(g, this.q);
      this.range = colorRange(this.f);
      // Heatmap at grid resolution, scaled when drawn.
      const im = document.createElement('canvas');
      im.width = g.nDep;
      im.height = g.nArr;
      const ctx = im.getContext('2d')!;
      const data = ctx.createImageData(g.nDep, g.nArr);
      const [lo, hi] = this.range;
      for (let j = 0; j < g.nArr; j++) {
        for (let i = 0; i < g.nDep; i++) {
          const v = this.f[j * g.nDep + i];
          const o = 4 * ((g.nArr - 1 - j) * g.nDep + i);
          if (!Number.isFinite(v)) {
            data.data[o + 3] = 0;
            continue;
          }
          const [r, gg, b] = viridis((v - lo) / (hi - lo));
          data.data[o] = r;
          data.data[o + 1] = gg;
          data.data[o + 2] = b;
          data.data[o + 3] = v > hi ? 150 : 255;
        }
      }
      ctx.putImageData(data, 0, 0);
      this.image = im;
    }
    this.draw();
  }

  draw(): void {
    const rect = this.root.getBoundingClientRect();
    const w = Math.max(200, Math.floor(rect.width));
    const h = Math.max(200, Math.floor(rect.height));
    const dpr = window.devicePixelRatio || 1;
    if (w !== this.css.w || h !== this.css.h || dpr !== this.dpr) {
      this.css = { w, h };
      this.dpr = dpr;
      this.canvas.width = Math.round(w * dpr);
      this.canvas.height = Math.round(h * dpr);
      this.canvas.style.width = `${w}px`;
      this.canvas.style.height = `${h}px`;
    }
    const ctx = this.canvas.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const P = this.pad;
    const pw = w - P.l - P.r;
    const ph = h - P.t - P.b;
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    ctx.fillRect(P.l, P.t, pw, ph);
    const g = this.grid;
    ctx.font = '11px system-ui, sans-serif';
    if (!g || !this.image || !this.f) {
      ctx.fillStyle = '#a2a6ad';
      ctx.textAlign = 'center';
      ctx.fillText('Choose the bodies, then Compute.', P.l + pw / 2, P.t + ph / 2);
      ctx.textAlign = 'left';
      return;
    }
    ctx.imageSmoothingEnabled = false;
    // Cell centers map to [0, n-1]; extend half a cell each side.
    const sx = pw / g.nDep;
    const sy = ph / g.nArr;
    ctx.drawImage(this.image, P.l, P.t, pw, ph);
    const X = (ci: number) => P.l + (ci + 0.5) * sx;
    const Y = (cj: number) => P.t + ph - (cj + 0.5) * sy;
    // Contours of the plotted quantity. A label that would land on another is left out.
    const taken: { x: number; y: number }[] = [];
    const th = contour(g.theta, g.nDep, g.nArr, Math.PI);
    const mid = Math.floor(th.length / 8) * 4;
    // (Near the right edge the Type labels go left of the line's middle.)
    const tx = th.length ? Math.min(X(th[mid]) + 6, P.l + pw - 56) : 0;
    const ty = th.length ? Y(th[mid + 1]) : 0;
    if (th.length) for (const dy of [-10, 12]) taken.push({ x: tx + 10, y: ty + dy }, { x: tx + 34, y: ty + dy });
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(255,255,255,0.55)';
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    for (const lv of contourLevels(this.range[0], this.range[1], 7)) {
      const seg = contour(this.f, g.nDep, g.nArr, lv);
      ctx.beginPath();
      for (let s = 0; s < seg.length; s += 4) {
        ctx.moveTo(X(seg[s]), Y(seg[s + 1]));
        ctx.lineTo(X(seg[s + 2]), Y(seg[s + 3]));
      }
      ctx.stroke();
      if (seg.length >= 4) {
        const m = Math.floor(seg.length / 8) * 4;
        const x = X(seg[m]) + 2, y = Y(seg[m + 1]) - 2;
        if (taken.some((q) => Math.abs(q.x - x) < 24 && Math.abs(q.y - y) < 14)) continue;
        taken.push({ x, y });
        ctx.fillText(String(lv), x, y);
      }
    }
    // Type I / II boundary (transfer angle 180 deg): dashed, labeled on both sides.
    ctx.save();
    ctx.setLineDash([6, 4]);
    ctx.strokeStyle = '#ff8a3d';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (let s = 0; s < th.length; s += 4) {
      ctx.moveTo(X(th[s]), Y(th[s + 1]));
      ctx.lineTo(X(th[s + 2]), Y(th[s + 3]));
    }
    ctx.stroke();
    ctx.restore();
    if (th.length) {
      ctx.fillStyle = '#ff8a3d';
      ctx.font = '600 12px system-ui, sans-serif';
      ctx.strokeStyle = 'rgba(0,0,0,0.75)';
      ctx.lineWidth = 3;
      ctx.lineJoin = 'round';
      ctx.strokeText('Type II ↑', tx, ty - 6);
      ctx.strokeText('Type I ↓', tx, ty + 16);
      ctx.fillText('Type II ↑', tx, ty - 6);
      ctx.fillText('Type I ↓', tx, ty + 16);
    }
    // Axes with real dates.
    ctx.font = '11px system-ui, sans-serif';
    ctx.fillStyle = '#c3ccd8';
    ctx.strokeStyle = 'rgba(255,255,255,0.25)';
    const t0x = g.depTimes[0];
    const t1x = g.depTimes[g.nDep - 1];
    const t0y = g.arrTimes[0];
    const t1y = g.arrTimes[g.nArr - 1];
    const xOf = (t: number) => P.l + 0.5 * sx + ((t - t0x) / (t1x - t0x || 1)) * (pw - sx);
    const yOf = (t: number) => P.t + ph - 0.5 * sy - ((t - t0y) / (t1y - t0y || 1)) * (ph - sy);
    ctx.textAlign = 'center';
    for (const tk of monthTicks(t0x, t1x)) {
      const x = xOf(tk.t);
      ctx.beginPath();
      ctx.moveTo(x, P.t + ph);
      ctx.lineTo(x, P.t + ph + 5);
      ctx.stroke();
      ctx.fillText(tk.label, x, P.t + ph + 17);
    }
    ctx.fillText('Departure date', P.l + pw / 2, h - 5);
    ctx.textAlign = 'right';
    for (const tk of monthTicks(t0y, t1y)) {
      const y = yOf(tk.t);
      ctx.beginPath();
      ctx.moveTo(P.l - 5, y);
      ctx.lineTo(P.l, y);
      ctx.stroke();
      ctx.fillText(tk.label, P.l - 7, y + 4);
    }
    ctx.save();
    ctx.translate(12, P.t + ph / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center';
    ctx.fillText('Arrival date', 0, 0);
    ctx.restore();
    ctx.textAlign = 'left';
    // Probe and selection.
    const mark = (k: number, color: string, r: number) => {
      const i = k % g.nDep;
      const j = (k - i) / g.nDep;
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(X(i), Y(j), r, 0, 2 * Math.PI);
      ctx.stroke();
    };
    if (this.probe !== null) mark(this.probe, 'rgba(255,255,255,0.9)', 6);
    if (this.selected !== null) {
      mark(this.selected, '#000', 9);
      mark(this.selected, '#7dffb0', 8);
    }
    if (this.box) {
      const b = this.box;
      ctx.save();
      ctx.fillStyle = 'rgba(125,255,176,0.12)';
      ctx.strokeStyle = '#7dffb0';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([5, 3]);
      ctx.fillRect(Math.min(b.x0, b.x1), Math.min(b.y0, b.y1), Math.abs(b.x1 - b.x0), Math.abs(b.y1 - b.y0));
      ctx.strokeRect(Math.min(b.x0, b.x1), Math.min(b.y0, b.y1), Math.abs(b.x1 - b.x0), Math.abs(b.y1 - b.y0));
      ctx.restore();
    }
  }
}

// ---------------------------------------------------------------------------

export class PlannerWindow {
  private readonly win: FeatureWindow;
  private shown = 'transfer';
  private readonly client: PlannerClient;
  private readonly tabs = new Map<string, { btn: HTMLButtonElement; pane: HTMLElement }>();
  private readonly progress: Progress;
  // Transfer tab.
  private readonly depSel = el('select', { className: 'ui-input', title: 'Departure body' });
  private readonly arrSel = el('select', { className: 'ui-input', title: 'Arrival body' });
  // Filled from the mission when the planner opens (suggestDates).
  private readonly depFrom = dateInput('Earliest departure', '2026-09-01');
  private readonly depTo = dateInput('Latest departure', '2026-12-31');
  private readonly arrFrom = dateInput('Earliest arrival', '2027-06-01');
  private readonly arrTo = dateInput('Latest arrival', '2027-11-01');
  private readonly qSel = el('select', { className: 'ui-input', title: 'Quantity shown' });
  private readonly chart: PorkchopChart;
  /** The values under the pointer: one line under the chart. */
  private readonly probe = el('div', { className: 'pl-probe' });
  private readonly readout = el('div', { className: 'pl-readout' });
  private readonly status = el('div', { className: 'pl-status' });
  private readonly insertBtn = button('Insert departure burn', () => void this.insertDeparture(), 'primary');
  /** What inserting does to the launch, or why it cannot. */
  private readonly launchNote = el('div', { className: 'hint pl-launchnote' });
  private readonly launchFold = fold('Launch');
  private readonly datesFold = fold('Dates');
  private readonly refineBox = el('div', { className: 'pl-refine' });
  private readonly incIn = numIn('Parking orbit inclination, deg', '', '0.1');
  private readonly opsBox = el('div', { className: 'pl-ops' });
  private readonly altIn = new FlybyDistance('500', () => this.departure?.body ?? this.arrSel.value);
  private readonly side = new PassSidePicker();
  private readonly result = el('div', { className: 'pl-result' });
  private readonly stale = new Stale(this.result);
  private chosenOp: LaunchOpportunity | null = null;
  /** Zoom history: ranges shown before the current one ([0] is the computed original). */
  private zoomStack: Range4[] = [];
  private current: Range4 | null = null;
  private readonly computeBtn = button('Compute', () => void this.compute(), 'primary');
  private readonly minBtn = button('Select minimum', () => this.pickMin());
  private readonly refineBtn = button('Refine', () => void this.refine(), 'primary');
  private readonly zoomBoxBtn = button('Zoom box', () => this.toggleBox(), 'pl-zoombox');
  private readonly zoomOutBtn = button('Zoom out', () => void this.zoomOut());
  private readonly zoomResetBtn = button('Reset zoom', () => void this.zoomReset());
  private readonly zoomNote = el('div', { className: 'hint pl-zoomnote', role: 'status' });
  private departure: { index: number; tArr: number; body: string } | null = null;
  /** Mission, liftoff and start the transfer dates were last suggested for (re-suggested on open when it changes). */
  private suggestedFor = '';
  // Target tab.
  private readonly tBurn = el('select', { className: 'ui-input', title: 'Burn to correct' });
  private readonly tBody = el('select', { className: 'ui-input', title: 'Flyby body' });
  private readonly tAlt = new FlybyDistance('300', () => this.tBody.value);
  private readonly tSide = new PassSidePicker();
  private readonly targetBtn = button('Target this flyby', () => void this.correct(Number(this.tBurn.value), this.tBody.value, this.tAlt.metersAlt(), this.tSide.theta(), null, this.tStale), 'primary');
  private readonly tResult = el('div', { className: 'pl-result' });
  private readonly tStale = new Stale(this.tResult);
  // Chain tab.
  private readonly chainUi: ChainEditor;
  // Correct course tab.
  readonly course: CoursePane;

  constructor(private readonly store: Store<AppState>, private readonly editor: Editor, eph: Ephemeris, private readonly pool: ChunkPool, layout: Layout, /** Have the map show a burn just put in the plan. */ readonly showBurn: (i: number) => void) {
    this.client = new PlannerClient(eph, pool, (plan) => planningLevels(plan, bestEstimate(store.get())));
    this.chainUi = new ChainEditor(this, eph);
    this.course = new CoursePane(store, editor, {
      run: (job, ta, tb) => this.job(() => this.client.run(job, ta, tb, this.onProgress)),
      within: (p) => this.withinMission(p),
      refusal: (p) => this.refusal(p),
      showBurn: (i) => this.showBurn(i),
      close: () => this.close(),
    });
    this.progress = new Progress(() => this.client.cancel());
    this.chart = new PorkchopChart(() => this.showReadout(), () => this.selectCell(), (a, b, c, d) => void this.zoomTo(a, b, c, d));
    fillBodySelect(this.depSel, (i) => BODIES[i].id);
    fillBodySelect(this.arrSel, (i) => BODIES[i].id);
    fillBodySelect(this.tBody, (i) => BODIES[i].id);
    this.depSel.value = 'earth';
    this.arrSel.value = 'mars';
    this.tBody.value = 'moon';
    for (const q of QUANTITIES) this.qSel.append(el('option', { value: q.id, textContent: `${q.label} (${q.unit})` }));
    this.qSel.onchange = () => this.chart.quantity(this.qSel.value as Quantity);
    // Other bodies, other timescales: new dates for the pair.
    for (const sel of [this.depSel, this.arrSel]) sel.addEventListener('change', () => { this.resetChart(); this.suggestDates(false); });

    const tabs = el('div', { className: 'pl-tabs', role: 'tablist' });
    const body = el('div', { className: 'pl-body' });
    const root = el('div', { className: 'pl-root' }, tabs, this.progress.root, body);
    const addTab = (id: string, label: string, pane: HTMLElement) => {
      const btn = el('button', { className: 'pl-tab', type: 'button', textContent: label });
      btn.onclick = () => this.tab(id);
      btn.setAttribute('role', 'tab');
      tabs.append(btn);
      pane.classList.add('pl-pane');
      body.append(pane);
      this.tabs.set(id, { btn, pane });
    };
    addTab('transfer', 'Transfer', this.transferPane());
    addTab('target', 'Target flyby', this.targetPane());
    addTab('chain', 'Flyby chain', this.chainPane());
    addTab('course', 'Correct course', this.course.root);
    // A button pressed with the mouse gives the focus back to the window, so Space still means play; one reached with
    // the keyboard keeps its own Space and Enter.
    root.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest('button, summary');
      if (e.detail > 0 && b && !b.matches('.pl-grip') && b.contains(document.activeElement)) this.win.root.focus({ preventScroll: true });
    });
    root.addEventListener('keydown', (e) => {
      if ((e.key === ' ' || e.key === 'Enter') && (e.target as HTMLElement).closest('button, summary')) e.stopPropagation();
    });
    this.win = layout.addWindow('planner', 'Planner', root, {
      size: { w: 460, h: 740 },
      min: { w: 340, h: 300 },
      escape: (e) => this.escape(e),
      closed: () => this.chainUi.hide(),
    });
    this.win.root.classList.add('planner');
    store.subscribe((s, p) => this.changed(s, p));
    this.computeBtn.ariaLabel = 'Compute porkchop';
    this.zoomBoxBtn.setAttribute('aria-pressed', 'false');
    this.syncZoomUi();
    this.showReadout();
    this.syncUse();
    this.refreshTarget();
    this.tab('transfer');
  }

  /** The planner worker's Rust core counts (PlannerClient.core). */
  get coreStats(): PlannerClient['core'] {
    return this.client.core;
  }

  get isOpen(): boolean {
    return this.win.isOpen;
  }

  /** Tests only (window.sendit.setExact): plan with flights without burn execution errors. */
  setExact(on: boolean): void {
    this.client.setExact(on);
  }

  open(tab = 'transfer', node: number | null = null): void {
    const was = this.isOpen;
    this.win.open();
    this.refreshTarget();
    if (this.datesKey() !== this.suggestedFor) this.suggestDates(true);
    if (!was) this.proposeLaunch(); // (Asked for again while open, e.g. on another tab: the launch chosen stays.)
    if (node !== null) this.tBurn.value = String(node);
    if (tab === 'course') this.course.reset(node);
    this.tab(tab);
    this.chart.draw();
  }

  /** Where the window is on screen, while open. */
  rect(): DOMRect | null {
    return this.isOpen ? this.win.root.getBoundingClientRect() : null;
  }

  close(): void {
    this.win.close();
  }

  /** What the suggested dates depend on. */
  private datesKey(): string {
    const { missionId, plan } = this.store.get();
    return `${missionId}|${plan.epoch}|${plan.start.kind === 'state' ? plan.start.center : 'launch'}`;
  }

  /** Escape in the window: a zoom box being drawn is given up, a text field is left, else the window closes. */
  private escape(e: KeyboardEvent): void {
    e.stopPropagation(); // not also the map's Escape (clear the selection)
    if (this.chart.cancelBox()) return;
    if ((e.target as HTMLElement).matches('input:not([type="range"], [type="checkbox"])')) this.win.root.focus({ preventScroll: true });
    else this.close();
  }

  /** The plan or the clock changed: keep what is shown true, whoever changed it. */
  private changed(s: AppState, p: AppState): void {
    if (s.missionId !== p.missionId) {
      this.resetChart();
      this.tStale.clear();
      if (this.isOpen) this.suggestDates(true);
    } else if (s.plan !== p.plan) {
      const at = this.departure && followBurn(p.plan.burns, s.plan.burns, this.departure.index);
      if (this.departure) this.departure = at === null ? null : { ...this.departure, index: at };
      const burn = this.tBurn.value === '' ? null : followBurn(p.plan.burns, s.plan.burns, Number(this.tBurn.value));
      this.stale.check(s.plan);
      this.tStale.check(s.plan);
      this.chainUi.planChanged(s.plan);
      if (this.isOpen) {
        this.refreshTarget(burn);
        this.syncUse();
      }
    }
    this.course.changed(s, p, this.isOpen && this.shown === 'course');
    if (!this.isOpen) return;
    // The launch proposed follows the site, and whether the flight has begun. (Its own liftoff time does not matter.)
    const site = (x: AppState) => `${x.missionId}|${launchOf(x.plan)?.site ?? x.plan.start.kind}|${x.now !== null}`;
    if (site(s) !== site(p)) this.proposeLaunch();
  }

  private tab(id: string): void {
    this.shown = id;
    for (const [k, t] of this.tabs) {
      t.pane.style.display = k === id ? '' : 'none';
      t.btn.setAttribute('aria-selected', String(k === id));
    }
    if (id === 'transfer') this.chart.draw();
    if (id === 'course') this.course.show();
    if (id === 'chain' && this.isOpen) this.chainUi.show();
    else this.chainUi.hide();
  }

  private async job<T>(f: () => Promise<T>): Promise<T | null> {
    try {
      return await f();
    } catch (e) {
      if (e instanceof Canceled) {
        this.status.textContent = 'Canceled.';
        return null;
      }
      throw e;
    } finally {
      this.progress.hide();
    }
  }

  private onProgress = (label: string, done: number, total: number) => this.progress.show(label, done, total);

  // -- Transfer -------------------------------------------------------------

  private transferPane(): HTMLElement {
    const main = el('div', { className: 'pl-main' },
      el('div', { className: 'pl-route' },
        el('label', {}, el('span', { textContent: 'From' }), this.depSel),
        el('label', {}, el('span', { textContent: 'to' }), this.arrSel),
        this.computeBtn),
      this.chart.root,
      this.probe,
      el('div', { className: 'pl-row pl-zoom' }, this.qSel, this.minBtn, this.zoomBoxBtn, this.zoomOutBtn, this.zoomResetBtn),
      this.status, this.zoomNote);
    this.datesFold.append(
      el('div', { className: 'pl-pair' }, field2('Depart from', this.depFrom), field2('to', this.depTo)),
      el('div', { className: 'pl-pair' }, field2('Arrive from', this.arrFrom), field2('to', this.arrTo)),
      el('div', { className: 'pl-row' }, button('Suggest dates', () => this.suggestDates(true))));
    for (const i of [this.depFrom, this.depTo, this.arrFrom, this.arrTo]) i.addEventListener('change', () => this.syncDates());
    this.launchFold.append(field2('Parking inclination, deg', this.incIn), this.opsBox);
    this.incIn.addEventListener('change', () => this.proposeLaunch());
    const legend = fold('Reading the plot', el('div', { className: 'hint' }, 'Each point is a transfer: leave on the date across, arrive on the date up. Dark is low (better); white lines join equal values of the quantity shown; faded cells are above the color range. The orange dashed line is a 180° transfer: Type I below it, Type II above. Point to read values, click to choose a transfer, drag a box to zoom in: each zoom computes the new dates again.'));
    this.refineBox.append(
      this.altIn.root, field2('Pass', this.side.select), this.side.angleField, this.refineBtn);
    return pane('pl-transfer', [main, el('div', { className: 'pl-side' }, this.datesFold, this.launchFold, legend)],
      [el('div', { className: 'pl-use' }, this.readout, this.launchNote, this.insertBtn, this.refineBox, this.result)]);
  }

  /** Other bodies or another mission: the chart, and what was chosen on it, no longer apply. */
  private resetChart(): void {
    this.zoomStack = [];
    this.current = null;
    this.departure = null;
    this.chart.selectedTimes = null;
    this.chart.set(null, this.qSel.value as Quantity);
    this.stale.clear();
    this.syncZoomUi();
    this.showReadout();
    this.syncUse();
  }

  /** The footer's buttons follow the selection and what of it is in the plan. */
  private syncUse(): void {
    const sel = this.chart.selected !== null;
    const inPlan = this.departure !== null;
    this.minBtn.disabled = !this.chart.data;
    this.launchFold.hidden = !sel;
    this.launchNote.hidden = !sel || inPlan;
    this.insertBtn.hidden = inPlan;
    this.insertBtn.disabled = !sel || this.launchNote.classList.contains('pl-fail');
    this.refineBox.hidden = !inPlan;
  }

  /** The dates in one line, for when they are folded away. */
  private syncDates(): void {
    const M = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const my = (v: string) => (v ? `${M[Number(v.slice(5, 7)) - 1]} ${v.slice(0, 4)}` : '?');
    const range = (a: string, b: string) => (my(a) === my(b) ? my(a) : `${my(a)} – ${my(b)}`);
    foldNote(this.datesFold, `${range(this.depFrom.value, this.depTo.value)}, arrive ${range(this.arrFrom.value, this.arrTo.value)}`);
  }

  private toggleBox(): void {
    this.chart.boxMode = !this.chart.boxMode;
    this.zoomBoxBtn.setAttribute('aria-pressed', String(this.chart.boxMode));
  }

  private syncZoomUi(note = ''): void {
    this.zoomOutBtn.hidden = this.zoomResetBtn.hidden = this.zoomStack.length === 0;
    this.zoomNote.textContent = note;
  }

  private setInputs(r: Range4): void {
    this.depFrom.value = dayStr(r[0]);
    this.depTo.value = dayStr(r[1]);
    this.arrFrom.value = dayStr(r[2]);
    this.arrTo.value = dayStr(r[3]);
    this.syncDates();
  }

  /**
   * Fill the date ranges from the mission profile and the current time
   * (porkchop-dates.ts): departures from liftoff, or from the view time when
   * that is on a later date and still inside the mission, around the next window, with
   * arrivals by the mission's time limit. `fromMission` also sets the bodies.
   */
  private suggestDates(fromMission: boolean): void {
    const s = this.store.get();
    this.suggestedFor = this.datesKey();
    const def = missionById(s.missionId)?.def ?? null;
    if (fromMission) {
      const tb = transferBodies(BODIES, def, s.plan);
      if (tb.departure) this.depSel.value = tb.departure;
      if (tb.arrival) this.arrSel.value = tb.arrival;
    }
    const deadline = missionDeadline(def, s.plan.epoch);
    const { t: earliest, fromView: fromNow } = earliestDeparture(s.plan.epoch, Math.max(s.t, nowT(s)), deadline);
    const sug = suggestDates(BODIES, this.depSel.value, this.arrSel.value, earliest, deadline);
    if (!sug) {
      this.status.textContent = 'No suggested dates: the porkchop is Sun-centered, so choose two different planets (or their moons).';
      return;
    }
    const [a, b, c, d] = sug.range;
    const end = (t: number) => dayStr(t + DAY - 1);
    this.depFrom.value = dayStr(a);
    this.depTo.value = end(b);
    this.arrFrom.value = dayStr(c);
    this.arrTo.value = end(d);
    this.syncDates();
    const name = (id: string) => BODIES.find((x) => x.id === id)?.name ?? id;
    const from = fromNow ? 'the current time' : 'liftoff';
    this.status.textContent = sug.window !== null
      ? `Dates suggested from ${from}${Number.isFinite(deadline) ? ' and the mission time limit' : ''}: the best ${name(this.depSel.value)} → ${name(this.arrSel.value)} window departs around ${dayStr(sug.window)} (about ${Math.round(sug.tof / DAY)} d flight, two-body estimate). Compute to see it.`
      : `No ${name(this.depSel.value)} → ${name(this.arrSel.value)} transfer arrives within the mission time limit; dates start at ${from}.`;
  }

  /** Zoom to a box: whole days (the date inputs show days and stay in sync), never below the floor. */
  private async zoomTo(d0: number, d1: number, a0: number, a1: number): Promise<void> {
    if (!this.current) return;
    const lo = (t: number) => parseDay(dayStr(t))!;
    let r: Range4 = [lo(d0), lo(d1) + DAY, lo(a0), lo(a1) + DAY];
    const span = (x: number, y: number) => (y - x) / DAY;
    if (span(this.current[0], this.current[1]) <= ZOOM_FLOOR_DAYS && span(this.current[2], this.current[3]) <= ZOOM_FLOOR_DAYS) {
      this.syncZoomUi(`Zoom limit reached: ${ZOOM_FLOOR_DAYS}-day ranges (cells about ${((ZOOM_FLOOR_DAYS * 24 * 60) / 159).toFixed(0)} minutes apart; the dates are whole days).`);
      return;
    }
    const widen = (x: number, y: number): [number, number] => {
      const s = span(x, y);
      if (s >= ZOOM_FLOOR_DAYS) return [x, y];
      const pad = Math.ceil((ZOOM_FLOOR_DAYS - s) / 2) * DAY;
      return [x - pad, y + pad];
    };
    r = [...widen(r[0], r[1]), ...widen(r[2], r[3])] as Range4;
    this.zoomStack.push(this.current);
    await this.compute(r);
  }

  private async zoomOut(): Promise<void> {
    const r = this.zoomStack.pop();
    if (r) await this.compute(r);
  }

  private async zoomReset(): Promise<void> {
    const r = this.zoomStack[0];
    this.zoomStack = [];
    if (r) await this.compute(r);
  }

  /** Compute the porkchop over the inputs' dates (a new chart), or over `zoom` (a zoom step, keeping the selection). */
  private async compute(zoom?: Range4): Promise<void> {
    if (zoom) this.setInputs(zoom);
    const a = parseDay(this.depFrom.value), b = parseDay(this.depTo.value), c = parseDay(this.arrFrom.value), d = parseDay(this.arrTo.value);
    if (a === null || b === null || c === null || d === null || !(b > a) || !(d > c)) {
      this.status.textContent = 'Give both date ranges, each ending after it starts.';
      return;
    }
    if (this.depSel.value === this.arrSel.value) {
      this.status.textContent = 'Choose two different bodies.';
      return;
    }
    if (!zoom) {
      this.zoomStack = [];
      this.chart.selectedTimes = null;
    }
    const dep = this.depSel.value, arr = this.arrSel.value;
    const t0 = performance.now();
    this.status.textContent = 'Computing…';
    // The client pins ephemeris coverage for [a, d] and waits for it without blocking the page.
    const r = await this.job(() => this.client.run({ type: 'porkchop', req: porkchopRequest(dep, arr, a, b, c, d, 160, 160) }, a, d, this.onProgress));
    if (!r || this.depSel.value !== dep || this.arrSel.value !== arr) return;
    const g: Grid = r.grid;
    this.current = [a, b, c, d];
    this.chart.set(g, this.qSel.value as Quantity);
    this.chart.restoreSelection();
    if (!zoom || this.chart.selected === null) this.departure = null;
    if (!zoom) this.stale.clear();
    const k = argMin(g.c3);
    const cellH = ((b - a) / (g.nDep - 1) / 3600);
    this.status.textContent = `${g.nDep} × ${g.nArr} transfers in ${r.ms.toFixed(0)} ms (${(performance.now() - t0).toFixed(0)} ms including ephemeris).` + (k >= 0 ? ` Minimum C3 ${(g.c3[k] / 1e6).toFixed(2)} km²/s², departing ${dayStr(g.depTimes[k % g.nDep])}.` : ' No solutions.') + (zoom ? ` Cells ${cellH < 24 ? `${cellH.toFixed(1)} h` : `${(cellH / 24).toFixed(2)} d`} apart.` : '');
    this.syncZoomUi();
    this.showReadout();
    this.syncUse();
  }

  private pickMin(): void {
    const g = this.chart.data;
    if (!g) return;
    const k = argMin(g[this.qSel.value as Quantity]);
    if (k < 0) return;
    this.chart.select(k);
  }

  private showReadout(): void {
    const g = this.chart.data;
    const cell = (k: number) => {
      const i = k % g!.nDep;
      const dep = g!.depTimes[i], arr = g!.arrTimes[(k - i) / g!.nDep];
      return { dates: `${dayStr(dep)} → ${dayStr(arr)}`, flight: `${((arr - dep) / DAY).toFixed(0)} d`, ok: Number.isFinite(g!.c3[k]) };
    };
    const p = this.chart.probe;
    if (g && p !== null) {
      const c = cell(p);
      this.probe.textContent = c.ok ? `${c.dates}, ${c.flight}: C3 ${(g.c3[p] / 1e6).toFixed(1)} km²/s², Δv ${(g.dvTotal[p] / 1e3).toFixed(2)} km/s` : `${c.dates}: no transfer`;
    } else this.probe.textContent = g ? 'Click to choose a transfer, drag a box to zoom in.' : '';
    const k = this.chart.selected;
    if (!g || k === null) {
      this.readout.innerHTML = '<div class="hint">No transfer chosen yet.</div>';
      return;
    }
    const c = cell(k);
    const stat = (name: string, v: string, unit: string, tip = '') => `<div class="pl-stat"${tip ? ` title="${tip}"` : ''}><span>${name}</span><b>${v}</b> <small>${unit}</small></div>`;
    this.readout.innerHTML =
      `<div class="pl-chosen"><span class="sr-only">Selected transfer </span><b>${c.dates}</b> <span>${c.flight}, Type ${transferType(g.theta[k])}</span></div><div class="pl-stats">` +
      stat('C3', (g.c3[k] / 1e6).toFixed(2), 'km²/s²', 'Departure energy') +
      stat('Total Δv', (g.dvTotal[k] / 1e3).toFixed(2), 'km/s', 'From a parking orbit at 200 km altitude') +
      stat('Arrival v∞', (g.vInfArr[k] / 1e3).toFixed(2), 'km/s') +
      stat('DLA / RLA', `${(g.dla[k] * DEG).toFixed(1)} / ${(g.rla[k] * DEG).toFixed(1)}`, '°', 'Declination and right ascension of the departure asymptote') + '</div>';
  }

  private selectCell(): void {
    this.showReadout();
    const g = this.chart.data;
    const k = this.chart.selected;
    if (!g || k === null) return;
    this.departure = null;
    this.stale.clear();
    const plan = this.store.get().plan;
    const l = launchOf(plan);
    if (l) {
      const lat = geocentricLatitudeDeg(launchSite(l.site));
      this.incIn.value = defaultInclination(lat, g.dla[k] * DEG).toFixed(1);
    }
    this.proposeLaunch();
  }

  private selection(): { tDep: number; tArr: number; vInf: [number, number, number]; dep: string; arr: string } | null {
    const g = this.chart.data;
    const k = this.chart.selected;
    if (!g || k === null) return null;
    const i = k % g.nDep;
    return { tDep: g.depTimes[i], tArr: g.arrTimes[(k - i) / g.nDep], vInf: vInfVector(g, k), dep: this.depSel.value, arr: this.arrSel.value };
  }

  /** Launch timing and azimuth into a plane containing the departure asymptote, with the alternatives. */
  private proposeLaunch(): void {
    this.opsBox.replaceChildren();
    this.chosenOp = null;
    const sel = this.selection();
    if (sel) this.launchChoices(sel);
    this.syncUse();
  }

  private launchChoices(sel: { tDep: number; vInf: [number, number, number]; dep: string }): void {
    const s = this.store.get();
    const l = launchOf(s.plan);
    /** `note`: what goes with the insert button; `why`: the longer story, folded away. */
    const say = (note: string, why: string, bad = false) => {
      this.launchNote.textContent = note;
      this.launchNote.className = bad ? 'pl-fail pl-launchnote' : 'hint pl-launchnote';
      foldNote(this.launchFold, bad ? 'none fits' : this.chosenOp ? fmtDate(this.chosenOp.t) : 'stays as it is');
      if (why) this.opsBox.append(el('div', { className: 'hint', textContent: why }));
    };
    this.incIn.parentElement!.style.display = l ? '' : 'none';
    if (!l) return say(`The burn goes on the plan's orbit near ${fmtDate(sel.tDep)}.`, `The plan starts from a free orbit at ${fmtDate(s.plan.epoch)}. For a parking orbit that contains the departure asymptote, switch the start to a launch.`);
    if (s.now !== null) return say('The burn goes on the current orbit.', 'The flight has begun, so its launch cannot change.');
    if (sel.dep !== 'earth') return say('The burn goes on the plan\'s current orbit.', 'Launches are from Earth, and this transfer departs elsewhere.');
    const inc = Number(this.incIn.value);
    const ops = launchOpportunities(l.site, sel.vInf, sel.tDep, inc, sel.tDep - 2 * DAY, sel.tDep + DAY);
    if (ops.length === 0) {
      this.launchFold.open = true;
      return say(`No launch from ${launchSite(l.site).name} reaches a ${inc.toFixed(1)}° plane containing this asymptote (declination ${(this.chart.data!.dla[this.chart.selected!] * DEG).toFixed(1)}°). Raise the inclination.`, '', true);
    }
    const inTime = (o: LaunchOpportunity) => o.t < sel.tDep - 3 * 3600;
    this.chosenOp = ops.filter((o) => o.allowed && inTime(o)).at(-1) ?? null;
    const note = () => {
      if (this.chosenOp) say(`Moves liftoff to ${fmtDate(this.chosenOp.t)}.`, '');
      else say('No launch fits before this departure: choose one under Launch.', '', true);
    };
    const list = el('div', { className: 'pl-oplist', role: 'radiogroup', ariaLabel: 'Launch opportunities' });
    for (const o of ops) {
      const chosen = o === this.chosenOp;
      const b = el('button', {
        type: 'button',
        className: `pl-op${chosen ? ' chosen' : ''}${o.allowed ? '' : ' blocked'}`,
        disabled: !o.allowed,
        innerHTML: `<b>${esc(fmtDate(o.t))}</b> <span>azimuth ${o.azimuthDeg.toFixed(2)}°</span> <span>${o.allowed ? (inTime(o) ? `${((sel.tDep - o.t) / 3600).toFixed(1)} h before departure` : 'too late for this departure') : 'outside the range-safety corridor'}</span>`,
      });
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', String(chosen));
      b.onclick = () => {
        this.chosenOp = o;
        for (const x of list.children) {
          x.classList.toggle('chosen', x === b);
          x.setAttribute('aria-checked', String(x === b));
        }
        note();
        this.syncUse();
      };
      list.append(b);
    }
    this.opsBox.append(el('div', { className: 'hint', textContent: `Liftoffs from ${launchSite(l.site).name} into a ${inc.toFixed(1)}° parking orbit whose plane contains the departure asymptote (two planes, each crossed once a day). Proposed: the last allowed one before departure.` }), list);
    note();
  }

  private async insertDeparture(): Promise<void> {
    const sel = this.selection();
    if (!sel) return;
    const l = launchOf(this.store.get().plan);
    if (l && sel.dep === 'earth' && this.store.get().now === null) {
      if (!this.chosenOp) {
        this.stale.show('<div class="pl-fail">Choose a launch opportunity first.</div>');
        return;
      }
      this.editor.setLaunch({ ...l, time: this.chosenOp.t, azimuthDeg: this.chosenOp.azimuthDeg });
    }
    const plan = this.store.get().plan;
    const r = await this.job(() => this.client.run({ type: 'departure', plan, departure: sel.dep, vInf: sel.vInf, tDep: sel.tDep, tArr: sel.tArr }, plan.epoch, sel.tArr + 30 * DAY, this.onProgress)).catch((e: Error) => {
      this.result.innerHTML = `<div class="pl-fail">${esc(e.message)}</div>`;
      return null;
    });
    if (!r) return;
    // (The map is live while this runs.)
    if (this.store.get().plan !== plan) return this.stale.show('<div class="pl-fail">Not inserted: the plan changed while the burn was being worked out. Insert it again.</div>');
    const planned = this.withinMission(r.plan);
    const refused = this.refusal(planned);
    if (refused) {
      this.result.innerHTML = `<div class="pl-fail">The departure burn was not inserted: the plan would not be valid (${esc(refused)}).</div>`;
      return;
    }
    this.editor.replacePlan(planned, r.index);
    this.departure = { index: r.index, tArr: sel.tArr, body: sel.arr };
    this.suggestedFor = this.datesKey(); // moving the liftoff is this transfer's own doing: keep its dates
    this.syncUse();
    this.showBurn(r.index);
    this.result.innerHTML = `<div class="pl-ok">Inserted burn #${r.index + 1}: ${r.dv.toFixed(0)} m/s at ${esc(fmtDate(r.tImpulse))}${l ? `, after liftoff ${esc(fmtDate(this.store.get().plan.epoch))}` : ''}. Flown as it is, it misses by millions of km: Refine aims it.</div>` + (r.warning ? `<div class="pl-fail">${esc(r.warning)}</div>` : '');
    if (r.split) this.offerSplit(this.stale, this.withinMission(r.split.plan), () => { this.departure = { index: r.split!.first, tArr: sel.tArr, body: sel.arr }; this.syncUse(); });
    this.stale.of(this.store.get().plan);
  }

  /** The first validation problem of a plan (plan layer, with the ascent's staging), or null. */
  private refusal(plan: MissionPlan): string | null {
    const e = planErrors(plan);
    if (errorCount(e) === 0) return pastChange(this.store.get(), { ...plan, now: this.store.get().plan.now });
    return [...e.plan, ...[...e.burns.values()].flat(), ...[...e.separations.values()].flat()][0] ?? 'invalid plan';
  }

  /** "Split across a separation": a button that applies the split plan (validated first). */
  private offerSplit(stale: Stale, plan: MissionPlan, after: () => void): void {
    const out = stale.out;
    const from = this.store.get().plan;
    const why = this.refusal(plan);
    if (why) {
      out.append(el('div', { className: 'pl-fail', textContent: `A split across a separation would not be valid either (${why}).` }));
      return;
    }
    const b = button('✂ Split across a separation (the next stage finishes)', () => {
      if (this.store.get().plan !== from) {
        out.append(el('div', { className: 'pl-fail', textContent: 'Not split: the plan has changed since.' }));
        return;
      }
      this.editor.replacePlan(plan, null);
      after();
      stale.of(this.store.get().plan);
      b.disabled = true;
      out.append(el('div', { className: 'pl-ok', textContent: 'Split: the stage burns what it has, separates one second after cutoff, and the next stage flies the rest in the same direction. Refine the first burn to aim it again.' }));
    }, 'split-btn');
    out.append(b);
  }

  private async refine(): Promise<void> {
    const d = this.departure;
    if (!d) {
      this.stale.show('<div class="pl-fail">Insert the departure burn first.</div>');
      return;
    }
    await this.correct(d.index, d.body, this.altIn.metersAlt(), this.side.theta(), d.tArr, this.stale);
  }

  private async correct(burn: number, body: string, altitude: number, theta: number | null, tArr: number | null, stale: Stale): Promise<void> {
    const out = stale.out;
    stale.clear();
    const before = this.store.get().plan;
    delete out.dataset.ok;
    if (!before.burns[burn]) {
      out.innerHTML = '<div class="pl-fail">No such burn.</div>';
      return;
    }
    if (burn < burnsIgnited(before)) {
      // A flown burn cannot be changed; what it missed by can be corrected.
      out.innerHTML = `<div class="hint">Burn #${burn + 1} has been flown. A new burn can still correct what it missed by.</div>`;
      const go = button('Correct course…', () => { this.course.aimAt({ body, altitude, theta: Number.isFinite(theta) ? theta : null, t: tArr ?? NaN }); this.tab('course'); });
      out.append(el('div', { className: 'pl-row' }, go));
      return;
    }
    if (!(altitude >= 0)) {
      out.innerHTML = '<div class="pl-fail">Give a closest-approach altitude of 0 km or more.</div>';
      return;
    }
    if (theta !== null && !Number.isFinite(theta)) {
      out.innerHTML = '<div class="pl-fail">Give a pass side angle in degrees (0 prograde, 90 south, 180 retrograde, 270 north).</div>';
      return;
    }
    const end = Math.max(before.epoch + before.duration, (tArr ?? 0) + 30 * DAY);
    const t0 = performance.now();
    out.innerHTML = '<div class="hint">Correcting…</div>';
    const r = await this.job(() => this.client.run({ type: 'correct', plan: before, missionId: this.store.get().missionId, burn, target: { body, altitude, theta, tArr } }, before.epoch, end, this.onProgress)).catch((e: Error) => {
      out.innerHTML = `<div class="pl-fail">${esc(e.message)}</div>`;
      return null;
    });
    if (!r) {
      if (!out.querySelector('.pl-fail')) out.innerHTML = '<div class="hint">Canceled; the plan is unchanged.</div>';
      return;
    }
    // Only apply if the plan has not been edited meanwhile.
    let applied: MissionPlan | null = null;
    if (r.ok && r.plan && this.store.get().plan === before) {
      const p = this.withinMission(r.plan);
      const why = this.refusal(p);
      if (why) { r.ok = false; r.message = `The corrected burn was not applied: the plan would not be valid (${why}).`; }
      else { this.editor.replacePlan(p, burn, r.measured ? withAim(this.store.get().aims, { body, altitude, theta: r.side, t: r.measured.t }) : undefined); applied = p; }
    } else if (r.ok) r.message += ' (not applied: the plan changed while the corrector ran)';
    out.innerHTML = correctionSummary(r, body, altitude, !!applied, performance.now() - t0);
    if (applied) this.showBurn(burn);
    out.dataset.measured = r.measured ? String(r.measured.altitude) : '';
    // ok: on target as flown (#171). A burn designed for the exact flight that misses as flown is applied, not ok.
    out.dataset.ok = String(r.ok && !!applied && r.onTarget);
    out.dataset.applied = String(!!applied);
    stale.of(this.store.get().plan, burn, (b) => void this.correct(b, body, altitude, theta, tArr, stale));
    // The stage that fires it cannot complete the corrected burn: say so and offer the split.
    const info = applied ? nodesOf(applied)[burn] : undefined;
    if (applied && info?.short) {
      const rows = stageRows(applied);
      const sp = splitAcrossSeparation(applied, burn);
      out.append(el('div', { className: 'pl-fail', textContent: `${rows[info.stage]?.name ?? 'This stage'} runs dry before completing this burn${sp ? `: it has about ${sp.available.toFixed(0)} m/s of the ${(sp.available + sp.rest).toFixed(0)} m/s` : ''}.` }));
      if (sp) this.offerSplit(stale, this.withinMission(sp.plan), () => undefined);
    }
  }

  /** A mission caps the plan duration; the planner may have extended it to reach the encounter. */
  private withinMission(plan: MissionPlan): MissionPlan {
    const def = missionById(this.store.get().missionId)?.def;
    return def && plan.duration > def.maxDuration ? { ...plan, duration: def.maxDuration } : plan;
  }

  // -- Target flyby ---------------------------------------------------------

  private targetPane(): HTMLElement {
    return pane('pl-target', [
      field2('Burn', this.tBurn),
      field2('Body', this.tBody),
      el('div', { className: 'pl-pair' }, this.tAlt.root, field2('Pass', this.tSide.select)), this.tSide.angleField,
      this.tResult,
      fold('How this works', el('div', { className: 'hint', textContent: 'Adjusts one burn (direction, duration, start time) so the real N-body trajectory passes a body at the altitude you ask for. Earlier burns are not touched; later burns are ignored while correcting, so target an encounter before the next burn. No burn goes exactly as planned: once it has fired, use Correct course for what it missed by.' })),
    ], [this.targetBtn]);
  }

  /** The burns to choose from; `keep`: the one chosen, where it is now. */
  private refreshTarget(burn: number | null = this.tBurn.value === '' ? null : Number(this.tBurn.value)): void {
    const plan: MissionPlan = this.store.get().plan;
    const keep = burn === null ? '' : String(burn);
    this.targetBtn.disabled = plan.burns.length === 0;
    this.tBurn.replaceChildren(...nodesOf(plan).map((x, i) => el('option', { value: String(i), textContent: `#${i + 1} ${fmtTime(x.node.t, 0)} · ${dvMagnitude(x.node.dv).toFixed(1)} m/s` })));
    if (plan.burns.length === 0) this.tBurn.append(el('option', { value: '', textContent: 'No burns in the plan', disabled: true }));
    if (keep && plan.burns[Number(keep)]) this.tBurn.value = keep;
  }

  // -- Chain ----------------------------------------------------------------

  private chainPane(): HTMLElement {
    return this.chainUi.root;
  }

  /** For ChainEditor: whether a planner job is running. */
  plannerBusy(): boolean {
    return this.client.busy;
  }

  /** For ChainEditor: the plan as it is now. */
  plan(): MissionPlan {
    return this.store.get().plan;
  }

  /** For ChainEditor: hold the page's ephemeris over a span, for its plots. */
  requireEphemeris(ta: number, tb: number, onProgress: (missing: number, total: number) => void): { ready: Promise<void>; release: () => void } {
    return this.pool.require(ta, tb, onProgress);
  }

  /** The chain plots' drawing times, ms (window.sendit, for measuring). */
  get chainTiming(): ChainEditor['timing'] {
    return this.chainUi.timing;
  }

  /** For ChainEditor: run a chain job in the worker (null when canceled). */
  async runChain(job: { seq: string[]; times: number[]; windowDays: number | null; legs: LegSpec[]; tofWindows?: [number, number][] }, span: number, quiet: boolean): Promise<Extract<FromPlanner, { type: 'chain' }> | null> {
    const ta = Math.min(...job.times) - span;
    const tb = Math.max(...job.times) + span;
    if (quiet) return this.client.run({ type: 'chain', ...job }, ta, tb, () => undefined).catch((e: Error) => (e instanceof Canceled ? null : Promise.reject(e)));
    return this.job(() => this.client.run({ type: 'chain', ...job }, ta, tb, this.onProgress));
  }

  /** For ChainEditor: offer each flyby's turn toward the next body as a pass side in Refine and Target flyby. */
  setChainSides(sides: ChainSide[]): void {
    this.side.setChain(sides);
    this.tSide.setChain(sides);
  }

  /**
   * For ChainEditor: "Use this chain" (#161). Flies the chain's steps on a working copy of the plan (departure
   * burn, then the corrector per leg, a correction burn after each flyby) and applies the result once, at the
   * end, through editor.replacePlan. A leg that fails stops the run; the legs before it are applied. Canceled,
   * an error, or a plan edited while it ran: nothing is applied and the plan is unchanged.
   * Reports into `out` (data-state: running, done, failed, canceled).
   */
  async useChain(chain: { seq: string[]; times: number[]; result: ChainResult; sides: number[] }, out: HTMLElement): Promise<void> {
    const name = (id: string) => BODIES.find((b) => b.id === id)?.name ?? id;
    const steps = chainLegSteps(chain.seq, chain.times, chain.result, chain.sides);
    const rows: string[] = [];
    const show = (state: string, tail = '') => {
      out.dataset.state = state;
      out.innerHTML = (rows.length ? `<table class="pl-table pl-apply-legs"><tr><th>Leg</th><th>Result</th></tr>${rows.join('')}</table>` : '') + tail;
    };
    const legRow = (s: ChainLegStep, ok: boolean, text: string) => rows.push(`<tr data-leg="${s.leg}" data-ok="${ok}"><td>Leg ${s.leg}<br><small>${esc(name(s.from))} → ${esc(name(s.body))}</small></td><td>${ok ? '' : '<b class="bad">failed</b>: '}${text}</td></tr>`);
    if ('error' in steps) return show('failed', `<div class="pl-fail">This chain cannot be used: ${esc(steps.error)}.</div>`);
    const start = this.store.get().plan;
    const missionId = this.store.get().missionId;
    const tDep = chain.times[0];
    const late = start.burns.findIndex((b) => start.epoch + b.start + b.duration >= tDep - 2 * 3600);
    if (late >= 0) return show('failed', `<div class="pl-fail">The plan already has burn #${late + 1} at or after the departure (${esc(fmtDate(tDep))}); remove it (and any later burns) first.</div>`);
    let work = start;
    let applied = 0;
    /** The departure burn: the one to look at, and to fly, first. */
    let first: number | null = null;
    let aims: readonly Aim[] = [];
    /** Stop: apply what succeeded (unless canceled or the plan changed), then report. */
    const finish = (state: 'done' | 'failed' | 'canceled', note: string) => {
      let tail = note;
      if (state === 'canceled') tail += '<div class="hint">Canceled; the plan is unchanged.</div>';
      else if (applied === 0) tail += '<div class="hint">Nothing was applied; the plan is unchanged.</div>';
      else if (this.store.get().plan !== start) tail += '<div class="pl-fail">Not applied: the plan changed while the chain was being flown.</div>';
      else {
        this.editor.replacePlan(work, first, aims);
        if (first !== null) this.showBurn(first);
        tail += `<div class="pl-ok">Applied ${applied === steps.length ? 'every leg' : `legs 1 to ${applied}`} as ordinary nodes. Play to the departure burn and fire it. When tracking has found out how it went, use Correct course: it remembers the passes of this chain.</div>`;
      }
      show(state, tail);
    };
    const run = <T>(f: () => Promise<T>): Promise<T | null | Error> => this.job(f).catch((e: Error) => e);
    show('running', '<div class="hint">Flying the chain: leg 1, departure burn…</div>');

    // Leg 1: launch (proposed opportunity) and departure burn.
    const vInf = chain.result.departureVInf;
    const l = launchOf(work);
    if (l && chain.seq[0] === 'earth' && this.store.get().now === null) {
      const lat = geocentricLatitudeDeg(launchSite(l.site));
      const inc = defaultInclination(lat, declinationDeg(vInf));
      const ops = launchOpportunities(l.site, vInf, tDep, inc, tDep - 2 * DAY, tDep + DAY).filter((o) => o.allowed && o.t < tDep - 3 * 3600);
      const op = ops.at(-1);
      if (!op) {
        legRow(steps[0], false, `no allowed launch from ${esc(launchSite(l.site).name)} reaches a ${inc.toFixed(1)}° plane containing this departure.`);
        return finish('failed', '');
      }
      work = withLaunchRule(missionById(missionId), withLaunch(work, { ...l, time: op.t, azimuthDeg: op.azimuthDeg }));
    }
    const plan0 = work;
    const dep = await run(() => this.client.run({ type: 'departure', plan: plan0, departure: chain.seq[0], vInf: [vInf[0], vInf[1], vInf[2]], tDep, tArr: chain.times[1] }, plan0.epoch, chain.times[1] + 30 * DAY, this.onProgress));
    if (dep === null) return finish('canceled', '');
    if (dep instanceof Error) {
      legRow(steps[0], false, `departure burn: ${esc(dep.message)}`);
      return finish('failed', '');
    }
    work = this.withinMission(dep.plan);
    const why0 = this.refusal(work);
    if (why0 || nodesOf(work)[dep.index]?.short) {
      legRow(steps[0], false, `departure burn: ${esc(why0 ? `the plan would not be valid (${why0})` : dep.warning ?? 'the stage runs dry')}.`);
      return finish('failed', '');
    }
    first = dep.index;
    let burn = dep.index;
    let prev: number | null = null;
    for (const s of steps) {
      const legBase = work;
      if (s.leg > 1) {
        // A correction burn shortly after the previous flyby (in the stage then active), sized by the corrector.
        const t = correctionTime(prev!, s.tArr) - work.epoch;
        const longer = { ...work, duration: Math.max(work.duration, s.tArr + 2 * DAY - work.epoch) };
        const a = addNode(longer, { t, dv: [CORRECTION_GUESS_DV, 0, 0], frame: { kind: 'orbital', body: 'sun' }, engine: 0 });
        work = a.plan;
        burn = a.index;
      }
      show('running', `<div class="hint">Flying the chain: leg ${s.leg} of ${steps.length}, correcting toward ${esc(name(s.body))}…</div>`);
      const before = work;
      const b = burn;
      const end = Math.max(before.epoch + before.duration, s.tArr + 30 * DAY);
      // (A leg that fails leaves the plan as it was before it, without the burn it began with.)
      const dropLeg = () => { work = legBase; };
      const r = await run(() => this.client.run({ type: 'correct', plan: before, missionId, burn: b, target: { body: s.body, altitude: s.altitude, theta: s.theta, tArr: s.tArr } }, before.epoch, end, this.onProgress));
      if (r === null) return finish('canceled', '');
      if (r instanceof Error) {
        legRow(s, false, esc(r.message));
        dropLeg();
        return finish('failed', '');
      }
      const next = r.ok && r.plan ? this.withinMission(r.plan) : null;
      const why = next ? this.refusal(next) : null;
      const info = next ? nodesOf(next)[b] : undefined;
      if (!r.ok || !next || !r.measured || why || info?.short) {
        const text = !r.ok ? convertText(r.message, s.body) : why ? `the plan would not be valid (${why})` : info?.short ? 'the stage runs dry before completing the burn' : `the replay shows no approach to ${name(s.body)}`;
        legRow(s, false, esc(text));
        dropLeg();
        return finish('failed', '');
      }
      work = next;
      const meas = r.measured;
      if (s.leg === 1) {
        // Drop a lower stage a day after the departure, so the spacecraft's own small engine fires what follows.
        const db = work.burns[dep.index];
        if (db && nodesOf(work)[dep.index].stage < (work.lowerStages?.length ?? 0)) {
          const sep = addSeparation(work, db.start + db.duration + Math.min(DAY, 0.1 * (s.tArr - work.epoch - db.start)));
          if (!('error' in sep) && !this.refusal(sep.plan)) work = sep.plan;
        }
      }
      // Less than the engine can do accurately is no burn: the player's corrections cover it.
      const tiny = s.leg > 1 && dvMagnitude(info!.node.dv) < 2 * nodePrecision(next, info!).along;
      if (tiny) work = removeNode(work, b);
      const text = `closest approach <b>${esc(fromSurface(meas.altitude, s.body))}</b> (asked ${esc(fromSurface(s.altitude, s.body))}) at ${esc(fmtDate(meas.t))}; ${tiny ? 'no burn needed' : `burn #${b + 1} ${dvMagnitude(info!.node.dv).toFixed(1)} m/s`}${meas.impact ? '; <b class="bad">enters the atmosphere or impacts</b>' : ''}`;
      if (!r.onTarget) {
        legRow(s, false, `${text}: not on target`);
        dropLeg();
        return finish('failed', '');
      }
      aims = withAim(aims, { body: s.body, altitude: s.altitude, theta: r.side, t: meas.t });
      prev = meas.t;
      legRow(s, true, text);
      applied = s.leg;
    }
    finish('done', '');
  }
}
