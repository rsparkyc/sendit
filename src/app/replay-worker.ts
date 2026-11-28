/// <reference lib="webworker" />
/**
 * Replay worker: flies the current plan with the mission layer's `replay`
 * (the scoring path) and returns the result, the objective evaluation and
 * trajectory samples taken from inside that same replay.
 *
 * Ephemeris: the real ChebyshevEphemeris with the checkpoint asset, so a
 * flight's span costs one chunk build per 128 days wherever it is; chunks it
 * builds are posted to the main thread for drawing. A fresh worker (after a
 * cancel by termination) is seeded with the chunks the main thread holds.
 *
 * Runs are processed newest-first: if several requests queued while one was
 * running, only the latest is flown.
 *
 * PREVIEW THEN REFINE. When the previous full replay took longer than
 * PREVIEW_ABOVE_MS, the plan is first replayed for a shortened duration: the
 * SAME replay with the same initial state, burns and tolerance, so its
 * trajectory is exactly the first part of the full flight (the integrator
 * takes the same steps up to the cut), sized to take about PREVIEW_MS. It is
 * posted as a preview (shown as such, not scored), then the full replay runs
 * unless a newer edit has arrived meanwhile.
 *
 * Sampling density adapts to the last run's step count so a long low-orbit
 * flight does not ship tens of thousands of points to draw.
 *
 * RUST CORE (feature flag core-flag.ts, shadow by default in production; the page compiles the module once and posts
 * it here; it is never fetched when off):
 *  - 'shadow': after posting a full TypeScript result, the worker flies the
 *    same plan in the core (with the chunks the TypeScript built) once it has
 *    been idle for SHADOW_IDLE_MS (only the newest plan), and posts a
 *    'core-parity' comparison of the whole ReplayResult, Evaluation and every
 *    sample. The posted result is always the TypeScript's.
 *  - 'on': the core builds the chunks (posted to the main thread as before),
 *    flies the preview and the full replay and evaluates the mission; its
 *    result is posted (engine 'core') and the TypeScript replay does not run.
 *    The core keeps at most CORE_MAX_CHUNKS chunks (least recently used
 *    outside the current flight are evicted; they rebuild bit-identically).
 *    Any failure (module fetch or compile, engine creation, a trap or throw
 *    in a run) posts 'core-error' with fallback, disables the core for the
 *    rest of this worker's life, and the run is flown in TypeScript.
 */
import { evaluateMission, makeWorld, replayWithSamples, type MissionDefinition, type MissionPlan } from './mission-layer';
import { missionById } from './missions';
import { BODY_DATA, ReplayEphemeris } from './physics';
import type { FromReplay, ToReplay } from './protocol';
import { replayOptions } from './replay-options';
import { compareFull, CoreEngine } from './core-engine';
import type { CoreMode } from './core-flag';
import { CHECKPOINT_ASSET_URL } from '../physics/checkpoint-asset';

declare const self: DedicatedWorkerGlobalScope;

const eph = new ReplayEphemeris();
const world = makeWorld(eph.physics, BODY_DATA);
/** The checkpoint asset's bytes (also handed to the core in 'on' mode). */
let assetBytes: Uint8Array | null = null;
const ready = fetch(CHECKPOINT_ASSET_URL)
  .then(async (res) => {
    if (!res.ok) throw new Error(`checkpoint asset: HTTP ${res.status}`);
    assetBytes = new Uint8Array(await res.arrayBuffer());
    eph.installCheckpoints(assetBytes);
  })
  .catch((e) => {
    // Still correct without the asset, only slower (chunks integrate from J2000).
    console.warn('replay worker: checkpoint asset unavailable:', e);
  });

function post(m: FromReplay, transfer: Transferable[] = []): void {
  self.postMessage(m, transfer);
}

type Job = { id: number; plan: MissionPlan; missionId: string };

let pending: Job | null = null;
let busy = false;
const PREVIEW_ABOVE_MS = 60;
const PREVIEW_MS = 25;
const TARGET_SAMPLES = 12000;
/** Chunks the core keeps in 'on' mode (each ~1 MB: 128 days of every body). */
const CORE_MAX_CHUNKS = 24;
let last = { ms: 0, steps: 0, duration: 1 };

function perStepFor(steps: number): number {
  return Math.max(2, Math.min(12, Math.round(TARGET_SAMPLES / Math.max(1, steps))));
}

async function pump(): Promise<void> {
  if (busy) return;
  busy = true;
  try {
    await ready;
    while (pending) {
      const job = pending;
      pending = null;
      await run(job);
    }
  } finally {
    busy = false;
  }
}

const yieldNow = () => new Promise((r) => setTimeout(r, 0));

/** The flight's chunk span, or null if the plan's times are not usable. */
function span(plan: MissionPlan): [number, number] | null {
  if (!(Number.isFinite(plan.epoch) && Number.isFinite(plan.duration) && plan.duration > 0 && plan.duration < 50 * 365.25 * 86400)) return null;
  return [eph.chunkIndex(plan.epoch - 3600), eph.chunkIndex(plan.epoch + plan.duration + 3600)];
}

