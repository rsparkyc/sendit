/**
 * Operator CLI (bundled to dist-server/leaderboard/admin.mjs). Talks to the
 * production table directly with the operator's own AWS credentials; there is
 * no admin HTTP endpoint reachable through the site.
 *
 *   node dist-server/leaderboard/admin.mjs missions
 *   node dist-server/leaderboard/admin.mjs save-mission --file <mission.json> [--plan <share link or plan>] [--check]
 *   node dist-server/leaderboard/admin.mjs reverify --mission <id> [--from <version>] [--force] [--dry-run] [--max-steps <n>]
 *   node dist-server/leaderboard/admin.mjs show   --mission <id> --version <v> --pid <pid>
 *   node dist-server/leaderboard/admin.mjs hide   --mission <id> --version <v> --pid <pid>
 *   node dist-server/leaderboard/admin.mjs unhide --mission <id> --version <v> --pid <pid>
 *
 * A player's entries for a mission version are a group (store.ts): the
 * all-sites entry and one entry per launch site. show prints all of them;
 * hide / unhide change every entry of the group in one transaction (a player
 * is hidden from every site board and the all-sites boards together).
 *
 * reverify flies plans on the deployed Rust verifier (VERIFIER_FUNCTION, e.g.
 * sendit-leaderboard-verify; the operator needs lambda:InvokeFunction on it), one
 * plan per invocation, with the submit path's step budget (REVERIFY_MAX_STEPS)
 * unless --max-steps says otherwise. A plan the verifier gives no verdict on
 * (timeout, outage, step budget used up) leaves that player unchanged; the run
 * then exits with status 2 so it is not mistaken for a complete one.
 *
 * save-mission stores a historical or hypothetical mission (missions.ts, save-mission.ts) without a
 * build: it invokes the submit function (SUBMIT_FUNCTION, e.g. sendit-leaderboard-submit; the
 * operator needs lambda:InvokeFunction on it), which replays the plan as it would a leaderboard
 * submission and stores the mission only if the replay is accepted. --check only validates the file.
 *
 * Environment: TABLE_NAME, VERIFIER_FUNCTION, SUBMIT_FUNCTION (save-mission), AWS_REGION (default us-east-1), and credentials in
 * AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY / AWS_SESSION_TOKEN, e.g.
 *   eval "$(aws configure export-credentials --profile <profile> --format env)"
 */
import { credentialsFromEnv, HttpDynamo } from './dynamo';
import { createEngine } from './engine';
import type { UrlEvent, UrlResponse } from './http';
import { lambdaInvoke, lambdaInvokeJson } from './lambda-invoke';
import { readAsset } from './node-io';
import { saveMission, saveRequestOf } from './save-mission';
import { withHidden } from './group';
import { reverify, REVERIFY_MAX_STEPS } from './reverify';
import { ALL, Store } from './store';

const out = (s: string) => process.stdout.write(`${s}\n`);

/** Longest wait for one verifier answer: its own Lambda timeout (45 s, infra/leaderboard.yaml) plus margin. */
const VERIFIER_WAIT_MS = 60_000;
/** --max-steps above this would not finish inside the verifier's 45 s timeout (about 125 µs a step there, worst case). */
const MAX_STEPS_CAP = 200_000;

function args(argv: readonly string[]): { cmd: string; opt: Record<string, string | true> } {
  const [cmd = 'help', ...rest] = argv;
  const opt: Record<string, string | true> = {};
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (!a.startsWith('--')) throw new Error(`unexpected argument ${a}`);
    const next = rest[i + 1];
    if (next !== undefined && !next.startsWith('--')) { opt[a.slice(2)] = next; i++; } else opt[a.slice(2)] = true;
  }
  return { cmd, opt };
}

function need(opt: Record<string, string | true>, k: string): string {
  const v = opt[k];
  if (typeof v !== 'string') throw new Error(`--${k} <value> is required`);
  return v;
}

