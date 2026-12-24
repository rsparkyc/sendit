/**
 * The server unit tests' stand-in verifier against the real one (#57).
 *
 * The leaderboard's unit tests (server/leaderboard/test-kit.ts) answer the
 * verifier protocol (engine.ts VerifierRequest / VerifierReply) with a
 * TypeScript stand-in, check-engine.ts `tsInvoke`, so they run in
 * milliseconds. Production answers it with the Rust core
 * (core/src/mission/direct.rs, behind the verifier Lambda). This test sends
 * the same requests to both, the core through its WebAssembly module's
 * existing exports (verifier_new / verifier_direct: the same direct()
 * as the native Lambda), and fails on any difference in the reply.
 *
 * What the stand-in computes itself, and is compared exactly (the whole
 * reply: physics, ok, error, message, detail, site):
 *  - the mission catalog and version check (unknown-mission, mission-version);
 *  - strict decoding and plan validation (invalid-plan);
 *  - the physics / data version check (version-mismatch, and allowVersionMismatch);
 *  - the leaderboard rules: checkPlanConformance plus the server rules
 *    (rule-violation with detail.issues);
 *  - the site a plan files under, and op "check".
 * What it delegates: the flight. Its `fly` is supplied by the test (test-kit's
 * fakeFly, no physics), so score, deltaV, missionTime, digest, objectives and
 * steps are not the stand-in's own. Here `fly` hands back the core's own
 * flight for the same request, so what is compared on a flown verdict
 * (success, objectives not met, step limit) is everything the stand-in does
 * around the flight: that it flies exactly when the core does, the site, and
 * how it passes the flight on (status, the fields, ms dropped).
 * Not mirrored at all: 'site-mismatch' (not part of this protocol: only the
 * core's Verifier.verify, the function URL route, files a plan under a
 * caller-given site); malformed requests ('bad-request': the stand-in takes a
 * typed request, see KNOWN_DIFFERENCES); a verifier that does not answer
 * (the stand-in throws on a 'timeout' flight, the core has no wall clock).
 *
 * KNOWN_DIFFERENCES lists cases where the two sides disagree today, each with
 * an issue: the test stays green on them but fails on any new disagreement,
 * and on a known one that goes away (so the entry is removed with the fix).
 *
 * Run by core/scripts/test.sh with CORE_WASM (skipped without it).
 */
import { existsSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { expect, it } from 'vitest';
import missionData from '../../core/data/mission-data.json';
import { CAMPAIGN } from '../../src/mission/campaign';
import { launchToParams } from '../../src/mission/launch';
import { initialMissionPlan, type CompleteMission, type MissionDefinition } from '../../src/mission/objectives';
import { encodePlan, makePlan, type MissionPlan } from '../../src/mission/plan';
import { PHYSICS_MODEL, WORLD_FINGERPRINT } from '../../src/mission/world';
import { createEngine, tsInvoke, type Verdict } from '../../server/leaderboard/check-engine';
import type { VerifierRequest } from '../../server/leaderboard/engine';
import { flownSolution, solutionPlan as unflownSolution, SOLUTIONS, SOLUTIONS_MODEL3 } from '../../test/helpers/campaign-solutions';
import { wasmVerifier } from './wasm-verifier';

const ENV = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
const WASM = ENV.CORE_WASM ?? '';
const DAY = 86400;

/**
 * Case name -> why the two sides differ (and the issue filed for it). Empty
 * when they agree everywhere.
 */
const KNOWN_DIFFERENCES: Record<string, string> = {
  // #68: rules.launchOnly: false. The core keeps launchOnly as a bool (false: the mission says nothing, so the
  // server's launch-only default applies); the stand-in counts any launchOnly as the mission saying it. No campaign mission has it.
  'launch-optional mission: state start': '#68',
  // #69: the stand-in takes a typed request and does not answer malformed ones with bad-request.
  'bad request: unknown op': '#69',
  'bad request: no plan': '#69',
  'bad request: numeric version': '#69',
};

/* eslint-disable @typescript-eslint/no-explicit-any */
interface Case {
  readonly name: string;
  /** 'campaign': the built-in catalog on both sides; 'synthetic': SYNTHETIC on both. */
  readonly catalog: 'campaign' | 'synthetic';
  readonly req: any;
  /** The core's reply kind the case is there for: 'ok', 'flight:<status>/<success>' or the error code. */
  readonly expects: string;
}

const T0 = (Date.UTC(2027, 0, 10, 12) - Date.UTC(2000, 0, 1, 12)) / 1000 + 69.184;
const CRAFT = { wetMass: 3000, dryMass: 1200, engines: [{ thrust: 400, isp: 320 }] };
const SCORING = { deltaVRef: 3000, deltaVWeight: 1, timeRef: 5 * DAY, timeWeight: 1 };
/** A versioned mission with rules that say nothing about the start (the server's launch-only default applies). */
const OPEN_MISSION: MissionDefinition = { id: 'parity-open', title: 'Open start', version: 2, objectives: [{ kind: 'max-time', max: 10 * DAY }], scoring: SCORING, spacecraft: CRAFT, rules: { window: [T0, T0 + 30 * DAY] } };
/** The same with rules.launchOnly: false spelled out. */
const LAUNCH_OPTIONAL: MissionDefinition = { ...OPEN_MISSION, id: 'parity-launch-optional', rules: { launchOnly: false, window: [T0, T0 + 30 * DAY] } };
const SYNTHETIC = [OPEN_MISSION, LAUNCH_OPTIONAL];

function cases(fp: string): Case[] {
  const out: Case[] = [];
  const req = (op: 'check' | 'verify', m: { id: string; version?: number }, plan: string, extra: Record<string, unknown> = {}) => ({ op, missionId: m.id, missionVersion: String(m.version), plan, ...extra });
  const add = (name: string, expects: string, r: any, catalog: Case['catalog'] = 'campaign') => out.push({ name, catalog, req: r, expects });
  const enc = (p: MissionPlan) => encodePlan(p);
  // The references as finished flights: every burn flown, with the same errors.
  const solutionPlan = flownSolution;
  const mut = (p: MissionPlan, fn: (c: any) => void): MissionPlan => { const c = structuredClone(p) as any; fn(c); const { format: _f, model, ...rest } = c; return { ...makePlan(rest), model }; };

  // Accepted by check: every mission's reference solutions and its initial plan.
  for (const m of CAMPAIGN as readonly CompleteMission[]) {
    for (const site of Object.keys(SOLUTIONS[m.id] ?? {})) add(`${m.id}/${site}: check`, 'ok', req('check', m, enc(solutionPlan(m, site, fp))));
    add(`${m.id}: initial plan, check`, 'ok', req('check', m, enc(initialMissionPlan(m, fp))));
  }
  const byId = (id: string) => (CAMPAIGN as readonly CompleteMission[]).find((m) => m.id === id)!;
  const pc = byId('plane-change');
  const site = Object.keys(SOLUTIONS[pc.id])[0];
  const sol = solutionPlan(pc, site, fp);
  const s = enc(sol);

  // Flown verdicts (the replay runs in the core; the stand-in passes the flight on).
  for (const id of ['plane-change', 'geo-from-leo', 'earth-escape']) {
    const m = byId(id);
    const st = Object.keys(SOLUTIONS[id])[0];
    add(`${id}/${st}: verify, success`, 'flight:ok/true', req('verify', m, enc(solutionPlan(m, st, fp))));
  }
  add('plane-change: verify, objectives not met', 'flight:ok/false', req('verify', pc, enc(initialMissionPlan(pc, fp))));
  add('plane-change: verify, step limit', 'flight:limit/false', req('verify', pc, s, { maxSteps: 50 }));

  // Unknown mission, mission version.
  add('unknown mission', 'unknown-mission', req('check', { id: 'no-such-mission', version: 1 }, s));
  add('unknown mission, long id', 'unknown-mission', req('check', { id: 'x'.repeat(80), version: 1 }, s));
  add('old mission version', 'mission-version', req('check', pc, s, { missionVersion: String(pc.version - 1) }));
  add('mission version, long', 'mission-version', req('verify', pc, s, { missionVersion: '9'.repeat(50) }));
  add('mission version, not canonical', 'mission-version', req('check', pc, s, { missionVersion: `0${pc.version}` }));

  // Invalid plans: undecodable, and decodable but invalid.
  add('not a plan', 'invalid-plan', req('check', pc, 'not a plan'));
  add('truncated plan', 'invalid-plan', req('verify', pc, s.slice(0, -3)));
  add('empty plan', 'invalid-plan', req('check', pc, ''));
  add('azimuth outside the corridor', 'invalid-plan', req('check', pc, enc(mut(sol, (p) => { p.start.params[1] = 270; }))));
  add('unknown launch site', 'invalid-plan', req('verify', pc, enc(mut(sol, (p) => { p.start.site = 'nowhere'; }))));

  // Physics / data version.
  add('data mismatch', 'version-mismatch', req('check', pc, enc({ ...sol, data: '00000000' })));
  add('data mismatch, allowed', 'ok', req('check', pc, enc({ ...sol, data: '00000000' }), { allowVersionMismatch: true }));
  add('older model', 'version-mismatch', req('check', pc, enc(unflownSolution(pc, site, fp, SOLUTIONS_MODEL3))));
  add('older model, allowed', 'ok', req('check', pc, enc(unflownSolution(pc, site, fp, SOLUTIONS_MODEL3)), { allowVersionMismatch: true }));
  // A burn that has not been flown has no error yet, and nothing to judge (model 4).
  add('not flown', 'not-flown', req('check', pc, enc(mut(sol, (p) => { delete p.now; for (const b of p.burns) delete b.seed; }))));
  add('last burn not flown', 'not-flown', req('verify', pc, enc(mut(sol, (p) => { const b = p.burns[p.burns.length - 1]; p.now = b.start; delete b.seed; }))));
  // Seed records that are not what the game writes (the last burns.length x 9 bytes: kind, seed).
  const bytes = (f: (b: Buffer) => Buffer) => f(Buffer.from(s, 'base64url')).toString('base64url');
  const n = sol.burns.length;
  add('seed of an unknown kind', 'invalid-plan', req('verify', pc, bytes((b) => { b[b.length - 9] = 9; return b; })));
  add('seeds cut short', 'invalid-plan', req('verify', pc, bytes((b) => b.subarray(0, b.length - 7))));
  add('a seed missing for a burn behind the clock', 'invalid-plan', req('verify', pc, bytes((b) => { b.writeUInt16LE(n - 1, b.length - 9 * n - 2); return b.subarray(0, b.length - 9); })));
  add('more seeds than burns', 'invalid-plan', req('verify', pc, bytes((b) => { b.writeUInt16LE(n + 1, b.length - 9 * n - 2); return Buffer.concat([b, b.subarray(b.length - 9)]); })));
  add('newer model', 'version-mismatch', req('verify', pc, enc({ ...sol, model: PHYSICS_MODEL + 1 })));

  // Rule violations: the mission's (conformance) and the server's own.
  add('heavier spacecraft', 'rule-violation', req('check', pc, enc(mut(sol, (p) => { p.spacecraft.wetMass += 1; }))));
  add('heavier spacecraft, verify', 'rule-violation', req('verify', pc, enc(mut(sol, (p) => { p.spacecraft.wetMass += 1; }))));
  add('rtol too loose', 'rule-violation', req('check', pc, enc({ ...sol, rtol: 1e-9 })));
  add('rtol too tight', 'rule-violation', req('check', pc, enc({ ...sol, rtol: 1e-13 })));
  add('flight past the checkpoint asset', 'rule-violation', req('check', pc, enc(mut(sol, (p) => { p.duration = 39 * 365.25 * DAY; }))));
  add('state start', 'rule-violation', req('check', pc, enc(mut(sol, (p) => { p.start = { kind: 'state', center: 'earth', state: [7e6, 0, 0, 0, 7546.05, 0] }; p.burns = []; p.separations = []; delete p.now; }))));
  add('several rules at once', 'rule-violation', req('check', pc, enc(mut(sol, (p) => { p.rtol = 1e-9; p.spacecraft.dryMass -= 1; p.start.params[3] += 1; }))));
  const other = byId('earth-escape');
  add('another mission\'s plan', 'rule-violation', req('check', other, s));

  // Missions with no start rule (synthetic catalog on both sides): the server's launch-only default, and its duration limit.
  const launch = makePlan({ data: fp, epoch: T0, duration: 5 * DAY, rtol: 1e-10, start: { kind: 'launch', site: 'kourou', params: launchToParams({ mode: 'parking-orbit', siteId: 'kourou', launchTime: T0, azimuthDeg: 90, altitudeM: 200e3 }) }, spacecraft: CRAFT, burns: [] });
  const state = makePlan({ data: fp, epoch: T0, duration: 5 * DAY, rtol: 1e-10, start: { kind: 'state', center: 'earth', state: [7e6, 0, 0, 0, 7546.05, 0] }, spacecraft: CRAFT, burns: [] });
  add('open mission: launch', 'ok', req('check', OPEN_MISSION, enc(launch)), 'synthetic');
  add('open mission: state start', 'rule-violation', req('check', OPEN_MISSION, enc(state)), 'synthetic');
  add('open mission: longer than its max-time', 'rule-violation', req('check', OPEN_MISSION, enc({ ...launch, duration: 11 * DAY })), 'synthetic');
  add('launch-optional mission: state start', 'rule-violation', req('check', LAUNCH_OPTIONAL, enc(state)), 'synthetic');

  // Bad requests.
  add('bad request: unknown op', 'bad-request', { ...req('check', pc, s), op: 'replay' });
  add('bad request: no plan', 'bad-request', { op: 'check', missionId: pc.id, missionVersion: String(pc.version) });
  add('bad request: numeric version', 'bad-request', { ...req('check', pc, s), missionVersion: pc.version });
  return out;
}

/** The reply kind of a core reply (see Case.expects). */
const kindOf = (r: any): string => (r.ok ? (r.flight ? `flight:${r.flight.status}/${r.flight.success}` : 'ok') : r.error);

it.skipIf(!WASM || !existsSync(WASM))('the server tests\' stand-in verifier answers as the core does', async () => {
  const fp = WORLD_FINGERPRINT;
  const cores = { campaign: await wasmVerifier(WASM), synthetic: await wasmVerifier(WASM, JSON.stringify({ ...missionData, campaign: SYNTHETIC })) };
  // The core's flight for the request in hand: the stand-in's `fly` hands it back (it has no physics of its own).
  let coreFlight: any = null;
  const fly = (): Verdict => {
    if (!coreFlight) throw new Error('the stand-in flew a plan the core did not');
    return { ...coreFlight, ms: 0 };
  };
  const standIns = { campaign: tsInvoke(createEngine({ fly })), synthetic: tsInvoke(createEngine({ fly, catalog: SYNTHETIC })) };

  const all = cases(fp);
  const problems: string[] = [];
  const differ: Record<string, string> = {};
  const kinds = new Set<string>();
  for (const c of all) {
    const core = cores[c.catalog](c.req);
    const k = kindOf(core);
    kinds.add(k);
    if (k !== c.expects) problems.push(`${c.name}: the core answers ${k} (${String(core.message ?? '')}), the case is there for ${c.expects}`);
    coreFlight = core.ok && core.flight ? core.flight : null;
    let ts: unknown;
    try {
      ts = JSON.parse(JSON.stringify(await standIns[c.catalog](c.req as VerifierRequest)));
    } catch (e) {
      ts = { threw: (e as Error).message };
    }
    if (!isDeepStrictEqual(ts, core)) differ[c.name] = `core ${JSON.stringify(core).slice(0, 600)}\n  stand-in ${JSON.stringify(ts).slice(0, 600)}`;
  }
  console.log(`stand-in verifier parity: ${all.length} requests, reply kinds ${[...kinds].sort().join(', ')}; ${Object.keys(differ).length} disagreement(s)`);
  for (const [k, v] of Object.entries(differ)) console.log(`${k}${KNOWN_DIFFERENCES[k] ? ' (known)' : ''}: ${v}`);

  expect(problems).toEqual([]);
  // Every reply kind of the protocol is covered.
  expect([...kinds].sort()).toEqual(['bad-request', 'flight:limit/false', 'flight:ok/false', 'flight:ok/true', 'invalid-plan', 'mission-version', 'not-flown', 'ok', 'rule-violation', 'unknown-mission', 'version-mismatch']);
  // Agreement, apart from the documented known differences (each must still differ).
  expect(Object.keys(differ).sort()).toEqual(Object.keys(KNOWN_DIFFERENCES).sort());
});
