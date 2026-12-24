/**
 * Unit tests that fly in the Rust core load its module here: CORE_WASM (a path,
 * as core/scripts/test.sh sets it right after building), else the browser build
 * of core/scripts/build-web.sh (public/core/sendit_core.wasm). Null when there is
 * none, so those tests skip locally without a build; with REQUIRE_CORE=1 (CI's unit
 * job, which uses the build job's module) a missing module throws instead, so a
 * core-backed suite can't quietly skip in CI. Node only.
 */
import { installAscentCore, type CoreAscent } from './core-ascent';
import { compileCore, CoreEngine } from './core-engine';

type NodeFs = { existsSync: (u: URL) => boolean; readFileSync: (u: URL) => Uint8Array<ArrayBuffer> };

export function testCoreUrl(): URL {
  const g = globalThis as { process?: { env: Record<string, string | undefined>; cwd(): string } };
  const env = g.process?.env.CORE_WASM;
  return env ? new URL(env, `file://${g.process!.cwd()}/`) : new URL('../../public/core/sendit_core.wasm', import.meta.url);
}

/** Whether the module exists; throws when it doesn't and REQUIRE_CORE=1. */
function coreAvailable(exists: (u: URL) => boolean, url: URL): boolean {
  if (exists(url)) return true;
  const g = globalThis as { process?: { env: Record<string, string | undefined> } };
  if (g.process?.env.REQUIRE_CORE === '1') throw new Error(`REQUIRE_CORE=1 but there is no core module at ${url.pathname}`);
  return false;
}

/** A core engine with the checkpoint asset (and the ascent model installed, as loadTestAscent), or null without a module. `missionData`: another release's (src/fixtures/release3.ts). */
export async function loadTestCore(missionData: string | null = null): Promise<CoreEngine | null> {
  const FS = 'node:fs';
  const { existsSync, readFileSync } = (await import(/* @vite-ignore */ FS)) as NodeFs;
  const url = testCoreUrl();
  if (!coreAvailable(existsSync, url)) return null;
  const asset = readFileSync(new URL('../data/checkpoints-1950-2100.bin', import.meta.url));
  const module = await compileCore(readFileSync(url));
  await installAscentCore(module);
  return CoreEngine.create(module, asset, missionData);
}

/**
 * Install the core's ascent model for this test file (core-ascent.ts: what
 * mission-layer planAscent, the planning helpers and computeAscent use), or
 * null without a module.
 */
export async function loadTestAscent(): Promise<CoreAscent | null> {
  const FS = 'node:fs';
  const { existsSync, readFileSync } = (await import(/* @vite-ignore */ FS)) as NodeFs;
  const url = testCoreUrl();
  if (!coreAvailable(existsSync, url)) return null;
  return installAscentCore(await compileCore(readFileSync(url)));
}