/** The preview's cut (mission time, s), or null for no preview. */
function previewCut(plan: MissionPlan): { cut: number; perStep: number } | null {
  // Expected cost from the last run, scaled by duration.
  const expect = last.ms * (plan.duration / last.duration);
  if (!(expect > PREVIEW_ABOVE_MS)) return null;
  const frac = PREVIEW_MS / expect;
  const start = plan.start.kind === 'launch' ? (plan.start.params[3] ?? 540) : 0;
  const cut = Math.max(start + 3600, plan.duration * frac);
  return cut < plan.duration * 0.8 ? { cut, perStep: perStepFor(last.steps * frac) } : null;
}

function fullPerStep(plan: MissionPlan): number {
  const steps = last.steps * (plan.duration / last.duration);
  return last.steps ? perStepFor(steps) : 12;
}

async function run(job: Job): Promise<void> {
  const def = missionById(job.missionId)?.def ?? null;
  if (coreMode === 'on') {
    const engine = await core;
    if (engine) {
      try {
        await runCore(job, def, engine);
        return;
      } catch (e) {
        // Fall back for good: a trapped instance may be in any state.
        core = Promise.resolve(null);
        post({ type: 'core-error', message: `core run failed, flying it in TypeScript: ${e instanceof Error ? e.message : String(e)}`, fallback: true });
        if (pending) return; // superseded meanwhile
      }
    }
  }
  await runTs(job, def);
}

async function runTs(job: Job, def: MissionDefinition | null): Promise<void> {
  try {
    const { plan } = job;
    const t0 = performance.now();
    // Chunks for the flight span, one at a time so newer requests can supersede this one.
    const ks = span(plan);
    if (ks) {
      for (let k = ks[0]; k <= ks[1]; k++) {
        if (eph.has(k)) continue;
        const sp = eph.physics.layout.chunkSpan;
        const built = eph.ensure(eph.physics.t0 + k * sp, eph.physics.t0 + k * sp);
        for (const b of built) {
          const c = eph.copy(b)!;
          post({ type: 'chunk', k: b, coeffs: c }, [c.buffer]);
        }
        await yieldNow();
        if (pending) return; // superseded
      }
    }
    post({ type: 'replaying', id: job.id, chunkMs: performance.now() - t0 });
    const opts = replayOptions(def);
    const pv = previewCut(plan);
    if (pv) {
      const r = replayWithSamples({ ...plan, duration: pv.cut }, world, opts, pv.perStep);
      post({ type: 'result', id: job.id, result: r.result, evaluation: null, samples: r.samples, ms: r.ms, preview: pv.cut, engine: 'typescript' }, [r.samples.buffer]);
      await yieldNow();
      if (pending) return; // superseded: never fly the stale full plan
    }
    const perStep = fullPerStep(plan);
    const r = replayWithSamples(plan, world, opts, perStep);
    last = { ms: r.ms, steps: r.result.steps, duration: plan.duration };
    const evaluation = evaluateMission(def, r.result, world, plan.epoch, plan);
    const shadow = coreMode === 'shadow' ? { result: r.result, evaluation, samples: r.samples.slice() } : null;
    post({ type: 'result', id: job.id, result: r.result, evaluation, samples: r.samples, ms: r.ms, preview: null, engine: 'typescript' }, [r.samples.buffer]);
    if (shadow) {
      // Compared later, when the player has stopped editing (a newer replay replaces this one).
      shadowNext = { job, def, ts: shadow, tsMs: r.ms, perStep };
      scheduleShadow();
    }
  } catch (e) {
    post({ type: 'error', id: job.id, message: e instanceof Error ? `${e.message}\n${e.stack ?? ''}` : String(e) });
  }
}

/** Chunk use order in the core ('on' mode), for eviction: most recent last. */
const coreUse = new Map<number, number>();
let useTick = 0;

/** 'on' mode: chunks, preview, full replay and evaluation in the core. Throws on any core failure. */
async function runCore(job: Job, def: MissionDefinition | null, engine: CoreEngine): Promise<void> {
  const { plan } = job;
  const t0 = performance.now();
  const ks = span(plan);
  if (ks) {
    for (let k = ks[0]; k <= ks[1]; k++) {
      coreUse.set(k, ++useTick);
      if (engine.has(k)) continue;
      // A chunk the main thread seeded this worker with (or the TypeScript built before a fallback).
      const seeded = eph.physics.getChunk(k);
      if (seeded) {
        engine.addChunk(k, seeded);
        continue;
      }
      const before = new Set(chunksPosted);
      for (const b of engine.ensureChunk(k)) {
        if (before.has(b) || eph.has(b)) continue;
        const c = engine.chunk(b);
        if (!c) continue;
        chunksPosted.add(b);
        post({ type: 'chunk', k: b, coeffs: c }, [c.buffer]);
      }
      await yieldNow();
      if (pending) return; // superseded
    }
  }
  post({ type: 'replaying', id: job.id, chunkMs: performance.now() - t0 });
  const pv = previewCut(plan);
  if (pv) {
    const a = performance.now();
    const r = engine.replayFull({ ...plan, duration: pv.cut }, job.missionId, def, pv.perStep);
    post({ type: 'result', id: job.id, result: r.result, evaluation: null, samples: r.samples, ms: performance.now() - a, preview: pv.cut, engine: 'core' }, [r.samples.buffer]);
    await yieldNow();
    if (pending) return;
  }
  const a = performance.now();
  const r = engine.replayFull(plan, job.missionId, def, fullPerStep(plan));
  const ms = performance.now() - a;
  last = { ms, steps: r.result.steps, duration: plan.duration };
  post({ type: 'result', id: job.id, result: r.result, evaluation: r.evaluation, samples: r.samples, ms, preview: null, engine: 'core' }, [r.samples.buffer]);
  evictCore(engine, ks);
}

