/**
 * The native leaderboard verifier (core/src/bin/lambda.rs) against the
 * TypeScript leaderboard's responses with the retired TypeScript replay
 * (server/leaderboard: http.ts + service.ts submit, over the in-memory
 * DynamoDB fake), frozen in core/fixtures/frozen/lambda-parity.json before the
 * TypeScript physics was deleted (never re-recorded to make a test pass). End
 * to end: the binary runs its real Lambda Runtime API loop against a local
 * stand-in of the Runtime API and gets the function URL events.
 *
 * Corpus: every campaign reference plan (mission x offered site) and, for
 * each mission's default site, rejected submissions (unknown mission, old
 * version, undecodable, data mismatch, rule violations, over budget, another
 * mission's plan, a fresh plan) and malformed requests.
 * Compared: HTTP status; error bodies exactly (error, message, detail);
 * accepted: mission, version, site and result (score, deltaV, missionTime,
 * digest) — the verified part of the TypeScript SubmitResponse (ranks and
 * the store stay in TypeScript).
 * Those answers are for the missions and references of the release of physics
 * model 3 (src/fixtures/release3.ts), so both sides run on that release's data.
 * The same submissions for the campaign physics model 5 was released with
 * (src/fixtures/release5.ts) have their answers in lambda-parity-model5.json, for that of
 * the release after it (release-high-apogee.ts) in lambda-parity-high-apogee.json, for that of
 * the last release of model 5 (release-six-sites.ts) in lambda-parity-six-sites.json, for that of
 * model 6 (release6.ts) in lambda-parity-model6.json, and for the campaign as it is now in lambda-parity-model7.json, all recorded from the binary.
 * Also the production path: the leaderboard service (engine.ts) over the
 * binary's direct invocations (ops check / verify, with a 6-chunk cache so
 * chunks are evicted and rebuilt): whole responses (status and body, ranks
 * included) must equal the frozen ones.
 *
 * They run at once, five at a time (Vitest's maxConcurrency): the time goes into the binaries, and each has its own two processes and its own service.
 *
 * Skipped unless LAMBDA_BIN is set (core/scripts/test.sh sets it):
 *   LAMBDA_BIN=core/target/release/lambda pnpm vitest run --config core/ts/vitest.config.ts core/ts/lambda-parity.vec.ts
 */
import { expect, it } from 'vitest';
import { CAMPAIGN } from '../../src/mission/campaign';
import { encodePlan, type MissionPlan } from '../../src/mission/plan';
import { PHYSICS_MODEL } from '../../src/mission/world';
import { initialMissionPlan, type CompleteMission } from '../../src/mission/objectives';
import { RELEASE3_CAMPAIGN, RELEASE3_MODEL } from '../../src/fixtures/release3';
import { RELEASE5_CAMPAIGN, RELEASE5_MODEL } from '../../src/fixtures/release5';
import { HIGH_APOGEE_CAMPAIGN, HIGH_APOGEE_MODEL } from '../../src/fixtures/release-high-apogee';
import { RELEASE6_CAMPAIGN, RELEASE6_MODEL } from '../../src/fixtures/release6';
import { SIX_SITES_CAMPAIGN, SIX_SITES_MODEL } from '../../src/fixtures/release-six-sites';
import { solutionPlan, SOLUTIONS, SOLUTIONS_HIGH_APOGEE, SOLUTIONS_MODEL3, SOLUTIONS_MODEL5, SOLUTIONS_MODEL6, SOLUTIONS_SIX_SITES, type Solution } from '../../test/helpers/campaign-solutions';
import { flownToEnd } from '../../test/helpers/hash-seeds';
import { createEngine, type EngineOptions } from '../../server/leaderboard/engine';
import { CONFIG, Harness } from '../../server/leaderboard/test-kit';
import { WORLD_FINGERPRINT } from '../../src/mission/world';
import { nativeLambda } from './native-lambda';
import { ADD, addFrozen, FREEZE, readFrozen, writeFrozen } from './frozen';

