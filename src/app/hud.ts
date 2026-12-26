/**
 * HUD in plain DOM: the status bar (time, play / warp, undo, outcome, key number,
 * shortcut reference), the Time cursor and View panels, the readouts and the loading
 * banner. Controls write to the store; the HUD re-renders from store changes.
 * Per-frame numbers (readouts, perf) come through `frame()`. Where each piece
 * sits on screen is the layout's business (layout.ts).
 */
import { KeysDialog } from './keys-dialog';
import { el, fillBodySelect, section, setSummary, summaryOf } from './dom';
import { fmtTime, otherTime, parseTime, timeMode, onTimeMode, setTimeMode, nextTimeMode, TIME_MODE_LABEL, setTimeEpoch } from './timefmt';
import { frameLabel, frameExplain, type FrameSpec } from './frames';
import { hasSurfaceFrame } from './orientation';
import { hasSunFrame } from './sun-frame';
import { formatSpeed } from './format';
import { distanceRow } from './units';
import type { Status } from './status';
import { atIgnition, burnsIgnited, flightOver, nowMet } from './flight';
import { bestEstimate } from './ahead';
import type { Editor } from './editor';
import type { AppState, Store } from './store';
import { WARP_RATES } from './store';
import { formatCalendar, formatRate, tdbToCalendar, tdbToUtc, utcIsPredicted } from './time';

export interface HudBody {
  name: string;
  /** Default secondary for a rotating frame centered here. */
  defaultSecondary: number;
}

export interface Readout {
  title: string;
  /** Relative to: e.g. "Earth" or "SSB". */
  relativeTo: string;
  /** Body id the distance is measured from (its center), or null for a barycenter. */
  relativeId?: string | null;
  distance: number;
  speed: number;
  extra?: string;
}

export interface HudActions {
  jump(text: string): string | null; // returns an error message or null
  jumpTo(t: number): void;
  presets: { label: string; t: number }[];
  /** The outcome chip was pressed. */
  openResults(): void;
  /** The plan's undo history. */
  edits: Pick<Editor, 'undo' | 'redo' | 'history' | 'onHistory'>;
  spacecraftName: string | null;
  status(s: AppState): Status;
  /** Fly on from now, or pause. */
  togglePlay(): void;
}

export class Hud {
  readonly timePanel: HTMLElement;
  readonly viewPanel: HTMLElement;
  readonly infoPanel: HTMLElement;
  readonly perfPanel: HTMLElement;
  /** Where the focused body and the spacecraft are in the frame in view, as of the last frame drawn. */
  shown: readonly Readout[] = [];
  readonly keys: HTMLDialogElement;
  private readonly keysDialog: KeysDialog;
  // The Time panel's calendar lines and the status bar's second line are the "other mode" reference (data-time-other):
  // they show the instant in the other forms whatever the time-display setting is.
  private readonly date = el('div', { className: 'date', dataset: { timeOther: '1' } });
  private readonly utc = el('div', { className: 'utc', dataset: { timeOther: '1' } });
  private readonly tbDate = el('span', { className: 'tb-date', dataset: { timeOther: '1' } });
  private readonly tbMet = el('button', { className: 'tb-met', type: 'button' });
  private readonly chip = el('button', { className: 'chip', type: 'button', title: 'How the flight ends: open Results' });
  private readonly key = el('span', { className: 'tb-key' });
  private readonly warp = el('span', { className: 'warp' });
  private readonly pauseBtn = el('button', { className: 'btn tb-btn', type: 'button' });
  private readonly undoBtn = el('button', { className: 'btn tb-btn', type: 'button', textContent: '↶', title: 'Undo the last plan edit (Ctrl or ⌘ Z)', ariaLabel: 'Undo the last plan edit' });
  private readonly redoBtn = el('button', { className: 'btn tb-btn', type: 'button', textContent: '↷', title: 'Redo (Shift Ctrl or ⌘ Z)', ariaLabel: 'Redo the edit' });
  private readonly focusSel = el('select', { title: 'Focus' });
  private readonly kindSel = el('select', { title: 'Frame type', className: 'frame-kind' });
  private readonly centerSel = el('select', { title: 'Frame center' });
  private readonly frameNote = el('p', { className: 'hint frame-note' });
  private readonly secondarySel = el('select', { title: 'Body held fixed on the frame x axis' });
  private readonly readouts = el('div', { className: 'readouts' });
  private readonly perf = el('div', { className: 'perf' });
  private readonly loading = el('div', { className: 'loading', role: 'status' });
  private readonly jumpInput = el('input', { type: 'text', placeholder: 'YYYY-MM-DD [HH:MM]', spellcheck: false, title: 'Jump to a TDB date', inputMode: 'text', enterKeyHint: 'go' }); // not 'numeric': iOS Safari's numeric pad has no '-' or ':', so a date could not be typed
  private readonly jumpError = el('div', { className: 'error' });

