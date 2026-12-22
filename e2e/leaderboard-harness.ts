/**
 * The real leaderboard handler in-process for the browser tests: the HTTP
 * layer, service, store and engine over the in-memory DynamoDB fake the
 * server tests use, with the verdicts from the REAL Rust verifier: the core's
 * WebAssembly module (the same code as the native verifier Lambda, through
 * the same check / verify protocol, core/src/mission/direct.rs). Nothing about
 * the API's behavior is mocked; variants only change the mission catalog
 * (in the verifier's mission data too) or the deployment config, as a real
 * deployment could.
 *
 * The module: CORE_WASM, else public/core/sendit_core.wasm (core/scripts/build-web.sh),
 * else the copy in the site build (dist/assets/sendit_core-*.wasm, what CI's UI jobs have).
 *
 * Built by Vite (SSR, like .dist-node/ephemeris-digest.js) so JSON resolves exactly as in the server bundle.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import missionData from '../core/data/mission-data.json' with { type: 'json' };
import type { Config } from '../server/leaderboard/config';
import { createEngine, type Invoke, type MissionDef, type VerifierReply } from '../server/leaderboard/engine';
import { FakeDynamo, LEADERBOARD_INDEXES } from '../server/leaderboard/fake-dynamo';
import { handle } from '../server/leaderboard/http';
import { Service } from '../server/leaderboard/service';
import { Store } from '../server/leaderboard/store';

/** server/leaderboard/test-kit.ts CONFIG (not imported: test-kit uses the TypeScript mission layer). */
const CONFIG: Config = {
  table: 'test',
  region: 'us-east-1',
  ipSalt: 'test-salt-0123456789',
  exposePlans: false,
  maxBodyBytes: 20_000,
  replayBudgetMs: 30_000,
  maxSteps: 250_000,
  maxBoardLimit: 100,
  maxRankCount: 10_000,
  playerLimits: [[6, 60], [60, 3600]],
  ipLimits: [[12, 60], [120, 3600]],
  readLimits: [[30, 60]],
  nameBlocklist: ['badword'],
};

export type Variant = 'normal' | 'mission-updated' | 'stricter-rules' | 'stricter-objectives';

type Def = MissionDef & { objectives: unknown[]; rules: Record<string, unknown> };

function catalog(v: Variant): Def[] {
  return (missionData.campaign as unknown as Def[]).map((m) => {
    if (m.id !== 'lunar-flyby') return m;
    switch (v) {
      case 'mission-updated':
        return { ...m, version: Number(m.version) + 1 }; // always newer than the page's copy
      case 'stricter-rules':
        return { ...m, rules: { ...m.rules, sites: ['cape-canaveral'] } };
      case 'stricter-objectives':
        return { ...m, objectives: [{ kind: 'flyby', body: 'moon', minAltitude: 100e3, maxAltitude: 500e3 }, ...m.objectives.slice(1)] };
      default:
        return m;
    }
  });
}

const ROOT = resolve(import.meta.dirname ?? '.', '..');

function wasmPath(): string {
  const env = process.env.CORE_WASM;
  if (env) return resolve(env);
  for (const dir of [resolve(ROOT, 'public/core'), resolve(ROOT, 'dist/assets'), resolve(process.cwd(), 'public/core'), resolve(process.cwd(), 'dist/assets')]) {
    if (!existsSync(dir)) continue;
    const f = readdirSync(dir).find((n) => /^sendit_core(-[\w-]+)?\.wasm$/.test(n));
    if (f) return resolve(dir, f);
  }
  throw new Error('leaderboard harness: no Rust core module (build it: sh core/scripts/build-web.sh, or pnpm build)');
}

interface Exports {
  memory: WebAssembly.Memory;
  alloc(n: number): number;
  dealloc(p: number, n: number): void;
  add_file(np: number, nl: number, p: number, l: number): void;
  verifier_new(): void;
  verifier_direct(p: number, l: number): number;
  report_ptr(): number;
  report_len(): number;
}

/** One verifier instance (its own module instance, so its own chunks and mission data). */
async function wasmVerifier(checkpoints: Uint8Array, data: string | null): Promise<Invoke> {
  const { instance } = await WebAssembly.instantiate(readFileSync(wasmPath()), { env: { on_step: () => 1 } });
  const x = instance.exports as unknown as Exports;
  const put = (b: Uint8Array): [number, number] => {
    const p = x.alloc(b.length);
    new Uint8Array(x.memory.buffer, p, b.length).set(b);
    return [p, b.length];
  };
  const enc = new TextEncoder();
  const file = (name: string, b: Uint8Array) => {
    const [np, nl] = put(enc.encode(name));
    const [p, l] = put(b);
    x.add_file(np, nl, p, l);
    x.dealloc(np, nl);
    x.dealloc(p, l);
  };
  file('checkpoints-1950-2100.bin', checkpoints);
  if (data !== null) file('mission-data.json', enc.encode(data));
  x.verifier_new();
  return async (req) => {
    const [p, l] = put(enc.encode(JSON.stringify(req)));
    x.verifier_direct(p, l);
    x.dealloc(p, l);
    const out = new TextDecoder().decode(new Uint8Array(x.memory.buffer, x.report_ptr(), x.report_len()));
    return JSON.parse(out) as VerifierReply;
  };
}

export interface Reply {
  status: number;
  headers: Record<string, string>;
  body: string;
}

/** `missions`: more missions than the campaign's, for the server's catalog and the verifier's data. */
export function makeLeaderboard(checkpoints: Uint8Array, o: { variant?: Variant; missions?: MissionDef[]; config?: Partial<Config>; now?: () => number } = {}) {
  const variant = o.variant ?? 'normal';
  const defs = [...catalog(variant), ...((o.missions ?? []) as Def[])];
  const verifier = wasmVerifier(checkpoints, variant === 'normal' && !o.missions ? null : JSON.stringify({ ...missionData, campaign: defs }));
  const engine = createEngine({ catalog: defs, invoke: async (req) => (await verifier)(req) });
  const config: Config = { ...CONFIG, ...o.config };
  const service = new Service({ engine, store: new Store(new FakeDynamo(LEADERBOARD_INDEXES), config.table), config, now: o.now });
  return async (method: string, url: string, headers: Record<string, string>, body: string | undefined): Promise<Reply> => {
    const u = new URL(url);
    const r = await handle(service, {
      rawPath: u.pathname,
      headers,
      queryStringParameters: Object.fromEntries(u.searchParams),
      body,
      isBase64Encoded: false,
      requestContext: { http: { method, sourceIp: '198.51.100.7' } },
    }, config.maxBodyBytes);
    return { status: r.statusCode, headers: r.headers, body: r.body };
  };
}