/** Chunks this worker has posted to the main thread (the core built them). */
const chunksPosted = new Set<number>();

function evictCore(engine: CoreEngine, keep: [number, number] | null): void {
  const held = [...coreUse.keys()].filter((k) => engine.has(k));
  if (held.length <= CORE_MAX_CHUNKS) return;
  const drop = held.filter((k) => !keep || k < keep[0] || k > keep[1]).sort((x, y) => coreUse.get(x)! - coreUse.get(y)!);
  for (const k of drop.slice(0, held.length - CORE_MAX_CHUNKS)) {
    engine.evict(k);
    coreUse.delete(k);
  }
}

let coreMode: CoreMode = 'off';
let core: Promise<CoreEngine | null> | null = null;
/** Settles the pending 'core' promise when the page posts the compiled module. */
let moduleArrived: { res: (m: WebAssembly.Module) => void; rej: (e: Error) => void } | null = null;

/**
 * Shadow mode: the newest full TypeScript replay not yet compared. It is flown in the core only once the
 * worker has had no run for SHADOW_IDLE_MS, so the comparison never delays a replay the player is waiting
 * for (dragging a node replays many plans; only the one the player settles on is compared).
 */
const SHADOW_IDLE_MS = 400;
type ShadowJob = { job: Job; def: MissionDefinition | null; ts: Parameters<typeof compareFull>[0]; tsMs: number; perStep: number };
let shadowNext: ShadowJob | null = null;
let shadowTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleShadow(): void {
  if (shadowTimer !== null) clearTimeout(shadowTimer);
  shadowTimer = setTimeout(() => {
    shadowTimer = null;
    void shadowRun();
  }, SHADOW_IDLE_MS);
}

/** Fly the waiting plan in the Rust core and compare with the TypeScript's replay (shadow mode). */
async function shadowRun(): Promise<void> {
  if (busy || pending) return scheduleShadow();
  const s = shadowNext;
  shadowNext = null;
  if (!s) return;
  const engine = await core;
  if (!engine) return;
  if (busy || pending) {
    // A run started while the module was loading: try again when it is idle (unless a newer replay replaced this one).
    shadowNext ??= s;
    return scheduleShadow();
  }
  const { job, def, ts, tsMs, perStep } = s;
  try {
    // The chunks the TypeScript replay used (bit-identical to the core's own builds, and already paid for).
    for (const k of eph.physics.builtChunks()) if (!engine.has(k)) engine.addChunk(k, eph.physics.getChunk(k)!);
    const t0 = performance.now();
    const c = engine.replayFull(job.plan, job.missionId, def, perStep);
    const coreMs = performance.now() - t0;
    post({ type: 'core-parity', id: job.id, mismatch: compareFull(ts, c), tsMs, coreMs, samples: c.samples.length / 8, missionId: job.missionId, digest: ts.result.digest });
  } catch (e) {
    core = Promise.resolve(null);
    post({ type: 'core-error', message: e instanceof Error ? e.message : String(e), fallback: false, missionId: job.missionId, digest: ts.result.digest });
  }
}

self.onmessage = (ev: MessageEvent<ToReplay>) => {
  const m = ev.data;
  if (m.type === 'core') {
    coreMode = m.mode;
    if (m.mode === 'off') {
      core = null;
      return;
    }
    // The page compiles the module once and posts it ('core-module'); until then runs wait on this.
    const mode = m.mode;
    core = new Promise<WebAssembly.Module>((res, rej) => { moduleArrived = { res, rej }; })
      .then(async (mod) => {
        // 'on' builds its own chunks from the checkpoint asset; shadow is handed the TypeScript's.
        if (mode === 'on') await ready;
        return CoreEngine.create(mod, mode === 'on' ? assetBytes : null);
      })
      .catch((e) => {
        post({ type: 'core-error', message: `core module did not load: ${e instanceof Error ? e.message : String(e)}`, fallback: mode === 'on' });
        return null;
      });
  } else if (m.type === 'core-module') {
    if (m.module) moduleArrived?.res(m.module);
    else moduleArrived?.rej(new Error(m.error ?? 'no module'));
    moduleArrived = null;
  } else if (m.type === 'chunks') {
    for (const c of m.chunks) eph.add(c.k, c.coeffs);
  } else if (m.type === 'run') {
    pending = { id: m.id, plan: m.plan, missionId: m.missionId };
    void pump();
  }
};

void ready.then(() => post({ type: 'ready' }));
