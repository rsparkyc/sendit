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
 *
 * DRAG PREVIEW (issue #6). While the maneuver gizmo drags a node, each edit is
 * posted as 'preview'. The trajectory before the edited burn does not depend on
 * it, so the core resumes from the last state the latest full replay passed
 * through while coasting before the burn (CoreEngine.previewBegin; the cache key
 * is prefixKey) and flies only what follows, PREVIEW_SLICE_MS of integration at
 * a time, posting each slice so the page draws it at once. Between slices the
 * worker yields: a newer message (the next drag frame) ends the preview and the
 * newest edit starts over from the burn. Slices take exactly the steps of one
 * run, and the resumed flight is bit for bit the full replay's (core/tests/
 * resume.rs). Previews are drawn only, never scored: the full replay after the
 * drag is the one that counts, as before.
 *
 * UNCERTAINTY CONES (issue #165). Every burn is flown with a small execution
 * error (core/src/mission/dispersion.rs). After a full replay, when nothing
 * else waits, the worker flies CONE_SAMPLES fixed draws of each burn's error
 * (the 8 corners of the box of errors it can take, then its centre: issue #179)
 * (CoreEngine.cone: resumed from the replay's snapshot before the burn, so a
 * sample costs only the coast after it), one integrator sample per step and
 * at most CONE_MAX_STEPS steps, up to the next burn, and posts each burn's
 * set as 'cone'. Display only: any newer run or preview stops them.
 */
import { REPLAY_SAMPLE_STRIDE, type MissionDefinition, type MissionPlan } from './mission-layer';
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
type PreviewJob = Job & { burn: number };

let pending: Job | null = null;
/** Fly without burn execution errors (tests only: the 'exact' message). */
let exact = false;
let pendingPreview: PreviewJob | null = null;
/** The cones still to fly for the latest full replay (run id, plan, final time). */
let pendingCone: { id: number; plan: MissionPlan; finalT: number } | null = null;
/**
 * Display samples per burn's cone, and the step budget of each: the 8 corners of the error box (±3.46σ on the
 * cutoff and both pointing axes, the most the error can be), then its centre (core/src/mission/dispersion.rs
 * sample_draws, issue #179). The corners bound every actual error; the centre anchors the inner (±2σ) band.
 */
export const CONE_SAMPLES = 9;
/** The sample that is the error box's centre (sent as the cone's `center`, not among its trajectories). */
const CONE_CENTER = 8;
const CONE_MAX_STEPS = 4000;
/**
 * Display points per integrator step of a cone sample, taken from the step's dense output as the nominal
 * trajectory's are (perStepFor): far out the adaptive steps are long, and one point per step drew the samples
 * as a few straight chords (issue #174). The integration itself is the same at any value.
 */
const CONE_PER_STEP = 16;
/**
 * Display points kept per cone sample. A leg of many parking-orbit revolutions runs to CONE_MAX_STEPS steps, and
 * at CONE_PER_STEP that was 64,000 points a sample, transformed and drawn eight times per burn on the main thread (multi-second stalls);
 * longer samples are thinned evenly to this many (the first and last kept). CONE_SAMPLES × this bounds a burn's
 * cone at under 20,000 points, as the 8 × 2,500 of #175 did.
 */
export const CONE_MAX_POINTS = 2200;

/** Thin a sample (`stride` numbers per point) to at most `max` points, evenly by index, keeping both ends. */
export function thinSamples(x: Float64Array, stride: number, max: number): Float64Array {
  const n = x.length / stride;
  if (n <= max) return x;
  const out = new Float64Array(max * stride);
  for (let i = 0; i < max; i++) {
    const j = i === max - 1 ? n - 1 : Math.floor((i * (n - 1)) / (max - 1));
    out.set(x.subarray(j * stride, (j + 1) * stride), i * stride);
  }
  return out;
}
/** Integration time per preview slice (ms): a slice is drawn as soon as it lands, about one frame's worth. */
const PREVIEW_SLICE_MS = 12;
/** Steps per preview slice, adapted to PREVIEW_SLICE_MS from the last slice's pace. */
let sliceSteps = 40;
/** The plan of the latest full replay in the core (its snapshots are what a preview resumes from), and its final time. */
let lastFull: { plan: MissionPlan; missionId: string; finalT: number } | null = null;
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
    while (pending || pendingPreview || pendingCone) {
      if (pending) {
        const job = pending;
        pending = null;
        await run(job);
      } else if (pendingPreview) {
        const job = pendingPreview;
        pendingPreview = null;
        pendingCone = null; // the plan is being edited: its cones would be stale
        await runPreview(job);
      } else {
        const job = pendingCone!;
        pendingCone = null;
        await runCones(job);
      }
    }
  } finally {
    busy = false;
  }
}

const yieldNow = () => new Promise((r) => setTimeout(r, 0));
/** Yield to the message queue without setTimeout's clamping (a newer edit gets in between preview slices). */
const yieldChannel = new MessageChannel();
const yieldQueue: (() => void)[] = [];
yieldChannel.port1.onmessage = () => yieldQueue.shift()?.();
const yieldFast = () => new Promise<void>((r) => { yieldQueue.push(r); yieldChannel.port2.postMessage(0); });

/**
 * What the flight before burn k depends on: the plan without burn k's own numbers, the burns after it, the
 * separations from its start on and the duration (the gizmo changes burn k's direction and duration, and its
 * start with them: the node is the burn's middle). Two plans with the same key fly the same until burn k.
 */
