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
 * If the module or the asset does not load, the worker posts 'core-error' (the
 * page shows it to the player) and answers every run with an error: there is no
 * other engine. If the core stops in a run, preview or band (core-trap.ts), only
 * that one fails: a new instance flies what comes next (`heal`).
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
 * The points sent to draw a flight go where it turns (DRAWN; core/src/mission/sampling.rs): some 110 a revolution
 * in a low orbit, a flyby or a capture, and as many for a whole orbit about the Sun. A flight of very many revolutions
 * gets fewer for each (some 27 at least), so that it does not ship hundreds of thousands.
 *
 * DRAG PREVIEW (issue #6). While the maneuver gizmo drags a node, each edit is
 * posted as 'preview'. The trajectory before the edited burn does not depend on
 * it, so the core resumes from the last state the latest full replay passed
 * through while coasting before the burn (CoreEngine.previewBegin; the cache key
 * is prefixKey) and flies only what follows, a few ms of integration at a time,
 * posting each slice. Between slices the worker yields: the newest edit's first
 * revolutions come before the rest of an earlier one's (runPreview). Slices take exactly the steps of one
 * run, and the resumed flight is bit for bit the full replay's (core/tests/
 * resume.rs). Previews are drawn only, never scored: the full replay after the
 * drag is the one that counts, as before.
 *
 * AHEAD OF NOW (issues #203, #205; ahead.ts). One replay is the whole picture: the burns flown so far have the errors
 * tracking makes out at the clock's time, the burns ahead fly exactly as commanded, since nobody knows their errors.
 * With burns left to fire, the coast that has none of them is posted just before the result ('coast'). When nothing
 * else waits, the band around the planned path: first 8 flights over the first leg (the corners of that burn's own
 * error box), then, with more burns ahead, 16 or 32 flights that draw an error for every one of them (bandRuns).
 * Flights resume from the replay's snapshot before the next burn, so a sample costs only what follows it; each leg
 * keeps its 8 outermost, and only those are posted ('band'). Any newer message stops them.
 *
 * WHILE A BURN FIRES (issue #216; cut.ts) a run's results are preceded by the coast if the engine shut down now ('cut'), and
 * the page asks for it again as the clock runs; that is answered between two flights of whatever else is being flown.
 *
 * DRAGGING A BURN'S TIME (burn-way.ts). The burn slides along the coast without it. For the next burn that is the coast above; for a
 * later one the page asks for it when the burn is selected ('way'), answered between two flights like a cut.
 *
 * TRACKING (issue #206; tracking.ts). The true flight of the burns flown so far is flown once per history (estimate.ts Tracker) and
 * stays here: it gives the times at which tracking reaches each level and where the flight ends. What is posted is
 * flown with the errors made out at `now`, until every one of them is known: then it is the true flight, the one that is
 * scored. While an error is open, the band starts at the first open burn's and also goes around the coast.
 */
import { LIMITS, REPLAY_SAMPLE_STRIDE, type MissionDefinition, type MissionPlan } from './mission-layer';
import { missionById } from './missions';
import { firstCheckpoints, reach } from './checkpoints';
import { BODIES, Ephemeris } from './physics';
import type { FromReplay, ToReplay } from './protocol';
import { CoreEngine, DRAWN_SAMPLING, STEP_MARK, type Sampling } from './core-engine';
import { burnsIgnited, firingBurn } from './flight';
import { flyCut, type CutRails } from './cut';
import { KNOWN } from './tracking';
import { Tracker, flyEstimate } from './estimate';
import type { RoughPreview } from './rough-preview';
import { bandOdds, passAt, type BandPass } from './pass';
import { AHEAD_MAX_SKIP, AHEAD_PER_STEP, BAND_RAILS, COAST_LEG, bandRuns, closestDistance, cutSamples, encountersAhead, legPoints, legsFrom, outerRails, prefixKey, railShare, type BandLeg, type Encounter, type Spread } from './ahead';

declare const self: DedicatedWorkerGlobalScope;

/** Chunk layout only (index and span); this worker evaluates nothing. */
const layout = new Ephemeris();

function post(m: FromReplay, transfer: Transferable[] = []): void {
  self.postMessage(m, transfer);
}

type Job = { id: number; plan: MissionPlan; missionId: string };
type RunJob = Job & { now: number | null; update: boolean };
type PreviewJob = Job & { burn: number };

let pending: RunJob | null = null;
/** Fly without burn execution errors (tests only: the 'exact' message). */
let exact = false;
/** Drag previews in a coarser lunar field (rough-preview.ts; the page sends it); null: as the replay flies. */
let rough: RoughPreview | null = null;
let pendingPreview: PreviewJob | null = null;
/** The band still to fly (run id, plan, burns flown, the levels they were flown with, now, the planned flight's samples). */
let pendingBand: { id: number; plan: MissionPlan; k: number; levels: number[]; now: number; finalT: number; center: Float64Array; marks: Float64Array; encounters: Encounter[] } | null = null;
/** Points and steps of the coast with no further burns: about 130 revolutions of a low orbit, or years between planets. */
const COAST_POINTS = 4400;
/** Integrator steps of a whole band; a flight of it ends at its share. A low-orbit revolution takes about 16. */
const BAND_STEPS = 160_000;
/** Integration time (ms) for the newest edit of a drag before anything else, and per slice of the rest: a newer one waits no longer than that. */
const NEAR_MS = 1.5, FAR_MS = 4;
/** A burn dragged to a later time has a coast before it, from where the last full flight ignited: no more than this (ms) is flown at once. */
const COAST_MS = 25;
/** A flight after the burn that takes less than this (ms) is flown whole for every edit. */
const WHOLE_MS = 12;
/** While the handle moves, the rest of a long flight starts over no more often than this (ms): each time the page has all of it to draw. */
const REST_EVERY_MS = 300;
/** No new edit for this long (ms): the handle rests. */
const RESTS_MS = 50;
/** Integrator steps per ms, from the last slice. */
let previewPace = 5;
/** The latest full replay in the core (its snapshots are what a preview resumes from): its plan and final time. */
let lastFull: { id: number; plan: MissionPlan; missionId: string; finalT: number; levels: number[]; rails: { of: CutRails | null } } | null = null;
/** What tracking makes of the flown burns (estimate.ts). */
let tracker: Tracker | null = null;
let busy = false;
const PREVIEW_ABOVE_MS = 60;
const PREVIEW_MS = 25;
/** The points a flight is drawn by: a cubic between two is within some 70 m of the path, a meter in a low orbit. */
const DRAWN = DRAWN_SAMPLING;
/** While a handle is dragged: the first revolutions after the burn as finely, but those months on sooner thinned, as they are drawn again several times a second. */
const DRAGGED: Sampling = typeof DRAWN === 'number' ? DRAWN : { ...DRAWN, cap: 2000 };
/** Chunks the core keeps (each ~1.6 MB: 128 days of every body). */
const CORE_MAX_CHUNKS = 24;
/** More chunks missing than that (8 years), and the page's pool helps to build them. */
const LONG_CHUNKS = 24;
/** The latest full replay. */
let last = { ms: 0, duration: 1 };

async function pump(): Promise<void> {
  if (busy) return;
  busy = true;
  try {
    while (pending || pendingPreview || pendingBand) {
      if (pending) {
        const job = pending;
        pending = null;
        await run(job);
      } else if (pendingPreview) {
        const job = pendingPreview;
        pendingPreview = null;
        pendingBand = null; // the plan is being edited: it would be stale
        await runPreview(job);
      } else {
        const job = pendingBand!;
        pendingBand = null;
        await runBand(job);
      }
      await heal();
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

/** Something has come from the page. */
let arrived: (() => void) | null = null;
const arrival = (ms: number) => new Promise<void>((r) => { arrived = r; setTimeout(r, ms); });

function joinSamples(parts: readonly Float64Array[]): Float64Array {
  const out = new Float64Array(parts.reduce((n, x) => n + x.length, 0));
  let o = 0;
  for (const x of parts) {
    out.set(x, o);
    o += x.length;
  }
  return out;
}

/** A drag preview being flown: `t`: how far it has come (absolute s). */
interface PreviewRun { job: PreviewJob; from: number; t: number }

/**
 * Fly drag previews: of the newest edit at once what NEAR_MS gives, the first revolutions after the burn, so that the orbit there follows
 * the handle in every frame; and in the time between the rest of the flight, of one edit through to its end, then of the newest by
 * then. (Were each edit flown whole before the next, the orbit would follow a long flight's handle a few times a second.)
 * The core holds two, one of them set aside (CoreEngine.previewSwap).
 */
async function runPreview(first: PreviewJob): Promise<void> {
  const ready_ = await ready();
  if (!(ready_ instanceof Error)) ready_.setExact(exact);
  let next: PreviewJob | null = first;
  /** The newest edit's, and an earlier one's whose rest is being flown; `active`: which of them the core is at. */
  let near: PreviewRun | null = null, far: PreviewRun | null = null, active: PreviewRun | null = null;
  let id = first.id;
  /** When the last edit came: once the handle rests, or is let go, the newest one's rest is what counts. */
  let came = performance.now();
  /** When the last rest of a flight was begun. */
  let restBegan = -Infinity;
  /** What the last flight took, ms; Infinity: more than WHOLE_MS. */
  let wholeMs = 0;
  /** Fly the active one on for about `ms`, or as long past time `after` (absolute s; for no more than COAST_MS in all), and post it. True at its end. */
  const fly = (engine: CoreEngine, run: PreviewRun, ms: number, after?: number): boolean => {
    const a = performance.now(), from = run.t, parts: Float64Array[] = [];
    let done: boolean;
    for (let past = after === undefined; ; ) {
      const b = performance.now(), steps = Math.max(4, Math.min(5000, Math.round(previewPace * ms))), r = engine.previewStep(steps);
      if (!r) return true;
      const now = performance.now();
      if (!r.done) previewPace = Math.max(1, Math.min(2 * previewPace, steps / Math.max(now - b, 0.1)));
      run.t = r.t;
      done = r.done;
      parts.push(r.samples);
      if (done || past || now - a > COAST_MS) break;
      past = r.t >= after!;
      if (past && parts.length === 1) break; // (the burn is in the first one, with what comes after it)
    }
    const samples = parts.length === 1 ? parts[0] : joinSamples(parts);
    post({ type: 'preview', id: run.job.id, from, samples, t: run.t, first: after !== undefined, done, ms: performance.now() - a }, [samples.buffer]);
    return done;
  };
  try {
    for (;;) {
      if (next) {
        const job: PreviewJob = next, base = lastFull, b = job.plan.burns[job.burn];
        next = null;
        id = job.id;
        came = performance.now();
        const ok = !(ready_ instanceof Error) && base && b
          // The snapshots before the burn are this preview's flight: everything before it is the same.
          && prefixKey(base.plan, base.missionId, job.burn) === prefixKey(job.plan, job.missionId, job.burn)
          // The base flight ended (impact) before the burn: the edit changes nothing drawn, and the preview would fly on through.
          && base.finalT > base.plan.epoch + Math.min(b.start, base.plan.burns[job.burn]?.start ?? -Infinity);
        if (!ok) {
          post({ type: 'preview-unavailable', id });
          return;
        }
        const engine = ready_ as CoreEngine;
        // The edit whose rest is being flown is left where it is.
        if (active && active === far) engine.previewSwap();
        engine.setRough(rough);
        const from = engine.previewBegin(job.plan, job.burn, DRAGGED);
        if (from === null) {
          post({ type: 'preview-unavailable', id });
          return;
        }
        active = near = { job, from, t: from };
        // A flight that takes no longer than that is flown whole.
        const began = performance.now();
        let done = fly(engine, near, NEAR_MS, job.plan.epoch + b.start + b.duration);
        while (!done && wholeMs < WHOLE_MS && performance.now() - began < WHOLE_MS) done = fly(engine, near, NEAR_MS);
        if (done) {
          wholeMs = performance.now() - began;
          near = far = null; // (whole: nothing older is wanted)
          active = null;
        } else if (wholeMs < WHOLE_MS) wholeMs = Infinity;
      } else {
        if (far && near && performance.now() - came > RESTS_MS) far = null;
        const run: PreviewRun | null = far ?? near;
        if (!run) return;
        const a = performance.now();
        if (!far && a - came <= RESTS_MS && a - restBegan < REST_EVERY_MS) {
          await arrival(5);
          if (pending) return;
          next = pendingPreview;
          pendingPreview = null;
          continue;
        }
        if (!far) {
          restBegan = a;
          far = near;
        }
        const engine = ready_ as CoreEngine;
        if (active !== run) engine.previewSwap();
        active = run;
        if (fly(engine, run, FAR_MS)) {
          if (run === near) near = active = null;
          far = null;
        }
      }
      await yieldFast();
      if (pending) return;
      next = pendingPreview;
      pendingPreview = null;
    }
  } catch (e) {
    // A preview is only a drawing: say so and let the full replay (which reports core failures) take over.
    console.warn('sendit preview:', e instanceof Error ? e.message : e);
    post({ type: 'preview-unavailable', id });
  }
}

/** Fly the error band around the latest flight until something newer arrives (see the header). */
async function runBand(job: NonNullable<typeof pendingBand>): Promise<void> {
  const engine = await ready();
  if (engine instanceof Error || lastFull?.plan !== job.plan) return;
  const { plan, k, center, marks, levels } = job;
  // The first burn whose error is not known: an open flown one, else the next to fire.
  const first = levels.findIndex((l) => l !== KNOWN);
  const open = levels.filter((l) => l !== KNOWN).length;
  const from = open ? first : k;
  const planEnd = plan.epoch + plan.duration;
  const legs = legsFrom(plan, k, job.finalT);
  const max = legPoints(legs.length + (open ? 1 : 0));
  const a = performance.now();
  const S = REPLAY_SAMPLE_STRIDE;
  /** Where the kept points of a stretch from t0 run out at the planned flight's step sizes. */
  const keptEnd = (t0: number, t1: number) => {
    let i = 0;
    while (i < marks.length && marks[i] < t0) i++;
    const j = i + Math.ceil((1.2 * max * AHEAD_MAX_SKIP) / AHEAD_PER_STEP / STEP_MARK);
    return j < marks.length ? Math.min(t1, marks[j]) : t1;
  };
  /** The last sample at or before t: a stretch from now on starts there, so it has a position now. */
  const before = (x: Float64Array, t: number) => { let i = 0; while ((i + 1) * S < x.length && x[(i + 1) * S] <= t) i++; return Math.min(t, x[i * S]); };
  const done: BandLeg[] = [];
  const spread: Spread = { coast: null, encounters: [] };
  /** The closest approaches follow the planned flights, or the coast's when no burn is left; null: not followed. */
  let passes: BandPass[][] | null = null;
  /** `runs` flights of `p` to tStop, cut to the stretches; null when something newer arrived. */
  const fly = async (p: MissionPlan, runs: number, parts: readonly { t0: number; t1: number }[], tStop: number): Promise<Float64Array[][] | null> => {
    const out: Float64Array[][] = parts.map(() => []);
    for (let r = 0; r < runs; r++) {
      const x = engine.cone(p, from, r, tStop, Math.floor(BAND_STEPS / runs), AHEAD_PER_STEP, runs);
      if (x) {
        out.forEach((o, i) => o.push(cutSamples(x, parts[i].t0 === job.now ? before(x, job.now) : parts[i].t0, parts[i].t1, max, AHEAD_MAX_SKIP)));
        passes?.forEach((l, i) => {
          const e = job.encounters[i];
          const bi = BODIES.findIndex((b) => b.id === e.body);
          const rel = engine.relative(bi, e.a, e.b, 4000);
          const d = closestDistance(rel, e.t);
          if (Number.isFinite(d)) l.push({ pass: passAt(rel, e.t, BODIES[bi].gm), altitude: d - BODIES[bi].refRadius });
        });
      }
      await yieldFast();
      if (pending || pendingPreview) return null;
    }
    return out;
  };
  /** Follow the encounters through the flights that come next, which must reach their ends. */
  const follow = () => { passes = job.encounters.map(() => []); };
  const reach = (t: number) => job.encounters.reduce((m, e) => Math.max(m, e.b), t);
  const followed = () => {
    spread.encounters = job.encounters.flatMap((e, i) => {
      const b = BODIES.find((x) => x.id === e.body)!;
      return passes?.[i].length ? [{ body: e.body, t: e.t, ...bandOdds(passes[i], e.altitude, b.gm, b.refRadius) }] : [];
    });
    passes = null;
  };
  const send = (runs: number, last: boolean) => post({ type: 'band', id: job.id, k, legs: done, runs, ms: performance.now() - a, spread, done: last });
  try {
    if (open) {
      // Around the coast: only what is still open of the burns flown.
      const coast = { ...plan, burns: plan.burns.slice(0, k) };
      const runs = bandRuns(open);
      const leg = { burn: COAST_LEG, t0: job.now, t1: planEnd };
      const stop = keptEnd(leg.t0, leg.t1);
      const x = engine.cone(coast, from, runs, stop, Math.floor(BAND_STEPS / runs), AHEAD_PER_STEP, runs);
      const mid = x ? cutSamples(x, before(x, job.now), leg.t1, max, AHEAD_MAX_SKIP) : null;
      if (!legs.length) follow();
      const got = await fly(coast, runs, [leg], legs.length ? stop : reach(stop));
      if (!got) return;
      if (!legs.length) followed();
      if (mid && mid.length >= 2 * S) {
        const flights = got[0];
        const box = runs === 8 && flights.length === 8 && flights.every((f) => f.length >= 2 * S);
        const rails = box ? flights : outerRails(flights, mid, BAND_RAILS).map((j) => flights[j]);
        if (rails.length > 1) done.push((spread.coast = { ...leg, rails, center: mid, box, share: box ? 1 : railShare(flights, rails, mid) }));
      }
    }
    if (!legs.length) {
      send(8, true);
      return;
    }
    const count = open + plan.burns.length - k;
    if (!open) {
      const one = legs.length === 1;
      if (one) follow();
      const stop = keptEnd(legs[0].t0, legs[0].t1);
      const box = await fly(plan, 8, [legs[0]], one ? reach(stop) : stop);
      if (!box) return;
      if (one) followed();
      if (box[0].length === 8 && box[0].every((x) => x.length)) done.push({ ...legs[0], rails: box[0], box: true });
      send(8, one);
      if (one) return;
    } else send(8, false);
    const runs = bandRuns(count);
    const rest = open ? legs : legs.slice(1);
    const last = legs[legs.length - 1];
    follow();
    const flown = await fly(plan, runs, rest, reach(keptEnd(last.t0, last.t1)));
    if (!flown) return;
    followed();
    flown.forEach((flights, i) => {
      const leg = rest[i];
      const rails = outerRails(flights, cutSamples(center, leg.t0, leg.t1, Infinity, 1), BAND_RAILS).map((j) => flights[j]);
      if (rails.length > 1) done.push({ ...leg, rails, box: false });
    });
    send(runs, true);
  } catch (e) {
    console.warn('sendit band:', e instanceof Error ? e.message : e);
  }
}

/** The chunks any valid plan can want (plan.ts LIMITS). */
const MOST = [layout.chunkIndex(-LIMITS.maxEpoch) - 1, layout.chunkIndex(LIMITS.latest) + 1];
/** The flight's chunk span, or null if the plan's times are not usable. */
function span(plan: MissionPlan): [number, number] | null {
  if (!(Number.isFinite(plan.epoch) && Number.isFinite(plan.duration) && plan.duration > 0)) return null;
  const a = layout.chunkIndex(plan.epoch - 3600), b = layout.chunkIndex(plan.epoch + plan.duration + 3600);
  return a >= MOST[0] && b <= MOST[1] ? [a, b] : null; // (the replay says what is wrong)
}

/** The preview's cut (mission time, s), or null for no preview. */
function previewCut(plan: MissionPlan, now: number | null): number | null {
  // Expected cost from the last run, scaled by duration.
  const expect = last.ms * (plan.duration / last.duration);
  if (!(expect > PREVIEW_ABOVE_MS)) return null;
  const frac = PREVIEW_MS / expect;
  const start = plan.start.kind === 'launch' ? (plan.start.params[3] ?? 540) : 0;
  const cut = Math.max(start + 3600, plan.duration * frac, now ?? 0);
  return cut < plan.duration * 0.8 ? cut : null;
}

async function run(job: RunJob): Promise<void> {
  const def = missionById(job.missionId)?.def ?? null;
  const engine = await ready();
  if (engine instanceof Error) {
    post({ type: 'error', id: job.id, message: engine.message });
    return;
  }
  const ks = span(job.plan);
  try {
    if (ks) await reach(engine, ks[1]);
  } catch (e) {
    // (Not a failure of the core: the next edit tries again.)
    post({ type: 'error', id: job.id, message: e instanceof Error ? e.message : String(e) });
    return;
  }
  if (pending) return; // superseded while they came
  try {
    await runCore(job, def, engine, ks);
  } catch (e) {
    const message = engine.trapped?.message ?? `the physics engine (Rust core) failed: ${e instanceof Error ? e.message : String(e)}`;
    await heal(job.missionId, message);
    post({ type: 'error', id: job.id, message });
  }
}

let healing: Promise<void> | null = null;
/** The engine, once it is well. */
const ready = async () => { await healing; return core; };
/**
 * After a trap: a new instance, and nothing of what the old one held (its latest flight's snapshots, the band to come).
 * `failed`: say so of an error without a trap too.
 */
function heal(missionId?: string, failed: string | null = null): Promise<void> {
  healing ??= (async () => {
    const engine = await core;
    if (engine instanceof Error) return;
    const message = engine.trapped?.message ?? failed;
    if (message === null) return;
    if (engine.trapped) {
      lastFull = null;
      tracker = null;
      pendingBand = null;
      try {
        await engine.recover();
      } catch (e) {
        const lost = `${message}; it could not be started again: ${e instanceof Error ? e.message : String(e)}`;
        core = Promise.resolve(new Error(lost));
        post({ type: 'core-error', message: lost, missionId });
        return;
      }
    }
    post({ type: 'core-error', message, missionId, recovered: true });
  })().finally(() => { healing = null; });
  return healing;
}

/** Chunk use order in the core, for eviction: most recent last. */
const coreUse = new Map<number, number>();
let useTick = 0;

/** Chunks, preview, full replay and evaluation in the core. Throws on any core failure. */
async function runCore(job: RunJob, def: MissionDefinition | null, engine: CoreEngine, ks: [number, number] | null): Promise<void> {
  const { plan } = job;
  const t0 = performance.now();
  if (ks) {
    // A flight of decades: the page's pool (chunk-pool.ts) builds from its far end meanwhile.
    const wants: number[] = [];
    for (let k = ks[0]; k <= ks[1]; k++) if (!engine.has(k) && !seeds.has(k)) wants.push(k);
    const long = wants.length > LONG_CHUNKS;
    if (long) post({ type: 'wants', id: job.id, ks: wants });
    for (let k = ks[0]; k <= ks[1]; k++) {
      if (long && k % 4 === 0) post({ type: 'loading', id: job.id, left: Math.max(0, ks[1] - k + 1 - seeds.size), total: ks[1] - ks[0] + 1 });
      coreUse.set(k, ++useTick);
      if (engine.has(k)) continue;
      // A chunk the main thread seeded this worker with.
      const seeded = seeds.get(k);
      if (seeded) {
        seeds.delete(k); // (first: should the core stop on it, the next run builds its own)
        engine.addChunk(k, seeded);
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
  for (const k of seeds.keys()) if (engine.has(k)) seeds.delete(k); // (came as it was being built here)
  post({ type: 'replaying', id: job.id, chunkMs: performance.now() - t0 });
  engine.setExact(exact);
  if (!exact) tracker ??= new Tracker(engine);
  const known = exact ? null : tracker!.at(plan, job.missionId, def, job.now);
  const cut = job.update ? null : previewCut(plan, job.now);
  if (cut !== null) {
    const a = performance.now();
    lastFull = null; // until this run is through: nothing shown may resume from the true flight's snapshots
    engine.setTracking(known && known.levels);
    const r = engine.replayFull({ ...plan, duration: cut }, job.missionId, def, DRAWN);
    lastFull = null; // a cut replay's snapshots end at the cut
    postCut(engine, job, known?.levels ?? []);
    post({ type: 'result', id: job.id, result: r.result, evaluation: null, samples: r.samples, ms: performance.now() - a, preview: cut, tracking: known }, [r.samples.buffer]);
    await yieldNow();
    if (pending) return;
  }
  pendingBand = null;
  const a = performance.now();
  const { flight: r, tracking } = flyEstimate(engine, plan, job.missionId, def, job.now, known, DRAWN);
  const marks = engine.stepMarks();
  const ms = performance.now() - a;
  lastFull = { id: job.id, plan, missionId: job.missionId, finalT: r.result.finalT, levels: tracking?.levels ?? [], rails: { of: null } };
  postCut(engine, job, tracking?.levels ?? []);
  last = { ms, duration: plan.duration };
  const k = burnsIgnited(plan);
  if (k < plan.burns.length) {
    const coast = r.result.outcome === 'invalid-plan' ? null : coastFrom(engine, plan, k);
    post({ type: 'coast', id: job.id, k, coast }, coast ? [coast.buffer] : []);
  }
  // (The band keeps the flight here.)
  const samples = r.samples.slice();
  const t = plan.epoch + (job.now ?? 0);
  // Passes before the first burn whose error is not known are certain.
  const open = tracking?.levels.findIndex((l) => l !== KNOWN) ?? -1;
  const unsure = plan.burns[open >= 0 ? open : k];
  pendingBand = { id: job.id, plan, k, levels: tracking?.levels ?? [], now: t, finalT: r.result.finalT, center: r.samples, marks, encounters: encountersAhead(r.result.events, Math.max(t, unsure ? plan.epoch + unsure.start + unsure.duration : Infinity), plan.epoch + plan.duration) };
  post({ type: 'result', id: job.id, result: r.result, evaluation: r.evaluation, samples, ms, preview: null, tracking }, [samples.buffer]);
  evictCore(engine, ks);
}

/** The latest full replay's `plan` with no burn from `k` on, from just before that burn. */
function coastFrom(engine: CoreEngine, plan: MissionPlan, k: number): Float64Array | null {
  const x = engine.coast(plan, k, plan.epoch + plan.duration, (COAST_POINTS * AHEAD_MAX_SKIP) / AHEAD_PER_STEP, AHEAD_PER_STEP);
  return x && x.length ? cutSamples(x, -Infinity, Infinity, COAST_POINTS, AHEAD_MAX_SKIP) : null;
}

/** The page's request for that of a burn after the next one: between two flights of a band, as answerCut. */
async function answerWay(id: number, burn: number): Promise<void> {
  const engine = await core;
  let coast: Float64Array | null = null;
  try {
    if (!(engine instanceof Error) && lastFull?.id === id && lastFull.plan.burns[burn]) coast = coastFrom(engine, lastFull.plan, burn);
  } catch (e) {
    console.warn('sendit way:', e instanceof Error ? e.message : e);
  }
  await heal();
  post({ type: 'way', id, burn, coast }, coast ? [coast.buffer] : []);
}

/** While a burn fires, a run's results come with the coast if it shut down now: the page never shows the whole burn's in its place. */
function postCut(engine: CoreEngine, job: RunJob, levels: readonly number[]): void {
  const k = firingBurn(job);
  if (k === null) return;
  const a = performance.now();
  const cut = flyCut(engine, job.plan, k, job.now!, levels, null);
  if (cut) post({ type: 'cut', id: job.id, first: true, cut, ms: performance.now() - a }, [cut.coast.buffer]);
}

/** Answer the page's request for it at a later time. Between two flights of a band: the engine's snapshots are the latest full replay's. */
async function answerCut(id: number, t: number, until: number | null): Promise<void> {
  const engine = await core;
  const a = performance.now();
  let cut: ReturnType<typeof flyCut> = null;
  try {
    const f = lastFull;
    // (Asked for up to the cutoff itself, where the burn no longer counts as firing.)
    const k = f ? burnsIgnited(f.plan) - 1 : -1;
    if (!(engine instanceof Error) && f?.id === id && k >= 0) cut = flyCut(engine, f.plan, k, t, f.levels, until, f.rails);
  } catch (e) {
    console.warn('sendit cut:', e instanceof Error ? e.message : e);
  }
  await heal();
  post({ type: 'cut', id, first: false, cut, ms: performance.now() - a }, cut ? [cut.coast.buffer] : []);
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
const asset = firstCheckpoints();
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
    pending = { id: m.id, plan: m.plan, missionId: m.missionId, now: m.now, update: m.update };
    void pump();
  } else if (m.type === 'cut') {
    void answerCut(m.id, m.t, m.until);
  } else if (m.type === 'way') {
    void answerWay(m.id, m.burn);
  } else if (m.type === 'exact') {
    exact = m.on;
  } else if (m.type === 'rough') {
    rough = m.rough;
  } else if (m.type === 'preview') {
    pendingPreview = { id: m.id, plan: m.plan, missionId: m.missionId, burn: m.burn };
    void pump();
  }
  arrived?.();
  arrived = null;
};

void core.then((e) => { if (!(e instanceof Error)) post({ type: 'ready' }); });
