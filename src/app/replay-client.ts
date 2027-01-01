/**
 * Main-thread side of the replay worker: debounces edits, keeps one replay in
 * flight, cancels and measures.
 *
 * Every plan change calls `request(plan)`. DEBOUNCE_MS after the first edit
 * of a burst the newest plan is posted (a later edit does not restart the wait). While a run is in flight, newer requests wait and only the
 * newest is flown next (intermediate drag positions are skipped). If a run
 * has been propagating for longer than CANCEL_AFTER_MS when a newer edit
 * arrives, it is canceled by terminating the worker; a spare worker, seeded
 * with the main thread's chunks, takes over at once. (replay is synchronous
 * and exposes no abort signal, so termination is the only way to stop it
 * mid-flight without SharedArrayBuffer; see the report.) During a continuous
 * drag (`setLive`) nothing is canceled: each run finishes and is drawn, so
 * the trajectory keeps up with the drag at the replay's own pace.
 *
 * Latency is measured from the edit (request time) to the moment the result
 * has been handed to the store, i.e. what the player waits for.
 *
 * Drag previews (`requestPreview`, the maneuver gizmo): posted at once, no
 * debounce; the worker flies the flight after the edited burn in time slices, the
 * newest edit's first and the rest of an earlier one's in between (replay-worker.ts). Each slice goes
 * to `onPreview`. A preview the worker cannot resume falls back to `request`.
 */
import { REPLAY_SAMPLE_STRIDE, type Evaluation, type MissionPlan, type ReplayResult } from './mission-layer';
import type { Ephemeris } from './physics';
import type { BandLeg, Spread } from './ahead';
import type { Cut } from './cut';
import type { Tracked } from './tracking';
import type { FromReplay, ToReplay } from './protocol';
import { coreModule } from './core-module';
import { roughPreview } from './rough-preview';
import { reportCore } from './core-report';
import { coreFailed } from './core-failure';
import { pageLeaving } from './page-leaving';

export const DEBOUNCE_MS = 12;
export const CANCEL_AFTER_MS = 150;
/** A run is never canceled when more chunks than that would go with its worker (the page keeps a limited number): building them again takes longer than waiting. */
const CANCEL_CHUNKS = 8;
/** Consecutive broken workers replaced before the client gives up (a worker that cannot load at all). */
const MAX_WORKER_FAILURES = 3;

export interface ReplayDelivery {
  plan: MissionPlan;
  result: ReplayResult;
  evaluation: Evaluation | null;
  samples: Float64Array;
  replayMs: number;
  latencyMs: number;
  /** True if a newer plan is already waiting (this result is for an older edit). */
  stale: boolean;
  /** Non-null for a preview (prefix of the flight to this mission time); the full replay follows. */
  preview: number | null;
  /** The coast from the next burn (k) with no further burns; null when every burn is flown, and for a preview. */
  ahead: { k: number; coast: Float64Array | null } | null;
  /** While a burn fires: the coast if it shut down at the run's now (cut.ts), without its band. */
  cut: Cut | null;
  /** What tracking knew when this was flown; null: no flown burn's error is open. */
  tracking: Tracked | null;
}

/**
 * A slice of a drag preview: the edited plan's trajectory after `from` (absolute s) up to `t`. The first of each edit come in the order of the
 * edits; the rest of an earlier edit may come among them.
 */
export interface PreviewDelivery {
  id: number;
  plan: MissionPlan;
  from: number;
  samples: Float64Array;
  t: number;
  /** The first slice of this preview (`from`: where it goes on from the flight before). */
  first: boolean;
  done: boolean;
  /** Edit to this slice drawn (ms; first slices only). */
  latencyMs: number;
}

export interface ReplayClientHooks {
  onResult(d: ReplayDelivery): void;
  onPreview?(d: PreviewDelivery): void;
  /** The error band around the latest result's planned path, from burn k on (display only). */
  onBand?(d: { plan: MissionPlan; k: number; legs: BandLeg[]; ms: number; spread: Spread; done: boolean }): void;
  /** The answer to requestCut; null: it could not be flown. */
  onCut?(plan: MissionPlan, cut: Cut | null): void;
  /** The answer to requestWay: the flight of `plan` with no burn from `burn` on. */
  onWay?(plan: MissionPlan, burn: number, coast: Float64Array): void;
  onChunk(k: number, coeffs: Float64Array): void;
  /** A long flight: have `ks` built, the last first, and give each to `give` (ChunkPool.feed). The answer stops it, leaving out those up to `k` with an argument. */
  feed?(ks: number[], give: (k: number, coeffs: Float64Array) => void): (upTo?: number) => void;
  /** ... and how far it is; null: all there. */
  onLoading?(x: { left: number; total: number } | null): void;
  onStatus(s: 'idle' | 'running' | 'chunks'): void;
  onError(message: string): void;
}

