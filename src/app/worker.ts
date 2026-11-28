/// <reference lib="webworker" />
/**
 * Chunk-pool worker: one of a small pool (see chunk-pool.ts). Loads the
 * checkpoint asset, then builds whichever chunk it is asked for and transfers
 * it to the main thread. Inside the asset (1950 to 2100) a chunk builds
 * directly from its own checkpoint, so several workers build in parallel with
 * bit-identical results; outside it the pool sends every chunk to one worker,
 * which integrates outward from the nearest checkpoint it knows. Built chunks
 * are dropped here after sending (checkpoints are kept), so a worker holds
 * almost no memory.
 *
 * RUST CORE (core-flag.ts, default off): in 'on' mode the page posts the
 * compiled module ('core-module') and the worker builds chunks in the core
 * instead (coefficients bit-identical to the TypeScript's; chunk-core.test.ts).
 * Any core failure (module or engine load, a build that throws) posts
 * 'core-error' and the worker builds in TypeScript for the rest of its life.
 */
import { ReplayEphemeris } from './physics';
import type { FromWorker, ToWorker } from './protocol';
import { CoreEngine } from './core-engine';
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
  .catch((e) => {
    self.postMessage({ type: 'error', message: `checkpoint asset unavailable (chunks will integrate from J2000): ${String(e)}` } satisfies FromWorker);
  });

/** The core engine in 'on' mode (null: TypeScript). Resolves once the page's module arrives. */
let core: Promise<CoreEngine | null> = Promise.resolve(null);
let moduleArrived: { res: (m: WebAssembly.Module) => void; rej: (e: Error) => void } | null = null;

/** Build chunk k in the core and post it (plus any intermediate chunks). Throws on any core failure. */
function buildCore(engine: CoreEngine, k: number, s: number): void {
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
  for (const c of out) self.postMessage({ type: 'chunk', k: c.k, coeffs: c.coeffs, ms: c.k === k ? ms : 0, engine: 'core' } satisfies FromWorker, [c.coeffs.buffer]);
}

function buildTs(k: number, s: number): void {
  const t = eph.physics.t0 + k * eph.physics.layout.chunkSpan;
  const built = eph.ensure(t, t);
  const ms = performance.now() - s;
  const ks = built.includes(k) ? built : [...built, k];
  for (const b of ks) {
    const coeffs = eph.copy(b)!;
    self.postMessage({ type: 'chunk', k: b, coeffs, ms: b === k ? ms : 0, engine: 'typescript' } satisfies FromWorker, [coeffs.buffer]);
  }
  eph.evict(ks);
}

self.onmessage = async (ev: MessageEvent<ToWorker>) => {
  const m = ev.data;
  if (m.type === 'core') {
    if (m.mode !== 'on') return;
    core = new Promise<WebAssembly.Module>((res, rej) => { moduleArrived = { res, rej }; })
      .then(async (mod) => {
        await ready;
        return CoreEngine.create(mod, assetBytes);
      })
      .catch((e: unknown) => {
        self.postMessage({ type: 'core-error', message: `core module did not load: ${e instanceof Error ? e.message : String(e)}` } satisfies FromWorker);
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
  await ready;
  const engine = await core;
  try {
    let done = false;
    if (engine) {
      try {
        buildCore(engine, m.k, performance.now());
        done = true;
      } catch (e) {
        core = Promise.resolve(null);
        self.postMessage({ type: 'core-error', message: `core chunk build failed, building in TypeScript: ${e instanceof Error ? e.message : String(e)}` } satisfies FromWorker);
      }
    }
    if (!done) buildTs(m.k, performance.now());
    self.postMessage({ type: 'done', k: m.k } satisfies FromWorker);
  } catch (e) {
    self.postMessage({ type: 'error', message: e instanceof Error ? `${e.message}\n${e.stack ?? ''}` : String(e), k: m.k } satisfies FromWorker);
  }
};