async function main(): Promise<void> {
  const { cmd, opt } = args(process.argv.slice(2));
  const region = process.env.AWS_REGION ?? 'us-east-1';
  const fn = process.env.VERIFIER_FUNCTION;
  const engine = createEngine({
    invoke: fn ? lambdaInvoke({ region, functionName: fn, creds: () => credentialsFromEnv(process.env), timeoutMs: VERIFIER_WAIT_MS }) : () => Promise.reject(new Error('VERIFIER_FUNCTION is not set')),
  });
  if (cmd === 'missions') {
    out(`physics ${engine.physicsVersion}`);
    for (const m of engine.missions()) out(`${m.id}\t${m.version}\t${m.title}`);
    return;
  }
  if (cmd === 'save-mission') {
    const file = need(opt, 'file');
    const req = saveRequestOf(JSON.parse(new TextDecoder().decode(await readAsset(file, `file://${process.cwd()}/`))), typeof opt.plan === 'string' ? opt.plan : undefined);
    if (opt.check) {
      out(`ok: ${req.id} (${req.hypothetical ? 'hypothetical' : 'historical'}), plan ${req.plan.length} characters`);
      return;
    }
    const submitFn = process.env.SUBMIT_FUNCTION;
    if (!submitFn) throw new Error('SUBMIT_FUNCTION is not set (the leaderboard stack output SubmitFunctionName)');
    // The submit function's own timeout (55 s) plus margin; no retries: a save is not idempotent in its version.
    const invoke = lambdaInvokeJson<UrlEvent, UrlResponse>({ region, functionName: submitFn, creds: () => credentialsFromEnv(process.env), timeoutMs: 70_000, retries: 0 });
    const r = await saveMission(req, invoke);
    out(`${r.created ? 'created' : 'updated'} ${r.mission.id} version ${r.mission.version}: digest ${r.mission.result.digest}, delta-v ${r.mission.result.deltaV} m/s, physics ${r.mission.physics}`);
    return;
  }
  if (cmd === 'help') {
    out('commands: missions | save-mission --file <json> [--plan <link>] [--check] | reverify --mission <id> [--from <v>] [--force] [--dry-run] [--max-steps <n>] | show|hide|unhide --mission <id> --version <v> --pid <pid>');
    return;
  }
  const table = process.env.TABLE_NAME;
  if (!table) throw new Error('TABLE_NAME is not set');
  const store = new Store(new HttpDynamo(process.env.AWS_REGION ?? 'us-east-1', () => credentialsFromEnv(process.env)), table);
  const missionId = need(opt, 'mission');
  const mission = engine.mission(missionId);

  if (cmd === 'reverify') {
    if (!mission) throw new Error(`mission ${missionId} is not in this build`);
    const from = typeof opt.from === 'string' ? opt.from : undefined;
    const maxSteps = opt['max-steps'] === undefined ? REVERIFY_MAX_STEPS : Number(need(opt, 'max-steps'));
    if (!Number.isInteger(maxSteps) || maxSteps < 1 || maxSteps > MAX_STEPS_CAP) throw new Error(`--max-steps must be an integer from 1 to ${MAX_STEPS_CAP} (the verifier's 45 s timeout)`);
    out(`re-verifying ${missionId} ${from ?? mission.version} -> ${mission.version} under physics ${engine.physicsVersion}, ${maxSteps} steps per plan${opt['dry-run'] ? ' (dry run)' : ''}`);
    const t0 = Date.now();
    const s = await reverify({ engine, store, mission, from, force: opt.force === true, dryRun: opt['dry-run'] === true, maxSteps, log: out });
    out(JSON.stringify({ ...s, seconds: Math.round((Date.now() - t0) / 100) / 10 }));
    if (s.skipped > 0) {
      process.stderr.write(`${s.skipped} player(s) skipped and left unchanged (no verdict from the verifier)${s.stopped ? `; ${s.stopped}` : ''}: run again\n`);
      process.exitCode = 2;
    }
    return;
  }

  const version = need(opt, 'version');
  const pid = need(opt, 'pid');
  const g = await store.findByPid(missionId, version, pid);
  if (!g) throw new Error('no such entry');
  const entries = [g.all, ...g.sites.values()].filter((e) => e !== null);
  if (cmd === 'show') {
    for (const e of entries) out(JSON.stringify({ ...e, site: e.site === ALL ? 'all' : e.site, plans: Object.keys(e.plans) }, null, 2));
    return;
  }
  if (cmd === 'hide' || cmd === 'unhide') {
    const ok = await store.putEntries(withHidden(g, cmd === 'hide', Date.now()));
    out(ok ? `${cmd === 'hide' ? 'hidden' : 'visible again'} on every board: ${entries[0].name}#${entries[0].tag} (${entries.length} entries)` : 'entry changed meanwhile; run again');
    return;
  }
  throw new Error(`unknown command ${cmd}`);
}

main().catch((e: unknown) => {
  process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
  process.exitCode = 1;
});
