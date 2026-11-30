#!/usr/bin/env node
// Post-deploy check of the leaderboard's verdicts (run by .github/workflows/deploy.yml; also by hand):
// the deployed Rust verifier accepts a real reference plan and rejects a tampered one, directly and
// through the live submit route.
//
//   SITE_URL=https://<site> LEADERBOARD_STACK=<stack> [AWS_PROFILE=<profile>] node scripts/leaderboard-check.mjs
//
// Plans and expected verdicts: scripts/leaderboard-check-plans.json (core/ts/gen-check-plans.vec.ts).
//   1. The live /missions physics is the plans' physics (else: regenerate the plans).
//   2. Direct invocation of <stack>-verify, op verify: the reference is accepted with its score, delta-v,
//      time and digest; the tampered plan flies and fails its objectives with its digest.
//   3. POST /api/leaderboard/submit with the tampered plan (CloudFront -> submit function -> verifier):
//      422 objectives-not-met with the same digest. Nothing is written to the boards (a refusal); the
//      score cache keeps the verdict, so later runs answer it from the cache.
// CHECK_REPEAT=n repeats 2 and 3 n times and prints the latencies (for measurements).
// Writes a Markdown report to $GITHUB_STEP_SUMMARY when set. Exit code 0 only if every check passed.
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';

const SITE_URL = (process.env.SITE_URL ?? '').replace(/\/+$/, '');
const STACK = process.env.LEADERBOARD_STACK ?? '';
if (!/^https?:\/\/[^/]+$/.test(SITE_URL) || !STACK) {
  console.error('SITE_URL (https://<host>) and LEADERBOARD_STACK must be set');
  process.exit(2);
}
const REPEAT = Math.max(1, Number(process.env.CHECK_REPEAT ?? 1));
const fx = JSON.parse(readFileSync(new URL('./leaderboard-check-plans.json', import.meta.url), 'utf8'));
const aws = (args) => execFileSync('aws', [...args, '--region', 'us-east-1'], { encoding: 'utf8' }).trim();

const lines = ['### Leaderboard verifier check', `Site: ${SITE_URL}, stack: ${STACK}`, ''];
let failed = false;
const ok = (s) => { console.log(`PASS ${s}`); lines.push(`- PASS ${s}`); };
const bad = (s) => { console.error(`FAIL ${s}`); lines.push(`- **FAIL** ${s}`); failed = true; };
const done = () => {
  lines.push('', failed ? '**Verifier check FAILED.**' : 'All checks passed.');
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join('\n')}\n`);
  process.exit(failed ? 1 : 0);
};
const ms = (t) => Math.round(performance.now() - t);
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

// 1. physics
const missions = await (await fetch(`${SITE_URL}/api/leaderboard/missions`)).json();
const live = `${missions.physics?.model}.${missions.physics?.data}`;
if (live !== fx.physics) {
  bad(`live physics ${live} differs from the check plans' ${fx.physics}: regenerate scripts/leaderboard-check-plans.json (core/ts/gen-check-plans.vec.ts)`);
  done();
}
ok(`live physics ${live} matches the check plans`);

// 2. direct invocations
const fn = aws(['cloudformation', 'describe-stacks', '--stack-name', STACK, '--query', "Stacks[0].Outputs[?OutputKey=='VerifyFunctionName'].OutputValue", '--output', 'text']);
if (!fn || fn === 'None') {
  bad(`stack ${STACK} has no VerifyFunctionName output`);
  done();
}
const dir = mkdtempSync(join(tmpdir(), 'lbcheck-'));
const invoke = (plan) => {
  const req = join(dir, 'req.json');
  const out = join(dir, 'out.json');
  writeFileSync(req, JSON.stringify({ op: 'verify', missionId: fx.missionId, missionVersion: fx.missionVersion, plan, maxSteps: 100000 }));
  const t = performance.now();
  const meta = JSON.parse(aws(['lambda', 'invoke', '--function-name', fn, '--cli-binary-format', 'raw-in-base64-out', '--payload', `file://${req}`, out]));
  const wall = ms(t);
  if (meta.FunctionError) throw new Error(`verifier ${meta.FunctionError}: ${readFileSync(out, 'utf8').slice(0, 300)}`);
  return { r: JSON.parse(readFileSync(out, 'utf8')), wall };
};
const direct = { accepted: [], tampered: [] };
const submitMs = [];
for (let i = 0; i < REPEAT; i++) {
  const a = invoke(fx.accepted.plan);
  direct.accepted.push({ wall: a.wall, ms: a.r.ms });
  const f = a.r.flight;
  const want = fx.accepted;
  if (i === 0) {
    if (a.r.ok && f && f.status === 'ok' && f.success && f.score === want.score && f.deltaV === want.deltaV && f.missionTime === want.missionTime && f.digest === want.digest) ok(`${fn}: the reference plan is accepted (score ${f.score}, delta-v ${f.deltaV} m/s, time ${f.missionTime} s, digest ${f.digest}; ${a.r.ms} ms in the verifier)`);
    else bad(`${fn}: the reference plan's verdict differs: ${JSON.stringify(a.r).slice(0, 400)}`);
  }
  const t = invoke(fx.tampered.plan);
  direct.tampered.push({ wall: t.wall, ms: t.r.ms });
  const g = t.r.flight;
  if (i === 0) {
    if (t.r.ok && g && g.status === 'ok' && g.success === false && g.digest === fx.tampered.digest) ok(`${fn}: the tampered plan flies and fails its objectives (digest ${g.digest})`);
    else bad(`${fn}: the tampered plan's verdict differs: ${JSON.stringify(t.r).slice(0, 400)}`);
  }

  // 3. the live submit route
  const body = { missionId: fx.missionId, missionVersion: fx.missionVersion, plan: fx.tampered.plan, name: 'Deploy check', secret: randomBytes(32).toString('base64url') };
  const raw = JSON.stringify(body);
  const t0 = performance.now();
  const res = await fetch(`${SITE_URL}/api/leaderboard/submit`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-amz-content-sha256': createHash('sha256').update(raw).digest('hex') }, body: raw });
  submitMs.push(ms(t0));
  const rb = await res.json().catch(() => ({}));
  if (i === 0) {
    if (res.status === 422 && rb.error === 'objectives-not-met' && rb.detail?.digest === fx.tampered.digest) ok(`POST /api/leaderboard/submit: the tampered plan is refused (422 objectives-not-met, digest ${rb.detail.digest}, ${submitMs[0]} ms)`);
    else bad(`POST /api/leaderboard/submit: the tampered plan got ${res.status} ${JSON.stringify(rb).slice(0, 300)}`);
  }
}
if (REPEAT > 1) {
  const s = (xs) => `median ${median(xs)} ms, min ${Math.min(...xs)}, max ${Math.max(...xs)}`;
  lines.push('', `Latency over ${REPEAT} runs:`, `- direct verify, reference: in-function ${s(direct.accepted.map((x) => x.ms))}; CLI wall ${s(direct.accepted.map((x) => x.wall))}`, `- direct verify, tampered: in-function ${s(direct.tampered.map((x) => x.ms))}`, `- public submit (tampered): ${s(submitMs)}`);
  console.log(lines.slice(-4).join('\n'));
}
done();
