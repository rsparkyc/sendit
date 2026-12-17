/**
 * Repairs the historical plans for physics model 3 (burn execution errors; issue #167):
 * test/helpers/historical-repair-run.ts. Opt-in, needs the Rust core module:
 *
 *   REPAIR_HISTORICAL=1 ONLY=messenger pnpm vitest run test/historical-repair.test.ts --silent=false
 *
 * ONLY is messenger, parker or l1-station. Each run rewrites that entry of
 * src/mission/data/historical-plans.json from the stored plan: run each once.
 */
import { it } from 'vitest';
import { testCoreUrl } from '../src/app/core-test-module';

const FS = 'node:fs';
const { existsSync } = (await import(/* @vite-ignore */ FS)) as { existsSync: (u: URL) => boolean };
const ENV = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
const RUN = ENV.REPAIR_HISTORICAL === '1' && existsSync(testCoreUrl());
const log = (s: string) => console.log(s);

for (const id of ['messenger', 'parker'] as const) {
  it.skipIf(!RUN || ENV.ONLY !== id)(`repair ${id}`, async () => {
    (await import('./helpers/historical-repair-run')).repairHistorical(id, log);
  }, 6 * 3600_000);
}

it.skipIf(!RUN || ENV.ONLY !== 'l1-station')('repair l1-station', async () => {
  (await import('./helpers/historical-repair-run')).repairL1(log);
}, 6 * 3600_000);