const BIN = process.env.LAMBDA_BIN;
const DATA3 = new URL('../fixtures/frozen/mission-data-model3.json', import.meta.url).pathname;
const DATA5 = new URL('../fixtures/frozen/mission-data-model5.json', import.meta.url).pathname;
const DATA_HIGH_APOGEE = new URL('../fixtures/frozen/mission-data-high-apogee.json', import.meta.url).pathname;
const DATA_MODEL6 = new URL('../fixtures/frozen/mission-data-model6.json', import.meta.url).pathname;
const DATA_SIX_SITES = new URL('../fixtures/frozen/mission-data-six-sites.json', import.meta.url).pathname;
const ASSET = new URL('../../src/data/checkpoints-1950-2100.bin', import.meta.url).pathname;

interface Ev {
  rawPath: string;
  headers: Record<string, string>;
  body?: string;
  isBase64Encoded: boolean;
  requestContext: { http: { method: string; sourceIp: string } };
}
interface Res {
  statusCode: number;
  body: string;
}

interface Release {
  /** The frozen file, and whether it may be recorded again (FREEZE=1, for a deliberate mission change) or added to (scripts/add-frozen.sh). */
  readonly file: string;
  readonly open: boolean;
  readonly campaign: readonly CompleteMission[];
  readonly references: Record<string, Record<string, Solution>>;
  /** Physics model of its plans, and what makes one a flight that can be submitted. */
  readonly model: number;
  readonly flown: (p: MissionPlan) => MissionPlan;
  /** The verifier's environment, and the service's catalog and physics (none: what the core embeds). */
  readonly env: Record<string, string>;
  readonly service: Pick<EngineOptions, 'catalog' | 'physics'>;
}

it.concurrent.skipIf(!BIN)('native Lambda verifier agrees with the frozen TypeScript leaderboard', () => parity({
  file: 'lambda-parity', open: false, campaign: RELEASE3_CAMPAIGN, references: SOLUTIONS_MODEL3, model: RELEASE3_MODEL, flown: (p) => p,
  env: { MISSION_DATA: DATA3 }, service: { catalog: RELEASE3_CAMPAIGN, physics: { model: RELEASE3_MODEL, fingerprint: WORLD_FINGERPRINT } },
}), 3_600_000);

it.concurrent.skipIf(!BIN)('native Lambda verifier gives the frozen answers for the campaign physics model 5 was released with', () => parity({
  file: 'lambda-parity-model5', open: false, campaign: RELEASE5_CAMPAIGN, references: SOLUTIONS_MODEL5, model: RELEASE5_MODEL, flown: flownToEnd,
  env: { MISSION_DATA: DATA5 }, service: { catalog: RELEASE5_CAMPAIGN, physics: { model: RELEASE5_MODEL, fingerprint: WORLD_FINGERPRINT } },
}), 3_600_000);

it.concurrent.skipIf(!BIN)('native Lambda verifier gives the frozen answers for the campaign of the release after it', () => parity({
  file: 'lambda-parity-high-apogee', open: false, campaign: HIGH_APOGEE_CAMPAIGN, references: SOLUTIONS_HIGH_APOGEE, model: HIGH_APOGEE_MODEL, flown: flownToEnd,
  env: { MISSION_DATA: DATA_HIGH_APOGEE }, service: { catalog: HIGH_APOGEE_CAMPAIGN, physics: { model: HIGH_APOGEE_MODEL, fingerprint: WORLD_FINGERPRINT } },
}), 3_600_000);

it.concurrent.skipIf(!BIN)('native Lambda verifier gives the frozen answers for the campaign of the last release of model 5', () => parity({
  file: 'lambda-parity-six-sites', open: false, campaign: SIX_SITES_CAMPAIGN, references: SOLUTIONS_SIX_SITES, model: SIX_SITES_MODEL, flown: flownToEnd,
  env: { MISSION_DATA: DATA_SIX_SITES }, service: { catalog: SIX_SITES_CAMPAIGN, physics: { model: SIX_SITES_MODEL, fingerprint: WORLD_FINGERPRINT } },
}), 3_600_000);

it.concurrent.skipIf(!BIN)('native Lambda verifier gives the frozen answers for the campaign of model 6', () => parity({
  file: 'lambda-parity-model6', open: false, campaign: RELEASE6_CAMPAIGN, references: SOLUTIONS_MODEL6, model: RELEASE6_MODEL, flown: flownToEnd,
  env: { MISSION_DATA: DATA_MODEL6 }, service: { catalog: RELEASE6_CAMPAIGN, physics: { model: RELEASE6_MODEL, fingerprint: WORLD_FINGERPRINT } },
}), 3_600_000);

