/**
 * The Rust core's WebAssembly module, compiled once per page (main thread)
 * and posted to every worker that uses it (a WebAssembly.Module is
 * structured-cloneable), instead of each worker fetching and compiling it.
 * Compiles while streaming where the engine can (compileCore).
 */
import wasmUrl from 'virtual:core-wasm';
import { compileCore } from './core-engine';

/** Where the site serves the core's module (content-hashed in a build; vite.config.ts). */
export const CORE_WASM_URL: string = wasmUrl;

let compiled: Promise<WebAssembly.Module> | null = null;

/** The compiled module (one fetch and compile per page; a failure is remembered). */
export function coreModule(): Promise<WebAssembly.Module> {
  compiled ??= compileCore(new URL(CORE_WASM_URL, location.href).href);
  return compiled;
}
