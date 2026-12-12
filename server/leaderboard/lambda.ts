/**
 * Lambda entry point (bundled to dist-server/leaderboard/handler.mjs).
 *
 * Module scope is kept across warm invocations. The verdict on a plan comes
 * from the Rust verifier function (VERIFIER_FUNCTION, infra/leaderboard-rust.yaml),
 * invoked synchronously; this function keeps HTTP, the store, ranks, rate
 * limits and names. The read role never invokes it.
 */
import { configFromEnv } from './config';
import { credentialsFromEnv, HttpDynamo } from './dynamo';
import { createEngine, type Invoke } from './engine';
import { handle, type Role, type UrlEvent, type UrlResponse } from './http';
import { lambdaInvoke } from './lambda-invoke';
import { MissionStore } from './missions';
import { Service } from './service';
import { Store } from './store';

const config = configFromEnv(process.env);
const fn = process.env.VERIFIER_FUNCTION;
const invoke: Invoke = fn
  ? lambdaInvoke({ region: config.region, functionName: fn, creds: () => credentialsFromEnv(process.env), timeoutMs: config.replayBudgetMs })
  : () => Promise.reject(new Error('VERIFIER_FUNCTION is not set'));
const engine = createEngine({ invoke });
const db = new HttpDynamo(config.region, () => credentialsFromEnv(process.env));
const service = new Service({ engine, store: new Store(db, config.table), config, missions: new MissionStore(db, config.table) });
const role: Role = process.env.ROLE === 'submit' || process.env.ROLE === 'read' ? process.env.ROLE : 'all';

const log = (o: Record<string, unknown>) => console.log(JSON.stringify(o));
log({ level: 'info', msg: 'cold start', role, physics: engine.physicsVersion, verifier: fn ?? null, missions: engine.missions().map((m) => `${m.id}@${m.version}`) });

export async function handler(ev: UrlEvent): Promise<UrlResponse> {
  return handle(service, ev, config.maxBodyBytes, log, role);
}
