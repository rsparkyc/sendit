/**
 * Stored missions (#137) against the REAL verifier: the leaderboard service
 * (HTTP layer, missions.ts, the in-memory table) with its verdicts from the
 * core's WebAssembly module (verifier_direct, the same direct() as the native
 * verifier Lambda), which receives the stored mission's definition inline.
 *
 * Seeds the hypothetical Earth–Moon L1 station as the first stored mission,
 * as an operator would (save-mission.ts, plan given as a share link): the
 * server replays it within the submit path's step budget and stores it.
 * Not against production: everything here is in memory.
 *
 * Run by core/scripts/test.sh with CORE_WASM (skipped without it).
 */
import { existsSync } from 'node:fs';
import { expect, it } from 'vitest';
import solved from '../../src/mission/data/historical-plans.json';
import { HISTORICAL_FACTS } from '../../src/mission/historical';
import { vehicleSpec } from '../../src/mission/vehicles';
import type { Config } from '../../server/leaderboard/config';
import { createEngine, type VerifierReply } from '../../server/leaderboard/engine';
import { FakeDynamo, LEADERBOARD_INDEXES } from '../../server/leaderboard/fake-dynamo';
import { handle, type UrlEvent } from '../../server/leaderboard/http';
import { MissionStore } from '../../server/leaderboard/missions';
import { saveMission, saveRequestOf } from '../../server/leaderboard/save-mission';
import { Service } from '../../server/leaderboard/service';
import { Store } from '../../server/leaderboard/store';
import { wasmVerifier } from './wasm-verifier';

const ENV = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
const WASM = ENV.CORE_WASM ?? '';
const L1 = (solved as unknown as Record<string, { plan: string; digest: string }>)['l1-station'];

/** The production submit function's settings (infra/leaderboard.yaml), as far as a save uses them. */
const CONFIG: Config = {
  table: 'test',
  region: 'us-east-1',
  ipSalt: 'test-salt-0123456789',
  exposePlans: false,
  maxBodyBytes: 20_000,
  replayBudgetMs: 45_000,
  maxSteps: 100_000,
  maxBoardLimit: 100,
  maxRankCount: 10_000,
  playerLimits: [[6, 60]],
  ipLimits: [[12, 60]],
  readLimits: [[30, 60]],
  nameBlocklist: [],
};

it.skipIf(!WASM || !existsSync(WASM))('the L1 station is saved as the first stored mission, replayed by the core', async () => {
  const verifier = await wasmVerifier(WASM);
  const engine = createEngine({ invoke: async (req) => verifier(req) as unknown as VerifierReply });
  const db = new FakeDynamo(LEADERBOARD_INDEXES);
  const missions = new MissionStore(db, CONFIG.table);
  const now = Date.UTC(2026, 11, 11);
  const service = new Service({ engine, store: new Store(db, CONFIG.table), config: CONFIG, now: () => now, missions });
  const invoke = (ev: UrlEvent) => handle(service, ev, CONFIG.maxBodyBytes, () => {}, 'submit');

  const f = HISTORICAL_FACTS['l1-station'];
  const file = { id: 'l1-station', title: f.title, vehicle: vehicleSpec(f.vehicle).name, description: f.description, note: f.caveat, hypothetical: true, plan: `https://sendit.example/#m=historical-l1-station&p=${L1.plan}` };
  const r = await saveMission(saveRequestOf(file), invoke);
  console.log(`L1 station stored: ${JSON.stringify(r.mission.result)}, physics ${r.mission.physics}`);
  expect(r.created).toBe(true);
  expect(r.mission).toMatchObject({ id: 'l1-station', version: 1, plan: L1.plan, physics: engine.physicsVersion });
  // The server's replay is the one the plan was solved with (src/mission/data/historical-plans.json), bit for bit.
  expect(r.mission.result.digest).toBe(L1.digest);
  expect((await missions.list()).map((m) => m.id)).toEqual(['l1-station']);

  // The same plan with an objective it does not meet is refused, and the stored mission stays as it was.
  const strict = saveRequestOf({ ...file, objectives: [{ kind: 'orbit', body: 'moon', periapsis: [1.8e6, 2.0e6], apoapsis: [1.8e6, 2.2e6], revolutions: 1 }] });
  await expect(saveMission(strict, invoke)).rejects.toThrow(/objectives-not-met/);
  expect((await missions.get('l1-station'))?.version).toBe(1);

  // A campaign mission's id cannot be saved (its definition would be replaced inline).
  await expect(saveMission(saveRequestOf({ ...file, id: 'lunar-flyby' }), invoke)).rejects.toThrow(/campaign mission/);
}, 600_000);
