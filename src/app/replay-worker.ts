/// <reference lib="webworker" />
/**
 * Replay worker: flies the current plan in the Rust core (WebAssembly,
 * CoreEngine.replayFull: the scoring replay and the objective evaluation) and
 * returns its result with trajectory samples taken from inside that replay.
 *
 * The page compiles the module once and posts it ('core-module'). The core
 * builds the flight's ephemeris chunks from the checkpoint asset; chunks it
 * builds are posted to the main thread for drawing. A fresh worker (after a
 * cancel by termination) is seeded with the chunks the main thread holds. The
 * core keeps at most CORE_MAX_CHUNKS chunks (least recently used outside the
 * current flight are evicted; they rebuild bit-identically).
 *
 * If the module or the asset does not load, or the core fails in a run, the
 * worker posts 'core-error' (the page shows it to the player) and answers every
 * run with an error: there is no other engine.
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
 */
import type { MissionDefinition, MissionPlan } from './mission-layer';
import { missionById } from './missions';
import { CHECKPOINT_ASSET_URL, Ephemeris } from './physics';
import type { FromReplay, ToReplay } from './protocol';
import { CoreEngine } from './core-engine';

declare const self: DedicatedWorkerGlobalScope;

/** Chunk layout only (index and span); this worker evaluates nothing. */
const layout = new Ephemeris();

function post(m: FromReplay, transfer: Transferable[] = []): void {
  self.postMessage(m, transfer);
}

type Job = { id: number; plan: MissionPlan; missionId: string };

let pending: Job | null = null;
let busy = false;
const PREVIEW_ABOVE_MS = 60;
const PREVIEW_MS = 25;
const TARGET_SAMPLES = 12000;
/** Chunks the core keeps (each ~1.6 MB: 128 days of every body). */
const CORE_MAX_CHUNKS = 24;
let last = { ms: 0, steps: 0, duration: 1 };

function perStepFor(steps: number): number {
  return Math.max(2, Math.min(12, Math.round(TARGET_SAMPLES / Math.max(1, steps))));
}

async function pump(): Promise<void> {
  if (busy) return;
  busy = true;
  try {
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
  return [layout.chunkIndex(plan.epoch - 3600), layout.chunkIndex(plan.epoch + plan.duration + 3600)];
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
  const engine = await core;
  if (engine instanceof Error) {
    post({ type: 'error', id: job.id, message: engine.message });
    return;
  }
  try {
    await runCore(job, def, engine);
  } catch (e) {
    // A trapped instance may be in any state: no more runs in it.
    const message = `the physics engine (Rust core) failed: ${e instanceof Error ? e.message : String(e)}`;
    core = Promise.resolve(new Error(message));
    post({ type: 'core-error', message, missionId: job.missionId });
    post({ type: 'error', id: job.id, message });
  }
}

/** Chunk use order in the core, for eviction: most recent last. */
const coreUse = new Map<number, number>();
let useTick = 0;

/** Chunks, preview, full replay and evaluation in the core. Throws on any core failure. */
async function runCore(job: Job, def: MissionDefinition | null, engine: CoreEngine): Promise<void> {
  const { plan } = job;
  const t0 = performance.now();
  const ks = span(plan);
  if (ks) {
    for (let k = ks[0]; k <= ks[1]; k++) {
      coreUse.set(k, ++useTick);
      if (engine.has(k)) continue;
      // A chunk the main thread seeded this worker with.
      const seeded = seeds.get(k);
      if (seeded) {
        engine.addChunk(k, seeded);
        seeds.delete(k);
        continue;
      }
      const before = new Set(chunksPosted);
      for (const b of engine.ensureChunk(k)) {
        if (before.has(b)) continue;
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
    post({ type: 'result', id: job.id, result: r.result, evaluation: null, samples: r.samples, ms: performance.now() - a, preview: pv.cut }, [r.samples.buffer]);
    await yieldNow();
    if (pending) return;
  }
  const a = performance.now();
  const r = engine.replayFull(plan, job.missionId, def, fullPerStep(plan));
  const ms = performance.now() - a;
  last = { ms, steps: r.result.steps, duration: plan.duration };
  post({ type: 'result', id: job.id, result: r.result, evaluation: r.evaluation, samples: r.samples, ms, preview: null }, [r.samples.buffer]);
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

/** Chunks the main thread seeded this worker with, until the core takes them. */
const seeds = new Map<number, Float64Array>();

let moduleArrived: { res: (m: WebAssembly.Module) => void; rej: (e: Error) => void } | null = null;
const moduleReady = new Promise<WebAssembly.Module>((res, rej) => { moduleArrived = { res, rej }; });
const asset = fetch(CHECKPOINT_ASSET_URL).then(async (res) => {
  if (!res.ok) throw new Error(`checkpoint asset: HTTP ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
});
/** The engine, or why there is none (the page shows it; every run answers with it). */
let core: Promise<CoreEngine | Error> = Promise.all([moduleReady, asset])
  .then(([mod, bytes]) => CoreEngine.create(mod, bytes))
  .catch((e: unknown) => {
    const message = `the physics engine (Rust core) did not load: ${e instanceof Error ? e.message : String(e)}`;
    post({ type: 'core-error', message });
    return new Error(message);
  });

self.onmessage = (ev: MessageEvent<ToReplay>) => {
  const m = ev.data;
  if (m.type === 'core-module') {
    if (m.module) moduleArrived?.res(m.module);
    else moduleArrived?.rej(new Error(m.error ?? 'no module'));
    moduleArrived = null;
  } else if (m.type === 'chunks') {
    for (const c of m.chunks) seeds.set(c.k, c.coeffs);
  } else if (m.type === 'run') {
    pending = { id: m.id, plan: m.plan, missionId: m.missionId };
    void pump();
  }
};

void core.then((e) => { if (!(e instanceof Error)) post({ type: 'ready' }); });
