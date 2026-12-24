/**
 * Solves the historical missions' designs, without burn errors, and writes
 * test/fixtures/historical-designs.json (test/historical-repair.test.ts makes the shipped flights from them). Slow; opt-in, and needs the Rust
 * core module (src/app/core-test-module.ts):
 *
 *   SOLVE_HISTORICAL=1 ONLY=messenger pnpm vitest run test/historical-solve.test.ts
 *
 * The solver (test/helpers/historical-solve-run.ts) is imported only when it
 * runs: its helpers need the core at load time, and CI's unit job has none.
 */
import { it } from 'vitest';
import { testCoreUrl } from '../src/app/core-test-module';

const FS = 'node:fs';
const { existsSync } = (await import(/* @vite-ignore */ FS)) as { existsSync: (u: URL) => boolean };
const ENV = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
const RUN = ENV.SOLVE_HISTORICAL === '1' && existsSync(testCoreUrl());
const ONLY = ENV.ONLY;

it.skipIf(!RUN || (ONLY && ONLY !== 'messenger'))('solve messenger', async () => {
  const { solveMessenger } = await import('./helpers/historical-solve-run');
  (await import('./helpers/dispersion-repair')).exact(() => solveMessenger());
}, 6 * 3600_000);

it.skipIf(!RUN || (ONLY && ONLY !== 'parker'))('solve parker', async () => {
  const { solveParker } = await import('./helpers/historical-solve-run');
  (await import('./helpers/dispersion-repair')).exact(() => solveParker());
}, 6 * 3600_000);
