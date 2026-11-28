/// <reference lib="webworker" />
/**
 * Planner worker: runs planner-core.ts jobs off the main thread. See planner-core.ts.
 *
 * RUST CORE (core-flag.ts, default off): in 'on' mode the page posts the
 * compiled module ('core-module') and the planning code's propagations
 * (corrector, departure, encounter search) run in the core
 * (core-propagate.ts; the same bits, core/ts/planner.vec.ts). The Lambert
 * porkchop does not propagate and is unchanged. Any core failure posts
 * 'core-error' and the worker propagates in TypeScript for the rest of its life.
 */
import { ReplayEphemeris } from './physics';
import { plannerCore } from './planner-core';
import type { FromPlanner, ToPlanner } from './protocol';
import { CoreEngine } from './core-engine';
import { corePropagator, type CorePropagateStats } from './core-propagate';
import { setPropagator } from './planning-layer';
import { CHECKPOINT_ASSET_URL } from '../physics/checkpoint-asset';

declare const self: DedicatedWorkerGlobalScope;

const eph = new ReplayEphemeris();
let assetBytes: Uint8Array | null = null;
const ready = fetch(CHECKPOINT_ASSET_URL)
  .then(async (res) => {
    if (!res.ok) throw new Error(`checkpoint asset: HTTP ${res.status}`);
    assetBytes = new Uint8Array(await res.arrayBuffer());
    eph.installCheckpoints(assetBytes);
  })
  .catch((e) => console.warn('planner worker: checkpoint asset unavailable:', e));
const core = plannerCore(eph, (m: FromPlanner, transfer: Transferable[] = []) => self.postMessage(m, transfer));

const stats: CorePropagateStats = { core: 0, typescript: 0, reruns: 0 };
const coreError = (message: string) => self.postMessage({ type: 'core-error', message } satisfies FromPlanner);
/** The core engine in 'on' mode (null: TypeScript). Resolves once the page's module arrives. */
let engine: Promise<CoreEngine | null> = Promise.resolve(null);
let moduleArrived: { res: (m: WebAssembly.Module) => void; rej: (e: Error) => void } | null = null;

self.onmessage = async (ev: MessageEvent<ToPlanner>) => {
  const m = ev.data;
  if (m.type === 'core') {
    if (m.mode !== 'on') return;
    engine = new Promise<WebAssembly.Module>((res, rej) => { moduleArrived = { res, rej }; })
      .then(async (mod) => {
        await ready;
        const e = await CoreEngine.create(mod, assetBytes);
        setPropagator(corePropagator(e, stats, (msg) => { setPropagator(null); coreError(msg); }));
        return e;
      })
      .catch((e: unknown) => {
        coreError(`core module did not load: ${e instanceof Error ? e.message : String(e)}`);
        return null;
      });
    return;
  }
  if (m.type === 'core-module') {
    if (m.module) moduleArrived?.res(m.module);
    else moduleArrived?.rej(new Error(m.error ?? 'no module'));
    moduleArrived = null;
    return;
  }
  if (m.type === 'chunks') {
    for (const c of m.chunks) eph.add(c.k, c.coeffs);
    // The core builds missing chunks from the asset itself; handing them over saves the build (same bits).
    const e = await engine;
    try {
      for (const c of m.chunks) e?.addChunk(c.k, c.coeffs);
    } catch { /* a failing core shows on its next propagation */ }
    return;
  }
  if (m.type === 'cancel') {
    core.aborts.get(m.id)?.abort(new Error('cancelled'));
    return;
  }
  await ready;
  await engine;
  try {
    if (m.type === 'porkchop') await core.porkchop(m.id, m.req);
    else if (m.type === 'departure') core.departure(m);
    else if (m.type === 'correct') await core.correct(m);
    else if (m.type === 'chain') core.chain(m);
  } catch (e) {
    self.postMessage({ type: 'error', id: m.id, message: e instanceof Error ? e.message : String(e) });
  }
  self.postMessage({ type: 'core-stats', ...stats } satisfies FromPlanner);
};

void ready.then(() => self.postMessage({ type: 'ready' } satisfies FromPlanner));
