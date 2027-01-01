/// <reference lib="webworker" />
/**
 * Chunk-pool worker: one of a small pool (see chunk-pool.ts). Builds whichever
 * chunk it is asked for in the Rust core (WebAssembly; the page compiles the
 * module once and posts it) and transfers it to the main thread. Inside the
 * checkpoint assets (1950 to 2500; the later one is loaded when first needed) a chunk builds directly from its own
 * checkpoint, so several workers build in parallel with bit-identical results;
 * outside it the pool sends every chunk to one worker, which integrates outward
 * from the nearest checkpoint it knows. Built chunks are dropped here after
 * sending (checkpoints are kept), so a worker holds almost no memory.
 *
 * If the core stops in a build (core-trap.ts), the build is done once more in a
 * new instance. If the core does not load, or that fails too, the worker posts
 * 'core-error' (the page shows it) and answers every build with an error.
 */
import { firstCheckpoints, reach } from './checkpoints';
import type { FromWorker, ToWorker } from './protocol';
import { CoreEngine } from './core-engine';

declare const self: DedicatedWorkerGlobalScope;

let moduleArrived: { res: (m: WebAssembly.Module) => void; rej: (e: Error) => void } | null = null;
const moduleReady = new Promise<WebAssembly.Module>((res, rej) => { moduleArrived = { res, rej }; });
const asset = firstCheckpoints();
/** The engine, or why there is none. */
let core: Promise<CoreEngine | Error> = Promise.all([moduleReady, asset])
  .then(([mod, bytes]) => CoreEngine.create(mod, bytes))
  .catch((e: unknown) => {
    const message = `the physics engine (Rust core) did not load: ${e instanceof Error ? e.message : String(e)}`;
    self.postMessage({ type: 'core-error', message } satisfies FromWorker);
    return new Error(message);
  });

/** Build chunk k in the core and post it (plus any intermediate chunks). Throws on any core failure. */
function build(engine: CoreEngine, k: number, s: number): void {
  const present = engine.ensureChunk(k);
  const ms = performance.now() - s;
  const ks = present.includes(k) ? present : [...present, k];
  const out: { k: number; coeffs: Float64Array }[] = [];
  for (const b of ks) {
    const coeffs = engine.chunk(b);
    if (!coeffs) throw new Error(`the core built no chunk ${b}`);
    out.push({ k: b, coeffs });
  }
  // Drop them from the core (checkpoints stay) before posting, so a failure posts nothing.
  for (const b of ks) engine.evict(b);
  for (const c of out) self.postMessage({ type: 'chunk', k: c.k, coeffs: c.coeffs, ms: c.k === k ? ms : 0 } satisfies FromWorker, [c.coeffs.buffer]);
}

self.onmessage = async (ev: MessageEvent<ToWorker>) => {
  const m = ev.data;
  if (m.type === 'core-module') {
    if (m.module) moduleArrived?.res(m.module);
    else moduleArrived?.rej(new Error(m.error ?? 'no module'));
    moduleArrived = null;
    return;
  }
  const engine = await core;
  if (engine instanceof Error) {
    self.postMessage({ type: 'error', message: engine.message, k: m.k } satisfies FromWorker);
    return;
  }
  try {
    await reach(engine, m.k);
  } catch (e) {
    // Not a failure of the core: the next chunk tries again.
    self.postMessage({ type: 'error', message: e instanceof Error ? e.message : String(e), k: m.k } satisfies FromWorker);
    return;
  }
  try {
    try {
      build(engine, m.k, performance.now());
    } catch (e) {
      const trap = engine.trapped;
      if (!trap) throw e;
      await engine.recover();
      build(engine, m.k, performance.now());
      self.postMessage({ type: 'core-error', message: trap.message, recovered: true } satisfies FromWorker);
    }
    self.postMessage({ type: 'done', k: m.k } satisfies FromWorker);
  } catch (e) {
    // Twice, or without a trap: it would fail again.
    const message = `the physics engine (Rust core) failed: ${e instanceof Error ? e.message : String(e)}`;
    core = Promise.resolve(new Error(message));
    self.postMessage({ type: 'core-error', message } satisfies FromWorker);
    self.postMessage({ type: 'error', message, k: m.k } satisfies FromWorker);
  }
};
