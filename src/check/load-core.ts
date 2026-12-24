/// <reference lib="webworker" />
/**
 * The check page's workers all run in the Rust core (WebAssembly), as the game
 * does: the page compiles the module once (core-module.ts) and posts it to each
 * worker ({ module } or { error }), the worker fetches the checkpoint asset and
 * makes the engine. The asset is required: a proof run must not silently take
 * a slower path, so a failed fetch is an error.
 */
import { CoreEngine } from '../app/core-engine';
import { CHECKPOINT_ASSET_URL } from '../app/physics';

/** The page posts the core's module, compiled once on the main thread, or why it failed. */
export type CoreCheckInput = { module: WebAssembly.Module; moduleBytes: number; compileMs: number } | { error: string };

/** Run `job` on the engine made from the posted module; its result (or the error) is posted back. */
export function onCore<T>(job: (engine: CoreEngine, input: { moduleBytes: number; compileMs: number; fetchMs: number; t0: number; module: WebAssembly.Module; asset: Uint8Array }) => T): void {
  self.onmessage = async (ev: MessageEvent<CoreCheckInput>) => {
    try {
      const t0 = performance.now();
      if ('error' in ev.data) throw new Error(`the core's module did not load: ${ev.data.error} (build it with core/scripts/build-web.sh)`);
      const { module, moduleBytes, compileMs } = ev.data;
      const asset = await fetch(CHECKPOINT_ASSET_URL).then(async (r) => {
        if (!r.ok) throw new Error(`checkpoint asset: HTTP ${r.status}`);
        return new Uint8Array(await r.arrayBuffer());
      });
      const fetchMs = performance.now() - t0;
      const engine = await CoreEngine.create(module, asset);
      self.postMessage(await job(engine, { moduleBytes, compileMs, fetchMs, t0, module, asset }));
    } catch (e) {
      self.postMessage({ error: e instanceof Error ? `${e.message}\n${e.stack ?? ''}` : String(e) });
    }
  };
}