it.concurrent.skipIf(!BIN)('native Lambda verifier gives the frozen answers for the campaign as it is now', () => parity({
  file: 'lambda-parity-model7', open: true, campaign: CAMPAIGN, references: SOLUTIONS, model: PHYSICS_MODEL, flown: flownToEnd, env: {}, service: {},
}), 3_600_000);

async function parity(release: Release): Promise<void> {
  const { file, campaign, references } = release;
  const freeze = FREEZE && release.open, add = ADD && release.open;
  const fp = WORLD_FINGERPRINT;
  const config = { ...CONFIG, maxSteps: 100_000, replayBudgetMs: 1e9, playerLimits: [[1e9, 60]] as const, ipLimits: [[1e9, 60]] as const, nameBlocklist: [] };
  // The binary's function URL route (the verdict part of the submit response).
  const rt = await nativeLambda(BIN!, { CHECKPOINTS: ASSET, ...release.env });
  // The production path: the leaderboard service over the binary's direct invocations (check, verify),
  // with a small chunk cache so evictions and rebuilds happen along the way.
  const prodRt = await nativeLambda(BIN!, { CHECKPOINTS: ASSET, MAX_CHUNKS: '6', ...release.env });
  const prod = new Harness(config, { engine: createEngine({ invoke: prodRt.verifier, ...release.service }) });
  // The leaderboard's response to every submission, frozen (core/fixtures/frozen).
  type Answer = { name: string; status: number; body: Record<string, unknown> };
  const frozen = freeze ? [] : readFrozen<Answer[]>(file);
  const subs: { name: string; body?: unknown; raw?: string; method?: string; path?: string }[] = [];
  const sub = (name: string, plan: string, id: string, version: string | number) => subs.push({ name, body: { missionId: id, missionVersion: version, plan, name: 'Parity' } });
  const enc = (name: string, p: MissionPlan, id: string, version: string) => {
    let s: string;
    try {
      s = encodePlan(release.flown(p));
    } catch {
      return; // the encoder refuses it: cannot be submitted
    }
    sub(name, s, id, version);
  };
  for (const m of campaign) {
    const ver = String(m.version);
    for (const site of Object.keys(references[m.id] ?? {})) {
      const base = solutionPlan(m, site, fp, references);
      const s = encodePlan(release.flown(base));
      sub(`${m.id}/${site}`, s, m.id, ver);
      if (site !== (m.start.kind === 'launch' ? m.start.site : '')) continue;
      sub(`${m.id}: numeric version`, s, m.id, m.version);
      sub(`${m.id}: old version`, s, m.id, String(m.version - 1));
      sub(`${m.id}: unknown mission`, s, m.id + 'x', ver);
      sub(`${m.id}: truncated plan`, encodePlan(base).slice(0, -3), m.id, ver); // as frozen (the decoder's message names the field it stopped in)
      sub(`${m.id}: not a plan`, 'not a plan', m.id, ver);
      enc(`${m.id}: data mismatch`, { ...base, data: '00000000' }, m.id, ver);
      enc(`${m.id}: rtol`, { ...base, rtol: 1e-9 }, m.id, ver);
      enc(`${m.id}: heavier`, { ...base, spacecraft: { ...base.spacecraft, wetMass: base.spacecraft.wetMass + 1 } }, m.id, ver);
      const lastB = base.burns[base.burns.length - 1];
      const extra = { ...lastB, start: lastB.start + lastB.duration + 600, duration: 30, direction: [0, 0, 1] as [number, number, number] };
      if (extra.start + 30 < base.duration) enc(`${m.id}: extra burn`, { ...base, burns: [...base.burns, extra] }, m.id, ver);
      // The next mission, or the one that was next when this was frozen: a new mission between two others changes neither's answers.
      const was = frozen.find((f) => f.name.startsWith(`${m.id}: plan for `))?.name.slice(`${m.id}: plan for `.length);
      const o = campaign.find((x) => x.id === was) ?? campaign[(campaign.indexOf(m) + 1) % campaign.length];
      sub(`${m.id}: plan for ${o.id}`, s, o.id, String(o.version));
      enc(`${m.id}: fresh plan`, { ...initialMissionPlan(m, fp), model: release.model }, m.id, ver);
    }
  }
  const m0 = campaign[0];
  const ok0 = { missionId: m0.id, missionVersion: String(m0.version), plan: 'x', name: 'Parity', secret: 'parity'.padEnd(43, 'x') };
  subs.push(
    { name: 'not json', raw: '{nope' },
    { name: 'array body', body: [1] },
    { name: 'extra field', body: { ...ok0, score: 1 } },
    { name: 'missing field', body: { missionId: m0.id } },
    { name: 'bad secret', body: { ...ok0, secret: 'short' } },
    { name: 'too large', raw: 'x'.repeat(config.maxBodyBytes + 1) },
    { name: 'GET submit', method: 'GET', body: ok0 },
    { name: 'unknown route', path: '/api/leaderboard/nope', body: ok0 },
  );
  // In the frozen order, new missions last. The answers show each player, so the players are numbered in that order too.
  const place = new Map(frozen.map((f, i) => [f.name, i]));
  subs.sort((a, b) => (place.get(a.name) ?? Infinity) - (place.get(b.name) ?? Infinity) || 0); // (two new ones: Infinity - Infinity)
  subs.forEach((s, i) => {
    if (s.body && 'plan' in (s.body as object) && !('secret' in (s.body as object))) s.body = { ...(s.body as object), secret: `parity${i}`.padEnd(43, 'x') };
  });

  let accepted = 0;
  const mismatches: string[] = [];
  const made: Answer[] = [];
  if (!freeze && !add) expect(subs.map((s) => s.name)).toEqual(frozen.map((f) => f.name));
  try {
    for (const [i, s] of subs.entries()) {
      const method = s.method ?? 'POST';
      const path = s.path ?? '/api/leaderboard/submit';
      const raw = s.raw ?? JSON.stringify(s.body);
      const ip = '203.0.113.7';
      const ts = frozen[i];
      const ev: Ev = { rawPath: path, headers: { 'content-type': 'application/json' }, body: raw, isBase64Encoded: false, requestContext: { http: { method, sourceIp: '198.51.100.1' } } };
      const rs = (await rt.invoke(ev)) as Res;
      const pr = await prod.call(method, path, { raw, ip });
      // FREEZE=1 re-records the service's answers (a deliberate mission change); git diff must show only those.
      if (freeze || add) {
        made.push({ name: s.name, status: pr.status, body: pr.body as Record<string, unknown> });
        continue;
      }
      try {
        expect({ status: pr.status, body: pr.body }).toStrictEqual({ status: ts.status, body: ts.body });
      } catch (e) {
        mismatches.push(`${s.name} (service over the verifier): ${(e as Error).message.slice(0, 2000)}`);
      }
      const rb = JSON.parse(rs.body);
      const want = ts.status === 200 ? { mission: ts.body.mission, version: ts.body.version, site: ts.body.site, result: ts.body.result } : ts.body;
      if (ts.status === 200) accepted++;
      try {
        expect({ status: rs.statusCode, body: rb }).toStrictEqual({ status: ts.status, body: want });
      } catch (e) {
        mismatches.push(`${s.name}: ${(e as Error).message.slice(0, 2000)}`);
      }
    }
    // Base64 bodies (function URLs may deliver them so): same verdict as the plain body.
    const b64 = (await rt.invoke({ rawPath: '/api/leaderboard/submit', headers: {}, body: Buffer.from(JSON.stringify(subs[0].body)).toString('base64'), isBase64Encoded: true, requestContext: { http: { method: 'POST', sourceIp: '198.51.100.1' } } })) as Res;
    expect(b64.statusCode).toBe(200);
  } finally {
    rt.close();
    prodRt.close();
  }
  if (freeze) {
    writeFrozen(file, made);
    return;
  }
  if (add) {
    const byName = (xs: readonly Answer[]) => new Map(xs.map((x) => [x.name, x]));
    console.log(`${file}.json: added`, addFrozen(file, byName(frozen), byName(made), (all) => [...all.values()]));
    return;
  }
  console.log(`${file}: ${subs.length} submissions, ${accepted} accepted, ${mismatches.length} mismatches`);
  expect(mismatches).toEqual([]);
  expect(accepted).toBeGreaterThan(50);
}