interface Job {
  id: number;
  plan: MissionPlan;
  missionId: string;
  requestedAt: number;
  /** The game clock (mission time) to fly it for, and whether only that has changed (requestUpdate). */
  now: number | null;
  update: boolean;
}

export class ReplayClient {
  private worker: Worker;
  private spare: Worker | null = null;
  private nextId = 1;
  private inFlight: (Job & { replayingSince: number | null; ahead: ReplayDelivery['ahead']; cut: Cut | null }) | null = null;
  private queued: Job | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private failures = 0;
  /** Runs and previews with a lower id are for a plan that no longer holds (see invalidate). */
  private validFrom = 0;
  /**
   * A continuous drag is in progress (the maneuver gizmo): edits arrive every frame, so canceling a slow run
   * for the newest would cancel every run and nothing would be drawn until the drag ends. While live, the run in
   * flight always finishes and is shown; only the newest edit waiting behind it flies next (the ones between are dropped).
   */
  private live = false;
  readonly stats = { runs: 0, cancels: 0, lastLatencyMs: 0, lastReplayMs: 0, lastBandMs: 0, lastCutMs: 0, cutLatencies: [] as number[], updates: 0, updateLatencies: [] as number[], latencies: [] as number[], previews: 0, previewSlices: 0, previewSamples: 0, previewFallbacks: 0, previewLatencies: [] as number[], previewSliceMs: [] as number[] };
  /** The drag preview the page waits for (only the newest one's slices are delivered). */
  private preview: (Omit<Job, 'now' | 'update'> & { burn: number }) | null = null;
  /** The edits whose slices may still come. */
  private readonly previewed = new Map<number, NonNullable<ReplayClient['preview']>>();
  /** The run of the latest full result delivered: its band follows. */
  private lastResult: { id: number; plan: MissionPlan } | null = null;
  /** Rust core: full results it computed, errors (the worker cannot fly after one), the last error, the last replay time. */
  readonly core = { errors: 0, coreRuns: 0, last: null as string | null, lastCoreMs: 0 };

  constructor(
    private readonly eph: Ephemeris,
    private readonly hooks: ReplayClientHooks,
  ) {
    this.worker = this.spawn();
    this.spare = this.spawn();
  }