export function prefixKey(plan: MissionPlan, missionId: string, k: number): string {
  const b = plan.burns[k];
  if (!b) return '';
  const { duration: _d, burns, separations, ...rest } = plan;
  return JSON.stringify({ missionId, rest, burns: burns.slice(0, k), engine: b.engine, stage: b.stage ?? null, frame: b.frame, separations: (separations ?? []).filter((x) => x.time < b.start) });
}

/** Fly a drag preview a slice at a time, or say it cannot (the page then replays in full). */
async function runPreview(job: PreviewJob): Promise<void> {
  const engine = await core;
  if (!(engine instanceof Error)) engine.setExact(exact);
  const base = lastFull;
  const b = job.plan.burns[job.burn];
  const ok = !(engine instanceof Error) && base && b && prefixKey(base.plan, base.missionId, job.burn) === prefixKey(job.plan, job.missionId, job.burn)
    // The base flight ended (impact) before the burn: the edit changes nothing drawn, and the preview would fly on through.
    && base.finalT > base.plan.epoch + Math.min(b.start, base.plan.burns[job.burn]?.start ?? -Infinity);
  if (!ok) {
    post({ type: 'preview-unavailable', id: job.id });
    return;
  }
  try {
    const from = (engine as CoreEngine).previewBegin(job.plan, job.burn, fullPerStep(job.plan));
    if (from === null) {
      post({ type: 'preview-unavailable', id: job.id });
      return;
    }
    let first = true;
    for (;;) {
      const a = performance.now();
      const r = (engine as CoreEngine).previewStep(sliceSteps);
      if (!r) return;
      const ms = performance.now() - a;
      if (ms > 0.5) sliceSteps = Math.max(4, Math.min(5000, Math.round((sliceSteps * PREVIEW_SLICE_MS) / ms)));
      else sliceSteps = Math.min(5000, sliceSteps * 2);
      post({ type: 'preview', id: job.id, from, samples: r.samples, t: r.t, first, done: r.done, ms }, [r.samples.buffer]);
      first = false;
      if (r.done) return;
      await yieldFast();
      if (pending || pendingPreview) return; // the newest edit wins
    }
  } catch (e) {
    // A preview is only a drawing: say so and let the full replay (which reports core failures) take over.
    console.warn('sendit preview:', e instanceof Error ? e.message : e);
    post({ type: 'preview-unavailable', id: job.id });
  }
}

/** The next burn's start or the flight's end, the end of burn k's cone (absolute s). */
export function coneEnd(plan: MissionPlan, k: number, finalT: number): number {
  const next = plan.burns[k + 1];
  return Math.min(finalT, next ? plan.epoch + next.start : plan.epoch + plan.duration);
}

/** Fly the cones of the latest full replay, burn by burn, until something newer arrives. */
async function runCones(job: { id: number; plan: MissionPlan; finalT: number }): Promise<void> {
  const engine = await core;
  if (engine instanceof Error || lastFull?.plan !== job.plan) return;
  const { plan } = job;
  try {
    for (let k = 0; k < plan.burns.length; k++) {
      if (plan.epoch + plan.burns[k].start >= job.finalT) break;
      const tStop = coneEnd(plan, k, job.finalT);
      const trajectories: Float64Array[] = [];
      let center: Float64Array | null = null;
      for (let s = 0; s < CONE_SAMPLES; s++) {
        const x = engine.cone(plan, k, s, tStop, CONE_MAX_STEPS, CONE_PER_STEP);
        if (x && x.length) {
          const y = thinSamples(x, REPLAY_SAMPLE_STRIDE, CONE_MAX_POINTS);
          if (s === CONE_CENTER) center = y;
          else trajectories.push(y);
        }
        await yieldFast();
        if (pending || pendingPreview) return;
      }
      const buffers = trajectories.map((x) => x.buffer);
      if (center) buffers.push(center.buffer);
      post({ type: 'cone', id: job.id, burn: k, trajectories, center }, buffers);
    }
  } catch (e) {
    console.warn('sendit cone:', e instanceof Error ? e.message : e);
  }
}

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
  engine.setExact(exact);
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
    lastFull = null; // a cut replay's snapshots end at the cut
    post({ type: 'result', id: job.id, result: r.result, evaluation: null, samples: r.samples, ms: performance.now() - a, preview: pv.cut }, [r.samples.buffer]);
    await yieldNow();
    if (pending) return;
  }
  const a = performance.now();
  const r = engine.replayFull(plan, job.missionId, def, fullPerStep(plan));
  const ms = performance.now() - a;
  lastFull = { plan, missionId: job.missionId, finalT: r.result.finalT };
  last = { ms, steps: r.result.steps, duration: plan.duration };
  post({ type: 'result', id: job.id, result: r.result, evaluation: r.evaluation, samples: r.samples, ms, preview: null }, [r.samples.buffer]);
  evictCore(engine, ks);
  pendingCone = { id: job.id, plan, finalT: r.result.finalT };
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
  } else if (m.type === 'exact') {
    exact = m.on;
  } else if (m.type === 'preview') {
    pendingPreview = { id: m.id, plan: m.plan, missionId: m.missionId, burn: m.burn };
    void pump();
  }
};

void core.then((e) => { if (!(e instanceof Error)) post({ type: 'ready' }); });
