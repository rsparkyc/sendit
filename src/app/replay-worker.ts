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
 * AHEAD OF THE CURSOR (issue #203; ahead.ts). Every burn is flown with a small execution error
 * (core/src/mission/dispersion.rs). The map must not show the errors of burns still ahead of the time cursor, so
 * a run flies the plan twice: first the planned flight (burns with k and later exactly as commanded) with the
 * coast that has none of them, posted at once as 'planned' for the map; then the scored flight ('result'). When
 * nothing else waits, the band around the planned path: first 8 flights over the first leg (the corners of that
 * burn's own error box), then, with more burns ahead, 16 or 32 flights that draw an error for every one of them
 * (bandRuns). Flights resume from the planned replay's snapshot before burn k, so a sample costs only what
 * follows it; each leg keeps its 8 outermost, and only those are posted ('band'). Any newer message stops them.
 * The cursor passing a burn ('ahead') re-flies these, not the scored flight.
 */
import { REPLAY_SAMPLE_STRIDE, type MissionDefinition, type MissionPlan } from './mission-layer';
import { missionById } from './missions';
import { CHECKPOINT_ASSET_URL, Ephemeris } from './physics';
import type { FromReplay, ToReplay } from './protocol';
import { CoreEngine } from './core-engine';
import { BAND_RAILS, bandRuns, cutSamples, legPoints, legsFrom, outerRails, prefixKey, type BandLeg } from './ahead';

declare const self: DedicatedWorkerGlobalScope;

/** Chunk layout only (index and span); this worker evaluates nothing. */
const layout = new Ephemeris();

function post(m: FromReplay, transfer: Transferable[] = []): void {
  self.postMessage(m, transfer);
}

type Job = { id: number; plan: MissionPlan; missionId: string; k: number };
type PreviewJob = Job & { burn: number };

let pending: Job | null = null;
/** Fly without burn execution errors (tests only: the 'exact' message). */
let exact = false;
let pendingPreview: PreviewJob | null = null;
/** The cursor passed a burn of the latest full replay's plan: fly what is ahead again, from burn k on. */
let pendingAhead: { id: number; k: number } | null = null;
/** The band still to fly (run id, plan, burns flown, the planned flight's samples and points per step). */
let pendingBand: { id: number; plan: MissionPlan; k: number; finalT: number; center: Float64Array } | null = null;
/**
 * Display points per integrator step of a coast or a band sample, taken from the step's dense output: far out the
 * adaptive steps are long, and one point per step drew the samples as a few straight chords (issue #174). Thinned to
 * no fewer than AHEAD_PER_STEP / AHEAD_MAX_SKIP per step to fit their point budgets (CLAUDE.md, cap display data).
 */
const AHEAD_PER_STEP = 16;
const AHEAD_MAX_SKIP = 8;
/** Points and steps of the coast with no further burns: about 130 revolutions of a low orbit, or years between planets. */
const COAST_POINTS = 4400;
/** Integrator steps of a whole band; a flight of it ends at its share. A low-orbit revolution takes about 16. */
const BAND_STEPS = 160_000;
/** Integration time per preview slice (ms): a slice is drawn as soon as it lands, about one frame's worth. */
const PREVIEW_SLICE_MS = 12;
/** Steps per preview slice, adapted to PREVIEW_SLICE_MS from the last slice's pace. */
let sliceSteps = 40;
/** The latest full replay in the core (its snapshots are what a preview resumes from): its plan, the burns it flew with their errors, its final time. */
let lastFull: { id: number; plan: MissionPlan; missionId: string; finalT: number; k: number } | null = null;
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
    while (pending || pendingPreview || pendingAhead || pendingBand) {
      if (pending) {
        const job = pending;
        pending = null;
        await run(job);
      } else if (pendingPreview) {
        const job = pendingPreview;
        pendingPreview = null;
        pendingAhead = pendingBand = null; // the plan is being edited: they would be stale
        await runPreview(job);
      } else if (pendingAhead) {
        const job = pendingAhead;
        pendingAhead = pendingBand = null;
        await runAhead(job);
      } else {
        const job = pendingBand!;
        pendingBand = null;
        await runBand(job);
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

/** The errors to fly: the first k burns' (all of them for null), or none in the tests' exact mode. */
function flyFrom(engine: CoreEngine, k: number | null): void {
  engine.setExactFrom(exact ? 0 : k);
}

/** Fly a drag preview a slice at a time, or say it cannot (the page then replays in full). */
async function runPreview(job: PreviewJob): Promise<void> {
  const engine = await core;
  if (!(engine instanceof Error)) flyFrom(engine, job.k);
  const base = lastFull;
  const b = job.plan.burns[job.burn];
  const ok = !(engine instanceof Error) && base && b
    // The snapshots before the burn are this preview's flight: the same burns before it were flown with their errors.
    && (base.k === job.k || job.burn <= Math.min(base.k, job.k)) && prefixKey(base.plan, base.missionId, job.burn) === prefixKey(job.plan, job.missionId, job.burn)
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

/** The planned flight (burns from k on as commanded) and the coast with none of them: posted as 'planned'. Nothing when every burn is flown. */
function flyPlanned(engine: CoreEngine, job: Job, def: MissionDefinition | null): void {
  const a = performance.now();
  flyFrom(engine, job.k);
  const r = engine.replayFull(job.plan, job.missionId, def, fullPerStep(job.plan));
  lastFull = { id: job.id, plan: job.plan, missionId: job.missionId, finalT: r.result.finalT, k: job.k };
  if (job.k >= job.plan.burns.length) return;
  const { plan, k } = job;
  const end = plan.epoch + plan.duration;
  const x = r.result.outcome === 'invalid-plan' ? null : engine.coast(plan, k, end, (COAST_POINTS * AHEAD_MAX_SKIP) / AHEAD_PER_STEP, AHEAD_PER_STEP);
  const coast = x && x.length ? cutSamples(x, -Infinity, Infinity, COAST_POINTS, AHEAD_MAX_SKIP) : null;
  pendingBand = { id: job.id, plan, k, finalT: r.result.finalT, center: r.samples.slice() };
  post({ type: 'planned', id: job.id, k, result: r.result, samples: r.samples, coast, ms: performance.now() - a }, coast ? [r.samples.buffer, coast.buffer] : [r.samples.buffer]);
}

/** The cursor passed a burn: the planned flight and coast from there, for the plan of the latest full replay. */
async function runAhead(job: { id: number; k: number }): Promise<void> {
  const engine = await core;
  if (engine instanceof Error || !lastFull || lastFull.id !== job.id) return;
  const { plan, missionId } = lastFull;
  try {
    flyPlanned(engine, { id: job.id, plan, missionId, k: job.k }, missionById(missionId)?.def ?? null);
  } catch (e) {
    console.warn('sendit ahead:', e instanceof Error ? e.message : e);
  }
}

/** Fly the error band around the latest planned flight until something newer arrives (see the header). */
async function runBand(job: NonNullable<typeof pendingBand>): Promise<void> {
  const engine = await core;
  if (engine instanceof Error || lastFull?.plan !== job.plan || lastFull.k !== job.k) return;
  const { plan, k, center } = job;
  const legs = legsFrom(plan, k, job.finalT);
  if (!legs.length) return;
  const max = legPoints(legs.length);
  const a = performance.now();
  const S = REPLAY_SAMPLE_STRIDE;
  /** Where the kept points of a stretch from t0 run out at the planned flight's step sizes (it has `per` samples a step). */
  const per = fullPerStep(plan);
  const keptEnd = (t0: number, t1: number) => {
    let i = 0;
    while (i * S < center.length && center[i * S] < t0) i++;
    const j = (i + Math.ceil((1.2 * max * AHEAD_MAX_SKIP * per) / AHEAD_PER_STEP)) * S;
    return j < center.length ? Math.min(t1, center[j]) : t1;
  };
  /** `runs` flights to tStop, cut to legs `from` on; null when something newer arrived. */
  const fly = async (runs: number, from: number, to: number, tStop: number): Promise<Float64Array[][] | null> => {
    const out: Float64Array[][] = legs.slice(from, to).map(() => []);
    for (let r = 0; r < runs; r++) {
      const x = engine.cone(plan, k, r, tStop, Math.floor(BAND_STEPS / runs), AHEAD_PER_STEP, runs);
      if (x) out.forEach((o, i) => o.push(cutSamples(x, legs[from + i].t0, legs[from + i].t1, max, AHEAD_MAX_SKIP)));
      await yieldFast();
      if (pending || pendingPreview || pendingAhead) return null;
    }
    return out;
  };
  const done: BandLeg[] = [];
  const send = (runs: number) => post({ type: 'band', id: job.id, k, legs: done, runs, ms: performance.now() - a });
  try {
    const first = await fly(8, 0, 1, keptEnd(legs[0].t0, legs[0].t1));
    if (!first) return;
    if (first[0].length === 8 && first[0].every((x) => x.length)) done.push({ ...legs[0], rails: first[0], box: true });
    send(8);
    if (legs.length === 1) return;
    const runs = bandRuns(plan.burns.length - k);
    const last = legs[legs.length - 1];
    const rest = await fly(runs, 1, legs.length, keptEnd(last.t0, last.t1));
    if (!rest) return;
    rest.forEach((flights, i) => {
      const leg = legs[i + 1];
      const rails = outerRails(flights, cutSamples(center, leg.t0, leg.t1, Infinity, 1), BAND_RAILS).map((j) => flights[j]);
      if (rails.length > 1) done.push({ ...leg, rails, box: false });
    });
    send(runs);
  } catch (e) {
    console.warn('sendit band:', e instanceof Error ? e.message : e);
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
    flyFrom(engine, job.k);
    const r = engine.replayFull({ ...plan, duration: pv.cut }, job.missionId, def, pv.perStep);
    lastFull = null; // a cut replay's snapshots end at the cut
    post({ type: 'result', id: job.id, result: r.result, evaluation: null, samples: r.samples, ms: performance.now() - a, preview: pv.cut }, [r.samples.buffer]);
    await yieldNow();
    if (pending) return;
  }
  // What the map draws first (the planned flight); then the flight that is scored, every burn with its error.
  pendingBand = null;
  const ahead = job.k < plan.burns.length;
  if (ahead) {
    flyPlanned(engine, job, def);
    await yieldNow();
    if (pending) return;
  }
  const a = performance.now();
  // The planned flight's snapshots stay: what is ahead and drag previews resume from them.
  engine.holdSnapshots(ahead);
  flyFrom(engine, null);
  const r = engine.replayFull(plan, job.missionId, def, fullPerStep(plan));
  engine.holdSnapshots(false);
  const ms = performance.now() - a;
  if (!ahead) lastFull = { id: job.id, plan, missionId: job.missionId, finalT: r.result.finalT, k: job.k };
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
    pending = { id: m.id, plan: m.plan, missionId: m.missionId, k: m.k };
    pendingAhead = null;
    void pump();
  } else if (m.type === 'ahead') {
    pendingAhead = { id: m.id, k: m.k };
    void pump();
  } else if (m.type === 'exact') {
    exact = m.on;
  } else if (m.type === 'preview') {
    pendingPreview = { id: m.id, plan: m.plan, missionId: m.missionId, burn: m.burn, k: m.k };
    void pump();
  }
};

void core.then((e) => { if (!(e instanceof Error)) post({ type: 'ready' }); });
