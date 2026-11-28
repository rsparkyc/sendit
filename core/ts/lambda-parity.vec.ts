/**
 * The native leaderboard verifier (core/src/bin/lambda.rs) against the
 * TypeScript leaderboard (server/leaderboard: http.ts + service.ts submit,
 * over the in-memory DynamoDB fake, real replay), end to end: the binary runs
 * its real Lambda Runtime API loop against a local stand-in of the Runtime API
 * and gets the same function URL events as the TypeScript handler.
 *
 * Corpus: every campaign reference plan (mission x offered site) and, for
 * each mission's default site, rejected submissions (unknown mission, old
 * version, undecodable, data mismatch, rule violations, over budget, another
 * mission's plan, a fresh plan) and malformed requests.
 * Compared: HTTP status; error bodies exactly (error, message, detail);
 * accepted: mission, version, site and result (score, deltaV, missionTime,
 * digest) — the verified part of the TypeScript SubmitResponse (ranks and
 * the store stay in TypeScript).
 *
 * Skipped unless LAMBDA_BIN is set (core/scripts/test.sh sets it):
 *   LAMBDA_BIN=core/target/release/lambda pnpm vitest run --config core/ts/vitest.config.ts core/ts/lambda-parity.vec.ts
 */
import { spawn } from 'node:child_process';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { CAMPAIGN } from '../../src/mission/campaign';
import { encodePlan, makePlan, type MissionPlan } from '../../src/mission/plan';
import { initialMissionPlan } from '../../src/mission/objectives';
import { solutionPlan, SOLUTIONS } from '../../test/helpers/campaign-solutions';
import { createEngine } from '../../server/leaderboard/engine';
import { CONFIG, Harness } from '../../server/leaderboard/test-kit';

const BIN = process.env.LAMBDA_BIN;
const ASSET = new URL('../../src/physics/data/checkpoints-1950-2100.bin', import.meta.url).pathname;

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

/** A local Lambda Runtime API: hands out the queued events, collects the responses. */
async function runtime(bin: string) {
  const waiting: ((ev: [string, Ev]) => void)[] = [];
  const queue: [string, Ev][] = [];
  const pending = new Map<string, (r: Res) => void>();
  let n = 0;
  const read = (req: IncomingMessage) => new Promise<string>((ok) => {
    let s = '';
    req.setEncoding('utf8').on('data', (c) => (s += c)).on('end', () => ok(s));
  });
  const server = createServer(async (req, res) => {
    const body = await read(req);
    if (req.method === 'GET' && req.url === '/2018-06-01/runtime/invocation/next') {
      const [id, ev] = await new Promise<[string, Ev]>((ok) => (queue.length ? ok(queue.shift()!) : waiting.push(ok)));
      const text = JSON.stringify(ev);
      res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text), 'lambda-runtime-aws-request-id': id, 'lambda-runtime-deadline-ms': String(Date.now() + 60_000) });
      res.end(text);
      return;
    }
    const m = /^\/2018-06-01\/runtime\/invocation\/([^/]+)\/response$/.exec(req.url ?? '');
    if (req.method === 'POST' && m && pending.has(m[1])) {
      pending.get(m[1])!(JSON.parse(body));
      pending.delete(m[1]);
      res.writeHead(202, { 'content-type': 'application/json' }).end('{"status":"OK"}');
      return;
    }
    res.writeHead(404).end(`unexpected ${req.method} ${req.url}: ${body}`);
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const port = (server.address() as AddressInfo).port;
  const proc = spawn(bin, [], { env: { ...process.env, AWS_LAMBDA_RUNTIME_API: `127.0.0.1:${port}`, CHECKPOINTS: ASSET }, stdio: ['ignore', 'inherit', 'pipe'] });
  let stderr = '';
  proc.stderr.setEncoding('utf8').on('data', (c) => (stderr = (stderr + c).slice(-4000)));
  const exited = new Promise<never>((_, no) => proc.on('exit', (c) => no(new Error(`lambda exited ${c}: ${stderr}`))));
  return {
    invoke(ev: Ev): Promise<Res> {
      const id = `req-${++n}`;
      const r = new Promise<Res>((ok) => pending.set(id, ok));
      const w = waiting.shift();
      if (w) w([id, ev]);
      else queue.push([id, ev]);
      return Promise.race([r, exited]);
    },
    close() {
      proc.kill();
      server.close();
    },
  };
}