  constructor(
    topbar: HTMLElement,
    overlay: HTMLElement,
    private readonly store: Store<AppState>,
    private readonly bodies: readonly HudBody[],
    private readonly actions: HudActions,
  ) {
    const slower = el('button', { className: 'btn tb-btn', type: 'button', textContent: '«', title: 'Slower time warp (Shift+J or ,)', ariaLabel: 'Slower time warp' });
    const faster = el('button', { className: 'btn tb-btn', type: 'button', textContent: '»', title: 'Faster time warp (Shift+K or .)', ariaLabel: 'Faster time warp' });
    slower.onclick = () => this.stepWarp(-1);
    faster.onclick = () => this.stepWarp(1);
    this.pauseBtn.onclick = () => actions.togglePlay();
    const help = el('button', { className: 'btn tb-btn tb-help', type: 'button', textContent: '?', title: 'Help: how to fly, shortcuts, gestures (?)', ariaLabel: 'Help and shortcuts' });
    help.onclick = () => this.showKeys(help);
    const { edits } = actions;
    this.undoBtn.onclick = () => edits.undo();
    this.redoBtn.onclick = () => edits.redo();
    const syncHistory = () => {
      this.undoBtn.disabled = !edits.history.canUndo;
      this.redoBtn.disabled = !edits.history.canRedo;
    };
    edits.onHistory(syncHistory);
    syncHistory();
    this.chip.onclick = () => actions.openResults();
    const status = el('div', { className: 'tb-status', role: 'status' }, this.chip, this.key);
    status.setAttribute('aria-live', 'polite');
    topbar.append(
      el('div', { className: 'tb-clock' }, this.pauseBtn, slower, this.warp, faster),
      el('div', { className: 'tb-history' }, this.undoBtn, this.redoBtn),
      el('div', { className: 'tb-time' }, el('span', { className: 'tb-now', textContent: 'Now', title: 'The flight’s clock: everything before it has happened. Play and time warp move it; the timeline below only moves the time cursor.' }), this.tbDate, this.tbMet),
      status,
      el('a', { className: 'tb-credits', id: 'image-credits', href: 'credits.html', textContent: 'Credits', title: 'Image credits: sources and licenses of the planet and moon maps and the sky' }),
      help,
    );

    const jumpForm = el('form', { className: 'jump' }, this.jumpInput, el('button', { className: 'btn', type: 'submit', textContent: 'Go' }));
    jumpForm.onsubmit = (e) => {
      e.preventDefault();
      const err = actions.jump(this.jumpInput.value);
      this.jumpError.textContent = err ?? '';
      if (!err) this.jumpInput.blur();
    };
    const presets = el('div', { className: 'presets' });
    for (const p of actions.presets) {
      const b = el('button', { className: 'btn small', type: 'button', textContent: p.label });
      b.onclick = () => actions.jumpTo(p.t);
      presets.append(b);
    }
    this.timePanel = section('Time cursor', 'time', this.date, this.utc, el('label', { className: 'sr-only', htmlFor: 'jump-date', textContent: 'Jump to a TDB date' }), jumpForm, this.jumpError, presets);
    this.jumpInput.id = 'jump-date';

    fillBodySelect(this.focusSel, String, actions.spacecraftName ? [{ value: '-1', label: actions.spacecraftName }] : []);
    this.focusSel.onchange = () => store.set({ focus: Number(this.focusSel.value) });
    for (const [v, t] of [['inertial', 'Inertial, centered on a body'], ['surface', "Rotating with a body's surface"], ['sunward', 'Rotating with the Sun, pole up'], ['rotating', 'Rotating with a line between two bodies'], ['barycentric', 'Inertial, Solar System center']]) {
      this.kindSel.append(el('option', { value: v, textContent: t }));
    }
    fillBodySelect(this.centerSel);
    fillBodySelect(this.secondarySel);
    const onFrame = () => this.commitFrame();
    this.kindSel.onchange = onFrame;
    this.centerSel.onchange = () => {
      this.secondarySel.value = String(bodies[Number(this.centerSel.value)].defaultSecondary);
      this.commitFrame();
    };
    this.secondarySel.onchange = onFrame;
    const lab = (t: string, s: HTMLSelectElement, cls = '') => el('label', { className: `frow ${cls}` }, el('span', { textContent: t }), s);
    this.viewPanel = section('View', 'view', lab('Focus', this.focusSel), lab('Frame', this.kindSel), lab('Center', this.centerSel, 'center'), lab('Toward', this.secondarySel, 'secondary'), this.frameNote);

    summaryOf(this.timePanel).dataset.timeOther = '1';
    this.infoPanel = section('In this frame', 'info', this.readouts);
    this.perfPanel = section('Performance', 'perf-d', this.perf);

    this.keysDialog = new KeysDialog(() => help);
    this.keys = this.keysDialog.root;
    overlay.append(this.loading, this.keys);

    store.subscribe((s, p) => this.render(s, p));
    this.tbMet.onclick = () => setTimeMode(nextTimeMode(timeMode()));
    onTimeMode(() => this.render(store.get(), null));
    this.render(store.get(), null);
  }

