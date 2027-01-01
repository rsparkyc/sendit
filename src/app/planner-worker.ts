/// <reference lib="webworker" />
/**
 * Planner worker: runs planner-core.ts jobs off the main thread. See planner-core.ts.
 *
 * The page posts the compiled Rust core module ('core-module'); every
 * propagation, replay and chunk of the planning jobs runs in it (the Lambert
 * porkchop only evaluates the ephemeris). Without the module there is nothing
 * to plan with: each job answers with an error saying the core did not load.
 *
 * Should the core stop in a job (core-trap.ts), that job fails, whatever its solver made of the trap, and the next ones,
 * which wait here meanwhile, run in a new instance.
 */
import { firstCheckpoints, reach } from './checkpoints';
import { installAscentCore } from './core-ascent';
import { plannerCore } from './planner-core';
import type { FromPlanner, ToPlanner } from './protocol';
import { CoreEngine } from './core-engine';
import type { CorePropagateStats } from './core-propagate';

declare const self: DedicatedWorkerGlobalScope;

const post = (m: FromPlanner, transfer: Transferable[] = []) => self.postMessage(m, transfer);
const stats: CorePropagateStats = { core: 0 };
let moduleArrived: { res: (m: WebAssembly.Module) => void; rej: (e: Error) => void } | null = null;
/** Fly without burn execution errors (tests only: the 'exact' message). */
let exact = false;
const moduleReady = new Promise<WebAssembly.Module>((res, rej) => { moduleArrived = { res, rej }; });
const asset = firstCheckpoints();
let setExact: (on: boolean) => void = () => {};
/** The planner on the core, or the reason it could not start. */
let core = Promise.all([moduleReady, asset])
  // The planning code reads the ascent (mission-layer planAscent: nodes, staging), which runs in the core too (core-ascent.ts).
  .then(async ([mod, bytes]) => {
    await installAscentCore(mod);
    const engine = await CoreEngine.create(mod, bytes);
    engine.setExact(exact);
    setExact = (on) => engine.setExact(on);
    // A solver takes a trial that throws for one that cannot be flown: its answer after a trap is not one.
    const answer = (m: FromPlanner, transfer?: Transferable[]) => {
      if (engine.trapped) throw engine.trapped;
      post(m, transfer);
    };
    return { ...plannerCore(engine, answer, stats), engine };
  })
  .catch((e: unknown) => {
    const message = `the physics engine (Rust core) did not load: ${e instanceof Error ? e.message : String(e)}`;
    post({ type: 'core-error', message });
    return new Error(message);
  });

/** After a trap: later messages wait for the new instance. */
function healed(): void {
  core = core.then(async (c) => {
    const trap = c instanceof Error ? null : c.engine.trapped;
    if (c instanceof Error || !trap) return c;
    try {
      await c.engine.recover();
      post({ type: 'core-error', message: trap.message, recovered: true });
      return c;
    } catch (e) {
      const message = `${trap.message}; it could not be started again: ${e instanceof Error ? e.message : String(e)}`;
      post({ type: 'core-error', message });
      return new Error(message);
    }
  });
}

/** Later messages wait until the core can build positions up to chunk k. Should they not load, it builds them one after another from 2100. */
function reaching(k: number): void {
  core = core.then(async (c) => {
    if (!(c instanceof Error)) await reach(c.engine, k).catch((e: unknown) => console.warn('sendit planner:', e instanceof Error ? e.message : e));
    return c;
  });
}

/** What the next job is told before it: a failure here is not the job's. */
function prepare<T>(f: (x: T) => void, x: T): void {
  try {
    f(x);
  } catch (e) {
    console.warn('sendit planner:', e instanceof Error ? e.message : e);
  }
  healed();
}

self.onmessage = async (ev: MessageEvent<ToPlanner>) => {
  const m = ev.data;
  if (m.type === 'core-module') {
    if (m.module) moduleArrived?.res(m.module);
    else moduleArrived?.rej(new Error(m.error ?? 'no module'));
    moduleArrived = null;
    return;
  }
  if (m.type === 'exact') {
    exact = m.on;
    prepare(setExact, m.on);
    return;
  }
  if (m.type === 'cancel') {
    const c = await core;
    if (!(c instanceof Error)) c.aborts.get(m.id)?.abort(new Error('canceled'));
    return;
  }
  let c = await core;
  // (This message may have waited for the start beside the job that then trapped. Looked at here, right before it is used.)
  while (!(c instanceof Error) && c.engine.trapped) {
    healed();
    c = await core;
  }
  if (m.type === 'tracking') {
    // The next job's plan has flown burns whose errors are only known this far.
    if (!(c instanceof Error)) prepare(c.setTracking, m.levels);
    return;
  }
  if (m.type === 'chunks') {
    if (!(c instanceof Error)) prepare(c.addChunks, m.chunks); // (without them the core builds its own)
    reaching(m.upTo);
    return;
  }
  try {
    if (c instanceof Error) throw c;
    if (m.type === 'porkchop') await c.porkchop(m.id, m.req);
    else if (m.type === 'departure') c.departure(m);
    else if (m.type === 'correct') await c.correct(m);
    else if (m.type === 'correction') await c.correction(m);
    else if (m.type === 'leg') await c.leg(m);
    else if (m.type === 'split') await c.split(m);
    else if (m.type === 'capture') await c.capture(m);
    else if (m.type === 'moon-search') await c.moonSearch(m);
    else if (m.type === 'moon-next') await c.moonNext(m);
    else if (m.type === 'moon-fly') await c.moonFly(m);
    else if (m.type === 'chain') c.chain(m);
  } catch (e) {
    post({ type: 'error', id: m.id, message: e instanceof Error ? e.message : String(e) });
  }
  healed();
  post({ type: 'core-stats', core: stats.core });
};

void core.then((c) => { if (!(c instanceof Error)) post({ type: 'ready' }); });