it.skipIf(!BIN)('native Lambda verifier agrees with the TypeScript leaderboard', async () => {
  const engine = createEngine({ checkpoints: new Uint8Array(readFileSync(ASSET)) });
  const fp = engine.fingerprint;
  const config = { ...CONFIG, maxSteps: 100_000, replayBudgetMs: 1e9, playerLimits: [[1e9, 60]] as const, ipLimits: [[1e9, 60]] as const, nameBlocklist: [] };
  const h = new Harness(config, { engine });
  const rt = await runtime(BIN!);
  let player = 0;
  const secret = () => `parity${player++}`.padEnd(43, 'x');
  const subs: { name: string; body?: unknown; raw?: string; method?: string; path?: string }[] = [];
  const sub = (name: string, plan: string, id: string, version: string | number) => subs.push({ name, body: { missionId: id, missionVersion: version, plan, name: 'Parity', secret: secret() } });
  const enc = (name: string, p: MissionPlan, id: string, version: string) => {
    let s: string;
    try {
      s = encodePlan(p);
    } catch {
      return; // the encoder refuses it: cannot be submitted
    }
    sub(name, s, id, version);
  };
  for (const m of CAMPAIGN) {
    const ver = String(m.version);
    for (const site of Object.keys(SOLUTIONS[m.id] ?? {})) {
      const base = solutionPlan(m, site, fp);
      const s = encodePlan(base);
      sub(`${m.id}/${site}`, s, m.id, ver);
      if (site !== (m.start.kind === 'launch' ? m.start.site : '')) continue;
      sub(`${m.id}: numeric version`, s, m.id, m.version);
      sub(`${m.id}: old version`, s, m.id, String(m.version - 1));
      sub(`${m.id}: unknown mission`, s, m.id + 'x', ver);
      sub(`${m.id}: truncated plan`, s.slice(0, -3), m.id, ver);
      sub(`${m.id}: not a plan`, 'not a plan', m.id, ver);
      enc(`${m.id}: data mismatch`, { ...base, data: '00000000' }, m.id, ver);
      enc(`${m.id}: rtol`, { ...base, rtol: 1e-9 }, m.id, ver);
      enc(`${m.id}: heavier`, { ...base, spacecraft: { ...base.spacecraft, wetMass: base.spacecraft.wetMass + 1 } }, m.id, ver);
      const lastB = base.burns[base.burns.length - 1];
      const extra = { ...lastB, start: lastB.start + lastB.duration + 600, duration: 30, direction: [0, 0, 1] as [number, number, number] };
      if (extra.start + 30 < base.duration) enc(`${m.id}: extra burn`, makePlan({ ...base, burns: [...base.burns, extra] }), m.id, ver);
      const o = CAMPAIGN[(CAMPAIGN.indexOf(m) + 1) % CAMPAIGN.length];
      sub(`${m.id}: plan for ${o.id}`, s, o.id, String(o.version));
      enc(`${m.id}: fresh plan`, initialMissionPlan(m, fp), m.id, ver);
    }
  }
  const m0 = CAMPAIGN[0];
  const ok0 = { missionId: m0.id, missionVersion: String(m0.version), plan: 'x', name: 'Parity', secret: secret() };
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

  let accepted = 0;
  const mismatches: string[] = [];
  try {
    for (const s of subs) {
      const method = s.method ?? 'POST';
      const path = s.path ?? '/api/leaderboard/submit';
      const raw = s.raw ?? JSON.stringify(s.body);
      const ts = await h.call(method, path, { raw });
      const ev: Ev = { rawPath: path, headers: { 'content-type': 'application/json' }, body: raw, isBase64Encoded: false, requestContext: { http: { method, sourceIp: '198.51.100.1' } } };
      const rs = await rt.invoke(ev);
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
    const b64 = await rt.invoke({ rawPath: '/api/leaderboard/submit', headers: {}, body: Buffer.from(JSON.stringify(subs[0].body)).toString('base64'), isBase64Encoded: true, requestContext: { http: { method: 'POST', sourceIp: '198.51.100.1' } } });
    expect(b64.statusCode).toBe(200);
  } finally {
    rt.close();
  }
  console.log(`lambda parity: ${subs.length} submissions, ${accepted} accepted, ${mismatches.length} mismatches`);
  expect(mismatches).toEqual([]);
  expect(accepted).toBeGreaterThan(50);
}, 3_600_000);
