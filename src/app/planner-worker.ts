/// <reference lib="webworker" />
/**
 * Planner worker: runs planner-core.ts jobs off the main thread. See planner-core.ts.
 *
 * The page posts the compiled Rust core module ('core-module'); every
 * propagation, replay and chunk of the planning jobs runs in it (the Lambert
 * porkchop only evaluates the ephemeris). Without the module there is nothing
 * to plan with: each job answers with an error saying the core did not load.
 */
import { installAscentCore } from './core-ascent';
import { CHECKPOINT_ASSET_URL } from './physics';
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
const asset = fetch(CHECKPOINT_ASSET_URL).then(async (res) => {
  if (!res.ok) throw new Error(`checkpoint asset: HTTP ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
});
let setExact: (on: boolean) => void = () => {};
/** The planner on the core, or the reason it could not start. */
const core = Promise.all([moduleReady, asset])
  // The planning code reads the ascent (mission-layer planAscent: nodes, staging), which runs in the core too (core-ascent.ts).
  .then(async ([mod, bytes]) => {
    await installAscentCore(mod);
    const engine = await CoreEngine.create(mod, bytes);
    engine.setExact(exact);
    setExact = (on) => engine.setExact(on);
    return plannerCore(engine, post, stats);
  })
  .catch((e: unknown) => {
    const message = `the physics engine (Rust core) did not load: ${e instanceof Error ? e.message : String(e)}`;
    post({ type: 'core-error', message });
    return new Error(message);
  });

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
    setExact(m.on);
    return;
  }
  if (m.type === 'cancel') {
    const c = await core;
    if (!(c instanceof Error)) c.aborts.get(m.id)?.abort(new Error('canceled'));
    return;
  }
  const c = await core;
  if (m.type === 'tracking') {
    // The next job's plan has flown burns whose errors are only known this far.
    if (!(c instanceof Error)) c.setTracking(m.levels);
    return;
  }
  if (m.type === 'chunks') {
    if (!(c instanceof Error)) c.addChunks(m.chunks);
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
    else if (m.type === 'chain') c.chain(m);
    else if (m.type === 'routes') c.routes(m);
  } catch (e) {
    post({ type: 'error', id: m.id, message: e instanceof Error ? e.message : String(e) });
  }
  post({ type: 'core-stats', core: stats.core });
};

void core.then((c) => { if (!(c instanceof Error)) post({ type: 'ready' }); });
