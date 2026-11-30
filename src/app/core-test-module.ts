/**
 * Unit tests that fly in the Rust core load its module here: CORE_WASM (a path,
 * as core/scripts/test.sh sets it right after building), else the browser build
 * of core/scripts/build-web.sh (public/core/sendit_core.wasm). Null when there is
 * none: CI's unit job has no Rust toolchain, so those tests are skipped there and
 * run in the Rust core job (core/scripts/test.sh) instead. Node only.
 */
import { compileCore, CoreEngine } from './core-engine';

type NodeFs = { existsSync: (u: URL) => boolean; readFileSync: (u: URL) => Uint8Array<ArrayBuffer> };

export function testCoreUrl(): URL {
  const g = globalThis as { process?: { env: Record<string, string | undefined>; cwd(): string } };
  const env = g.process?.env.CORE_WASM;
  return env ? new URL(env, `file://${g.process!.cwd()}/`) : new URL('../../public/core/sendit_core.wasm', import.meta.url);
}

/** A core engine with the checkpoint asset, or null without a module. */
export async function loadTestCore(): Promise<CoreEngine | null> {
  const FS = 'node:fs';
  const { existsSync, readFileSync } = (await import(/* @vite-ignore */ FS)) as NodeFs;
  const url = testCoreUrl();
  if (!existsSync(url)) return null;
  const asset = readFileSync(new URL('../data/checkpoints-1950-2100.bin', import.meta.url));
  return CoreEngine.create(await compileCore(readFileSync(url)), asset);
}
