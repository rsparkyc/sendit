/**
 * Solves the hypothetical L1 station's design, without burn errors (test/helpers/l1-solve-run.ts), into
 * test/fixtures/historical-designs.json (test/historical-repair.test.ts makes the shipped flight from it). Opt-in, needs the Rust core module:
 *
 *   SOLVE_L1=1 pnpm vitest run test/l1-solve.test.ts --silent=false
 */
import { it } from 'vitest';
import { testCoreUrl } from '../src/app/core-test-module';

const FS = 'node:fs';
const { existsSync } = (await import(/* @vite-ignore */ FS)) as { existsSync: (u: URL) => boolean };
const ENV = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};

it.skipIf(ENV.SOLVE_L1 !== '1' || !existsSync(testCoreUrl()))('solve the L1 station', async () => {
  const { solveL1 } = await import('./helpers/l1-solve-run');
  (await import('./helpers/dispersion-repair')).exact(() => solveL1((s) => console.log(s)));
}, 3600_000);
