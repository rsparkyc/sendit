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
 * Also the production path: the leaderboard service (engine.ts) over the
 * binary's direct invocations (ops check / verify, with a 6-chunk cache so
 * chunks are evicted and rebuilt): whole responses (status and body, ranks
 * included) must equal the frozen ones.
 *
 * Skipped unless LAMBDA_BIN is set (core/scripts/test.sh sets it):
 *   LAMBDA_BIN=core/target/release/lambda pnpm vitest run --config core/ts/vitest.config.ts core/ts/lambda-parity.vec.ts
 */
import { expect, it } from 'vitest';
import { CAMPAIGN } from '../../src/mission/campaign';
import { encodePlan, type MissionPlan } from '../../src/mission/plan';
import { PHYSICS_MODEL } from '../../src/mission/world';
import { carryOver, SEED_MODEL } from '../../src/mission/seeds';
import { initialMissionPlan } from '../../src/mission/objectives';
import { solutionPlan, SOLUTIONS } from '../../test/helpers/campaign-solutions';
import { createEngine } from '../../server/leaderboard/engine';
import { CONFIG, Harness } from '../../server/leaderboard/test-kit';
import { WORLD_FINGERPRINT } from '../../src/mission/world';
import { nativeLambda } from './native-lambda';
import { ADD, addFrozen, FREEZE, readFrozen, writeFrozen } from './frozen';

const BIN = process.env.LAMBDA_BIN;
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

it.skipIf(!BIN)('native Lambda verifier agrees with the frozen TypeScript leaderboard', async () => {
  const fp = WORLD_FINGERPRINT;
  const config = { ...CONFIG, maxSteps: 100_000, replayBudgetMs: 1e9, playerLimits: [[1e9, 60]] as const, ipLimits: [[1e9, 60]] as const, nameBlocklist: [] };
  // The binary's function URL route (the verdict part of the submit response).
  const rt = await nativeLambda(BIN!, { CHECKPOINTS: ASSET });
  // The production path: the leaderboard service over the binary's direct invocations (check, verify),
  // with a small chunk cache so evictions and rebuilds happen along the way.
  const prodRt = await nativeLambda(BIN!, { CHECKPOINTS: ASSET, MAX_CHUNKS: '6' });
  const prod = new Harness(config, { engine: createEngine({ invoke: prodRt.verifier }) });
  // The TypeScript leaderboard's response to every submission, frozen (core/fixtures/frozen/lambda-parity.json).
  type Answer = { name: string; status: number; body: Record<string, unknown> };
  const frozen = readFrozen<Answer[]>('lambda-parity');
  const subs: { name: string; body?: unknown; raw?: string; method?: string; path?: string }[] = [];
  const sub = (name: string, plan: string, id: string, version: string | number) => subs.push({ name, body: { missionId: id, missionVersion: version, plan, name: 'Parity' } });
  const enc = (name: string, p: MissionPlan, id: string, version: string) => {
    let s: string;
    try {
      s = encodePlan(carryOver(p));
    } catch {
      return; // the encoder refuses it: cannot be submitted
    }
    sub(name, s, id, version);
  };
  for (const m of CAMPAIGN) {
    const ver = String(m.version);
    for (const site of Object.keys(SOLUTIONS[m.id] ?? {})) {
      const base = solutionPlan(m, site, fp);
      const s = encodePlan(carryOver(base));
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
      const o = CAMPAIGN.find((x) => x.id === was) ?? CAMPAIGN[(CAMPAIGN.indexOf(m) + 1) % CAMPAIGN.length];
      sub(`${m.id}: plan for ${o.id}`, s, o.id, String(o.version));
      enc(`${m.id}: fresh plan`, initialMissionPlan(m, fp), m.id, ver);
    }
  }
  const m0 = CAMPAIGN[0];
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

  // The frozen answers are from the release of physics model 3. The references are sent as flights of this model with the
  // same errors (carryOver: model 4), so every verdict must be the same to the bit; only a version refusal
  // names the models, the plan's (older now) and the server's.
  const as3 = <T>(body: T): T => ((body as { error?: string }).error !== 'version-mismatch' ? body
    : JSON.parse([SEED_MODEL, PHYSICS_MODEL].reduce((s, n) => s.replaceAll(`model ${n} `, 'model 3 ').replaceAll(`"model":${n}`, '"model":3'), JSON.stringify(body)).replace('made for an older version', 'made for a different version')) as T);
  let accepted = 0;
  const mismatches: string[] = [];
  const made: Answer[] = [];
  if (!FREEZE && !ADD) expect(subs.map((s) => s.name)).toEqual(frozen.map((f) => f.name));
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
      if (FREEZE || ADD) {
        made.push({ name: s.name, status: pr.status, body: (FREEZE ? pr.body : as3(pr.body)) as Record<string, unknown> });
        continue;
      }
      try {
        expect({ status: pr.status, body: as3(pr.body) }).toStrictEqual({ status: ts.status, body: ts.body });
      } catch (e) {
        mismatches.push(`${s.name} (service over the verifier): ${(e as Error).message.slice(0, 2000)}`);
      }
      const rb = as3(JSON.parse(rs.body));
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
  if (FREEZE) {
    writeFrozen('lambda-parity', made);
    return;
  }
  if (ADD) {
    const byName = (xs: readonly Answer[]) => new Map(xs.map((x) => [x.name, x]));
    console.log('lambda-parity.json: added', addFrozen('lambda-parity', byName(frozen), byName(made), (all) => [...all.values()]));
    return;
  }
  console.log(`lambda parity: ${subs.length} submissions, ${accepted} accepted, ${mismatches.length} mismatches`);
  expect(mismatches).toEqual([]);
  expect(accepted).toBeGreaterThan(50);
}, 3_600_000);