  /** Put a control right after the outcome chip. */
  addStatusAction(control: HTMLElement): void {
    this.chip.after(control);
  }

  showKeys(opener?: HTMLElement): void {
    this.keysDialog.show(opener);
  }

  stepWarp(d: number): void {
    const s = this.store.get();
    this.store.set({ warpIndex: Math.max(0, Math.min(WARP_RATES.length - 1, s.warpIndex + d)) });
  }

  private commitFrame(): void {
    const kind = this.kindSel.value;
    const center = Number(this.centerSel.value);
    let secondary = Number(this.secondarySel.value);
    let frame: FrameSpec;
    if (kind === 'barycentric') frame = { kind: 'barycentric' };
    else if (kind === 'inertial') frame = { kind: 'inertial', center };
    else if (kind === 'surface') frame = hasSurfaceFrame(center) ? { kind: 'surface', center } : { kind: 'inertial', center };
    else if (kind === 'sunward') frame = hasSunFrame(center) ? { kind: 'sunward', center } : { kind: 'inertial', center };
    else {
      const prev = this.store.get().frame;
      if (secondary === center || prev.kind !== 'rotating') secondary = this.bodies[center].defaultSecondary;
      frame = { kind: 'rotating', center, secondary };
    }
    this.store.set({ frame });
  }