  private spawn(): Worker {
    const w = new Worker(new URL('./replay-worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (ev: MessageEvent<FromReplay>) => this.onMessage(w, ev.data);
    w.onerror = (e) => {
      e.preventDefault?.();
      this.workerFailed(w, `replay worker failed: ${e.message || 'could not load or crashed'}`);
    };
    w.onmessageerror = () => this.workerFailed(w, 'replay worker: a message could not be read');
    // The page compiles the module once (core-module.ts) and hands each worker the compiled module.
    coreModule().then(
      (module) => w.postMessage({ type: 'core-module', module, error: null } satisfies ToReplay),
      (e: unknown) => w.postMessage({ type: 'core-module', module: null, error: e instanceof Error ? e.message : String(e) } satisfies ToReplay),
    );
    const rough = roughPreview(globalThis.location?.search ?? '');
    if (rough) w.postMessage({ type: 'rough', rough } satisfies ToReplay);
    // A respawned worker keeps the page's exact mode (tests only).
    if (this.exact) w.postMessage({ type: 'exact', on: true } satisfies ToReplay);
    return w;
  }

  /**
   * A worker broke outside a run's own try/catch (failed to load, uncaught error, unreadable message).
   * It will never answer, so the run in flight is reported as failed and the worker replaced; without
   * this the status stayed 'chunks' or 'running' for good. A broken spare is just replaced.
   */
  private workerFailed(w: Worker, message: string): void {
    if (!pageLeaving()) this.hooks.onError(message);
    w.terminate();
    if (w === this.spare) {
      this.spare = null;
      return;
    }
    if (w !== this.worker) return;
    this.fed();
    this.cutSince = null;
    this.inFlight = null;
    // A worker that cannot even load would fail again at once: replace it a few times, then stop.
    if (++this.failures > MAX_WORKER_FAILURES) {
      this.queued = null;
      this.hooks.onStatus('idle');
      return;
    }
    this.worker = this.spare ?? this.spawn();
    this.spare = null;
    if (this.queued) this.dispatch();
    else this.hooks.onStatus('idle');
  }

  /** Tests only: fly later runs and previews without burn execution errors (protocol.ts, 'exact'). */
  private exact = false;
  setExact(on: boolean): void {
    this.exact = on;
    for (const w of [this.worker, this.spare]) w?.postMessage({ type: 'exact', on } satisfies ToReplay);
  }

  /** Start or end a continuous drag (see `live`). */
  setLive(on: boolean): void {
    this.live = on;
  }

  /**
   * Drag preview of `plan`, an edit of burn `burn` (see the header). Posted at once: the worker drops a running
   * preview for it between two slices. Falls back to `request` when the worker cannot resume.
   */
  requestPreview(plan: MissionPlan, missionId: string, burn: number): void {
    if (this.failures > MAX_WORKER_FAILURES) return;
    // Latency is from the first edit not yet drawn (a drawn preview's time is set to Infinity).
    const prev = this.preview?.requestedAt;
    const requestedAt = prev !== undefined && Number.isFinite(prev) ? prev : performance.now();
    this.preview = { id: this.nextId++, plan, missionId, burn, requestedAt };
    this.previewed.set(this.preview.id, this.preview);
    this.stats.previews++;
    this.post({ type: 'preview', id: this.preview.id, plan, missionId, burn });
  }

  /** Stop delivering preview slices (the drag ended: the full replay follows). */
  endPreview(): void {
    this.preview = null;
    this.previewed.clear();
  }

  /**
   * A burn was deleted: nothing requested so far may be drawn any more. A run in flight is canceled at the next request
   * without waiting for CANCEL_AFTER_MS, and results, bands and cuts still on their way are dropped.
   */
  invalidate(): void {
    this.validFrom = this.nextId;
    this.queued = null;
    this.preview = null;
    this.previewed.clear();
    this.lastResult = null;
  }

  private cutSince: number | null = null;
  /**
   * While a burn fires: fly the coast if it shut down at mission time `t`, with its band up to `until` (absolute s; null: without), from the
   * latest full result. One at a time: false when one is on its way or there is no result to fly it from.
   */
  requestCut(t: number, until: number | null): boolean {
    if (this.cutSince !== null || !this.lastResult || this.failures > MAX_WORKER_FAILURES) return false;
    this.cutSince = performance.now();
    this.post({ type: 'cut', id: this.lastResult.id, t, until });
    return true;
  }

  /** Asked for last: one request for a burn of a result is enough. */
  private wayAsked: { id: number; burn: number } | null = null;
  /** Fly the latest full result with no burn from `burn` on (burn-way.ts). Asking again changes nothing. */
  requestWay(burn: number): void {
    const id = this.lastResult?.id;
    if (id === undefined || this.failures > MAX_WORKER_FAILURES || (this.wayAsked?.id === id && this.wayAsked.burn === burn)) return;
    this.wayAsked = { id, burn };
    this.post({ type: 'way', id, burn });
  }

  /** Nothing is being flown or waits to be. */
  get idle(): boolean {
    return !this.inFlight && !this.queued;
  }

  /**
   * Fly the plan last shown again for a later `now`: tracking has found out more (issue #206). In the background: the
   * status stays as it is, since what is shown is the current plan's flight all along. Only when idle.
   */
  requestUpdate(plan: MissionPlan, missionId: string, now: number): void {
    if (!this.idle) return;
    this.queued = { id: this.nextId++, plan, missionId, requestedAt: performance.now(), now, update: true };
    this.dispatch();
  }

  /** Request a replay of `plan` as known at the game clock `now` (debounced; the newest request wins). */
  request(plan: MissionPlan, missionId: string, now: number | null = null): void {
    this.queued = { id: this.nextId++, plan, missionId, requestedAt: this.queued?.requestedAt ?? performance.now(), now, update: false };
    // Latency is from the FIRST edit not yet shown (what the player perceives while dragging).
    // The timer runs from the first edit of a burst and is not restarted by later ones (dispatch takes the newest).
    // Restarting it was a trailing debounce: with edits closer together than DEBOUNCE_MS (the gizmo edits every
    // animation frame, and a 120 Hz display gives 8 ms frames) it never fired, and nothing replayed until release.
    if (this.timer !== null) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.dispatch();
    }, DEBOUNCE_MS);
  }

