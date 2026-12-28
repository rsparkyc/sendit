/**
 * The Rust core's WebAssembly module, compiled once per page (main thread)
 * and posted to every worker that uses it (a WebAssembly.Module is
 * structured-cloneable), instead of each worker fetching and compiling it.
 * Compiles while streaming where the engine can (compileCore).
 *
 * The core is built twice, and both give the same bits: with SIMD128, which
 * flies low over the Moon much faster, for the engines that have it, and
 * without for the others. check.html flies its replays on both.
 */
import { scalar, simd } from 'virtual:core-wasm';
import { compileCore } from './core-engine';

export type CoreBuild = 'simd' | 'scalar';

/** Where the site serves each build of the core (content-hashed in a build; vite.config.ts); null: not built. */
export const CORE_WASM_URLS: Readonly<Record<CoreBuild, string | null>> = { simd, scalar };

/** A module with one SIMD128 instruction: (func (result v128) (i8x16.splat (i32.const 0))). */
const SIMD_PROBE = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 8, 1, 6, 0, 65, 0, 253, 15, 11]);

/** Whether this engine runs SIMD128 (every current browser; Safari since 16.4). */
export function hasSimd(): boolean {
  return WebAssembly.validate(SIMD_PROBE);
}

/** The builds this engine can run, the one the game uses first. */
export function coreBuilds(): CoreBuild[] {
  return simd !== null && hasSimd() ? ['simd', 'scalar'] : ['scalar'];
}

const compiled = new Map<CoreBuild, Promise<WebAssembly.Module>>();

/** The compiled module (one fetch and compile per page and build; a failure is remembered). */
export function coreModule(build: CoreBuild = coreBuilds()[0]): Promise<WebAssembly.Module> {
  let m = compiled.get(build);
  if (!m) {
    const url = CORE_WASM_URLS[build];
    m = url === null ? Promise.reject(new Error(`the ${build} module was not built`)) : compileCore(new URL(url, location.href).href);
    compiled.set(build, m);
  }
  return m;
}
