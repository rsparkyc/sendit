/**
 * Adds a new mission's case to src/fixtures/core-check.json, the results the check page (check.html) and
 * src/app/core-engine.test.ts hold every engine to. Only with FREEZE=add, which scripts/add-frozen.sh sets; the
 * cases already there must come out as they are (src/fixtures/frozen-add.ts).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { compileCore, CoreEngine } from '../../src/app/core-engine';
import { CAMPAIGN, WORLD_FINGERPRINT } from '../../src/app/mission-layer';
import { canonicalDigest } from '../../src/fixtures/canonical';
import { checkCases } from '../../src/fixtures/check-cases';
import { addOnly } from '../../src/fixtures/frozen-add';
import { ADD } from './frozen';

const FILE = new URL('../../src/fixtures/core-check.json', import.meta.url);
type Pin = { digest: string; full: string };

it.skipIf(!ADD)('adds the check page\'s cases of new missions', async () => {
  const asset = new Uint8Array(readFileSync(new URL('../../src/data/checkpoints-1950-2100.bin', import.meta.url)));
  const engine = await CoreEngine.create(await compileCore(new Uint8Array(readFileSync(process.env.CORE_WASM!))), asset);
  const file = JSON.parse(readFileSync(FILE, 'utf8')) as { data: string; cases: Record<string, Pin> };
  expect(file.data).toBe(WORLD_FINGERPRINT);
  const made = new Map<string, Pin>();
  for (const c of checkCases(WORLD_FINGERPRINT)) {
    const r = engine.replayFull(c.plan, c.missionId, CAMPAIGN.find((m) => m.id === c.missionId) ?? null, 6);
    made.set(c.name, { digest: r.result.digest, full: await canonicalDigest({ result: r.result, evaluation: r.evaluation, samples: r.samples }) });
  }
  const before = Object.keys(file.cases);
  const all = addOnly('core-check.json', new Map(Object.entries(file.cases)), made);
  if (all.size > before.length) writeFileSync(FILE, `${JSON.stringify({ ...file, cases: Object.fromEntries(all) }, null, 1)}\n`);
  console.log('core-check.json: added', [...all.keys()].slice(before.length));
});