  private dispatch(): void {
    const job = this.queued;
    if (!job) return;
    if (this.failures > MAX_WORKER_FAILURES) {
      this.queued = null;
      this.hooks.onError('replay worker unavailable: it failed to start repeatedly (reload the page)');
      this.hooks.onStatus('idle');
      return;
    }
    const f = this.inFlight;
    // A flight of decades still loading planet positions gives way to the newer one at once (the worker looks between two chunks).
    if (f && !(f.replayingSince === null && this.unfeed)) {
      if (f.replayingSince !== null && this.dear(f.plan)) return;
      const age = f.replayingSince === null ? null : performance.now() - f.replayingSince;
      if (f.id < this.validFrom || (!this.live && age !== null && age > CANCEL_AFTER_MS)) this.cancel();
      else {
        // Sent when the current run finishes, or canceled once it has replayed for CANCEL_AFTER_MS: look again
        // then (a run still building chunks is looked at again when it starts replaying, see onMessage).
        // Without this a newer edit made early in a long run waited for the whole run (#72).
        if (!this.live && age !== null) this.redispatchIn(CANCEL_AFTER_MS - age + 1);
        return;
      }
    }
    this.queued = null;
    this.inFlight = { ...job, replayingSince: null, ahead: null, cut: null };
    if (!job.update) this.hooks.onStatus('chunks');
    this.post({ type: 'run', id: job.id, plan: job.plan, missionId: job.missionId, now: job.now, update: job.update });
  }

  /** Stops what the pool is building for the run in flight. */
  private unfeed: ((upTo?: number) => void) | null = null;
  private fed(): void {
    this.unfeed?.();
    if (this.unfeed) this.hooks.onLoading?.(null);
    this.unfeed = null;
  }

  /** Whether the page lacks so many of a flight's chunks that its worker must not be given up. */
  private dear(plan: MissionPlan): boolean {
    let lost = 0;
    for (let k = this.eph.chunkIndex(plan.epoch), end = this.eph.chunkIndex(plan.epoch + plan.duration); k <= end; k++) if (!this.eph.chunk(k) && ++lost > CANCEL_CHUNKS) return true;
    return false;
  }