  private render(s: AppState, p: AppState | null): void {
    if (!p || s.paused !== p.paused || s.now !== p.now || s.plan !== p.plan || s.replay !== p.replay) {
      this.pauseBtn.textContent = s.paused ? '▶' : '❚❚';
      const over = flightOver(s, bestEstimate(s));
      this.pauseBtn.ariaLabel = !s.paused ? 'Pause (Space)' : over ? 'Play the flight back from the time cursor (Space)' : atIgnition(s) ? `Fire burn ${burnsIgnited(s.plan) + 1} and fly on (Space)` : 'Play: fly on from now (Space)';
      this.pauseBtn.title = this.pauseBtn.ariaLabel;
      this.pauseBtn.classList.toggle('active', s.paused);
    }
    if (!p || s.warpIndex !== p.warpIndex || s.paused !== p.paused) {
      this.warp.textContent = formatRate(WARP_RATES[s.warpIndex]);
      this.warp.title = `Time warp: simulated time per real second${s.paused ? ' (paused)' : ''}. Stops at every burn. Shift+J / Shift+K: slower / faster; hold J / K: move the time cursor at this rate`;
    }
    if (!p || s.focus !== p.focus) this.focusSel.value = String(s.focus);
    if (!p || s.frame !== p.frame) {
      const f = s.frame;
      this.kindSel.value = f.kind;
      if (f.kind !== 'barycentric') this.centerSel.value = String(f.center);
      // (Not for a body the Sun has no steady side of: Uranus, the Sun.)
      const sunward = [...this.kindSel.options].find((o) => o.value === 'sunward')!;
      sunward.disabled = f.kind !== 'barycentric' && !hasSunFrame(f.center);
      if (f.kind === 'rotating') this.secondarySel.value = String(f.secondary);
      (this.centerSel.parentElement as HTMLElement).style.display = f.kind === 'barycentric' ? 'none' : '';
      (this.secondarySel.parentElement as HTMLElement).style.display = f.kind === 'rotating' ? '' : 'none';
      this.kindSel.title = frameLabel(f, (i) => this.bodies[i].name);
      this.frameNote.textContent = `${frameLabel(f, (i) => this.bodies[i].name)}. ${frameExplain(f, (i) => this.bodies[i].name)}`;
    }
    if (!p || s.now !== p.now || s.plan !== p.plan) {
      const now = nowMet(s);
      // The secondary line: the same instant in the other form (timefmt otherTime), the documented exception.
      this.tbDate.textContent = otherTime(now);
      this.tbMet.textContent = fmtTime(now, 0);
      this.tbMet.title = `Now: ${otherTime(now)} · tap to show times as ${TIME_MODE_LABEL[nextTimeMode(timeMode())]}`;
      this.tbMet.setAttribute('aria-label', `Now ${fmtTime(now, 0)}; tap to show times as ${TIME_MODE_LABEL[nextTimeMode(timeMode())]}`);
    }
    if (!p || s.t !== p.t || s.plan !== p.plan) {
      const cal = formatCalendar(tdbToCalendar(s.t));
      this.date.textContent = `${cal} TDB`;
      setSummary(this.timePanel, cal.slice(0, 16));
      const u = tdbToUtc(s.t);
      this.utc.textContent = !u ? 'UTC not shown before 1972' : `${formatCalendar(u)} UTC${utcIsPredicted(s.t) ? ' (predicted: no new leap seconds)' : ''}`;
    }
    if (!p || s.t !== p.t || s.now !== p.now || s.replay !== p.replay || s.spread !== p.spread || s.ahead !== p.ahead || s.fmt !== p.fmt || s.plan !== p.plan || s.replayStatus !== p.replayStatus || s.missionId !== p.missionId) {
      const st = this.actions.status(s);
      this.chip.className = `chip tone-${st.tone}`;
      this.chip.textContent = `${st.icon} ${st.text}`;
      this.key.textContent = st.key; this.key.title = st.key;
    }
    if (!p || s.loadingTarget !== p.loadingTarget || s.loadingChunks !== p.loadingChunks) {
      if (s.loadingTarget === null) this.loading.style.display = 'none';
      else {
        this.loading.style.display = '';
        this.loading.textContent = `Integrating ephemeris to ${fmtTime(s.loadingTarget - s.plan.epoch, 0)}… ${s.loadingChunks} chunk${s.loadingChunks === 1 ? '' : 's'} to go`;
      }
    }
  }

  /** Per-frame readouts. */
  frame(readouts: Readout[], perf: string): void {
    this.shown = readouts;
    const html = readouts
      .map(
        (r) =>
          `<div class="ro"><div class="ro-title">${esc(r.title)}</div>` +
          (Number.isFinite(r.distance)
            ? distanceKv(r) +
              `<div class="kv"><span>Speed rel. ${esc(r.relativeTo)}</span><b>${formatSpeed(r.speed)}</b></div>`
            : '') +
          (r.extra ? `<div class="kv extra">${esc(r.extra)}</div>` : '') +
          `</div>`,
      )
      .join('');
    if (html !== this.lastReadout) {
      this.readouts.innerHTML = html;
      this.lastReadout = html;
    }
    if (perf !== this.lastPerf) {
      this.perf.textContent = perf;
      setSummary(this.perfPanel, perf.split(' · ')[0]);
      this.lastPerf = perf;
    }
  }
  private lastReadout = '';
  private lastPerf = '';
}

function distanceKv(r: Readout): string {
  const [label, value] = distanceRow(r.distance, r.relativeId ?? null, r.relativeTo);
  return `<div class="kv"><span>${esc(label)}</span><b>${esc(value)}</b></div>`;
}

function esc(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}
