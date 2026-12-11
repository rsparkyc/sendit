/**
 * Solves the historical missions' plans (src/mission/historical.ts) and writes
 * src/mission/data/historical-plans.json. Slow; opt-in, and needs the Rust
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
  (await import('./helpers/historical-solve-run')).solveMessenger();
}, 6 * 3600_000);

it.skipIf(!RUN || (ONLY && ONLY !== 'parker'))('solve parker', async () => {
  (await import('./helpers/historical-solve-run')).solveParker();
}, 6 * 3600_000);