  /** Run dispatch again after `ms` (no-op if a dispatch is already scheduled). */
  private redispatchIn(ms: number): void {
    if (this.timer !== null) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.dispatch();
    }, Math.max(0, ms));
  }

  private post(m: ToReplay, transfer: Transferable[] = []): void {
    this.worker.postMessage(m, transfer);
  }

  /** Terminate the busy worker and promote the spare, seeding it with the chunks of the queued flight. */
  private cancel(): void {
    this.stats.cancels++;
    this.fed();
    this.cutSince = null;
    this.worker.terminate();
    this.worker = this.spare ?? this.spawn();
    this.spare = this.spawn();
    const f = this.queued ?? this.inFlight;
    this.inFlight = null;
    if (f) this.seed(f.plan);
  }

  private seed(plan: MissionPlan): void {
    const ka = this.eph.chunkIndex(plan.epoch - 3600);
    const kb = this.eph.chunkIndex(plan.epoch + plan.duration + 3600);
    const chunks: { k: number; coeffs: Float64Array }[] = [];
    for (let k = ka; k <= kb && k - ka < 400; k++) {
      const c = this.eph.chunk(k);
      if (c) chunks.push({ k, coeffs: c.slice() });
    }
    if (chunks.length) this.post({ type: 'chunks', chunks }, chunks.map((c) => c.coeffs.buffer));
  }

  private onMessage(w: Worker, m: FromReplay): void {
    // The browser cuts a page's loads off when it is being left: a worker failing then says nothing about the core
    // (page-leaving.ts). Its state is still kept in step, in case the page stays after all.
    if (m.type === 'core-error' && pageLeaving()) return;
    if (m.type === 'core-error') {
      this.core.errors++;
      this.core.last = m.message;
      console.warn(`sendit core: ${m.message}`);
      reportCore({ surface: 'replay', missionId: m.missionId || null, field: m.message || 'core error' });
      if (!m.recovered) coreFailed(m.message);
      return;
    }
    if (m.type === 'chunk') {
      // (It is at the next one already.)
      if (w === this.worker) this.unfeed?.(m.k + 1);
      this.hooks.onChunk(m.k, m.coeffs);
      return;
    }
    if (w !== this.worker) return; // spare saying ready, or a terminated worker's last words
    if (m.type === 'ready') return;
    if (m.type === 'preview' || m.type === 'preview-unavailable') {
      const pv = this.previewed.get(m.id);
      if (!pv) return; // the drag is over
      if (m.type === 'preview-unavailable') {
        if (pv !== this.preview) return; // (the newest edit has its own answer)
        this.preview = null;
        this.previewed.clear();
        this.stats.previewFallbacks++;
        this.request(pv.plan, pv.missionId);
        return;
      }
      this.stats.previewSlices++;
      this.stats.previewSamples += m.samples.length / REPLAY_SAMPLE_STRIDE;
      this.stats.previewSliceMs.push(m.ms);
      if (this.stats.previewSliceMs.length > 200) this.stats.previewSliceMs.shift();
      const latencyMs = performance.now() - pv.requestedAt;
      if (m.done) this.previewed.delete(m.id);
      // (The rest comes of one edit at a time, each newer than the last.)
      if (!m.first) for (const id of this.previewed.keys()) if (id < m.id) this.previewed.delete(id);
      if (m.first) {
        this.stats.previewLatencies.push(latencyMs);
        if (this.stats.previewLatencies.length > 200) this.stats.previewLatencies.shift();
        // Latency of the next edit is from that edit on (this one is drawn).
        pv.requestedAt = Infinity;
      }
      this.hooks.onPreview?.({ id: m.id, plan: pv.plan, from: m.from, samples: m.samples, t: m.t, first: m.first, done: m.done, latencyMs });
      return;
    }
    if (m.type === 'band') {
      const r = this.lastResult;
      if (r && m.id === r.id) {
        this.stats.lastBandMs = m.ms;
        this.hooks.onBand?.({ plan: r.plan, k: m.k, legs: m.legs, ms: m.ms, spread: m.spread, done: m.done });
      }
      return;
    }
    if (m.type === 'cut' && !m.first) {
      if (this.cutSince !== null) this.stats.cutLatencies.push(performance.now() - this.cutSince);
      if (this.stats.cutLatencies.length > 200) this.stats.cutLatencies.shift();
      this.stats.lastCutMs = m.ms;
      this.cutSince = null;
      const r = this.lastResult;
      if (r && m.id === r.id) this.hooks.onCut?.(r.plan, m.cut);
      return;
    }
    if (m.type === 'way') {
      const r = this.lastResult;
      if (r && m.id === r.id && m.coast) this.hooks.onWay?.(r.plan, m.burn, m.coast);
      return;
    }
    const f = this.inFlight;
    if (!f || m.id !== f.id) return;
    if (m.type === 'wants') {
      this.fed();
      this.unfeed = this.hooks.feed?.(m.ks, (k, coeffs) => { if (w === this.worker) this.post({ type: 'chunks', chunks: [{ k, coeffs }] }, [coeffs.buffer]); }) ?? null;
      return;
    }
    if (m.type === 'loading') {
      this.hooks.onLoading?.({ left: m.left, total: m.total });
      return;
    }
    if (m.type === 'cut') {
      f.cut = m.cut;
      return;
    }
    if (m.type === 'coast') {
      f.ahead = { k: m.k, coast: m.coast };
      return;
    }
    if (m.type === 'replaying') {
      f.replayingSince = performance.now();
      this.fed();
      if (!f.update) this.hooks.onStatus('running');
      // A newer edit already waits: cancel this run if it is still replaying CANCEL_AFTER_MS from now.
      if (this.queued && !this.live) this.redispatchIn(CANCEL_AFTER_MS + 1);
      return;
    }
    const valid = f.id >= this.validFrom;
    if (m.type === 'result' && m.preview !== null) {
      if (!valid) return;
      // First look at a long flight: show it, keep waiting for the full replay.
      this.hooks.onResult({ plan: f.plan, result: m.result, evaluation: null, samples: m.samples, replayMs: m.ms, latencyMs: performance.now() - f.requestedAt, stale: this.queued !== null, preview: m.preview, ahead: null, cut: f.cut, tracking: m.tracking });
      return;
    }
    this.inFlight = null;
    this.fed();
    if (m.type === 'error') {
      if (valid && !pageLeaving()) this.hooks.onError(m.message);
    } else if (valid) {
      const latencyMs = performance.now() - f.requestedAt;
      this.failures = 0;
      this.stats.runs++;
      if (f.update) this.stats.updates++;
      else this.stats.lastLatencyMs = latencyMs;
      this.stats.lastReplayMs = m.ms;
      this.core.coreRuns++;
      this.core.lastCoreMs = m.ms;
      const list = f.update ? this.stats.updateLatencies : this.stats.latencies;
      list.push(latencyMs);
      if (list.length > 200) list.shift();
      this.lastResult = { id: f.id, plan: f.plan };
      this.hooks.onResult({ plan: f.plan, result: m.result, evaluation: m.evaluation, samples: m.samples, replayMs: m.ms, latencyMs, stale: this.queued !== null, preview: null, ahead: f.ahead, cut: f.cut, tracking: m.tracking });
    }
    if (this.queued) this.dispatch();
    else this.hooks.onStatus('idle');
  }
}
