#!/usr/bin/env node
/**
 * What a CI run has to do (README, "Reusing the pull request's result"; .github/workflows/ci.yml, job "changes", and the
 * guard in deploy.yml).
 *
 *   node scripts/ci-changes.mjs decide               in CI: writes `code`, `run` and `rust` to $GITHUB_OUTPUT and why to the run's summary.
 *        code: something besides documentation has to be verified and, on main, deployed.
 *        run:  the verification jobs run, but for the Rust jobs. False for documentation, and on main when the merged pull
 *              request's green run tested this very tree.
 *        rust: the Rust jobs run. False for documentation, on a pull request that changes nothing they read
 *              (scripts/ci-rust-inputs.mjs), and on main when that same run of the pull request ran them too.
 *   node scripts/ci-changes.mjs newer <sha> <head>   prints "docs" when <head> differs from <sha> by documentation only, else "code".
 *   GH_TOKEN=$(gh auth token) node scripts/ci-changes.mjs check <owner/repo> <sha>...   read-only: would this push to main have reused a run?
 *
 * Reuse believes GitHub, never the pull request's run: no artifact, cache, job output or log of it is read. Anything
 * missing, unreadable or odd means a full run.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { isDoc, rustReason, traceCheckout } from './ci-rust-inputs.mjs';

const CI = '.github/workflows/ci.yml', DEPLOY = '.github/workflows/deploy.yml';
/** A run older than this is not relied on: runner images and browsers' system packages move on. */
export const MAX_AGE_DAYS = 7;
/** Auto-merge acts on "CI passed", moments before GitHub calls the whole run completed. */
const WAITS = 12, WAIT_MS = 10_000;
/** How many of main's last runs to look through for the one that deployed. */
const DEPLOYS_BACK = 20;

/** The Rust jobs, and the one entry GitHub lists instead when the whole matrix was skipped: its name, not filled in. */
export const RUST_JOBS = ['ubuntu-24.04', 'ubuntu-24.04-arm'].flatMap((r) => ['native', 'wasm', 'engine-full-scalar', 'engine-full-simd'].map((p) => `Rust core (${r}, ${p})`));
export const RUST_SKIPPED = 'Rust core (${{ matrix.runner }}, ${{ matrix.part }})';
/**
 * The other jobs of a run that tested everything, besides the UI shards. test/ci-changes.test.ts holds both lists to ci.yml. A
 * new job that a pull request may skip must stay listed: a skipped job then means a full run on main.
 */
export const REQUIRED_JOBS = [
  'Changed files', 'Shared controls', 'Typecheck and unit tests', 'Build',
  ...['chromium', 'firefox', 'webkit'].map((e) => `Determinism (${e})`),
  'Smoke (Firefox, headed under Xvfb)', 'Plan the browser shards', 'Browser test report', 'CI passed',
];
const UI_ENGINES = ['chromium', 'webkit'];

/** A reason for a full run, as opposed to a bug or a network error (which mean one too). */
class Refusal extends Error {}
const need = (ok, why) => { if (!ok) throw new Refusal(why); };
const isSha = (x) => typeof x === 'string' && /^[0-9a-f]{40}$/.test(x);

/** The one test for "documentation only", for ci.yml and the deploy's guard. No files at all is not documentation. */
export const onlyDocs = (files) => files.length > 0 && files.every(isDoc);

/** Whether a run skipped the Rust jobs, all of them. */
const skippedRust = (jobs) => jobs.some((j) => j.name === RUST_SKIPPED && j.conclusion === 'skipped');

/**
 * What is wrong with the jobs of a run (each job of the workflow, as GitHub lists them); null when all ran and succeeded, or
 * all but the Rust jobs, with every one of those skipped.
 */
export function jobsProblem(jobs) {
  for (const j of jobs) {
    // Always skipped in a pull request's run; and the Rust jobs, which main then runs itself.
    if ((j.name === 'Deploy' || j.name === RUST_SKIPPED) && j.status === 'completed' && j.conclusion === 'skipped') continue;
    if (j.status !== 'completed' || j.conclusion !== 'success') return `its job ${JSON.stringify(j.name)} is "${j.conclusion ?? j.status}", not "success"`;
  }
  const names = new Set(jobs.map((j) => j.name));
  const noRust = skippedRust(jobs);
  if (noRust && RUST_JOBS.some((n) => names.has(n))) return 'it ran some of the Rust jobs and skipped others';
  const lost = [...REQUIRED_JOBS, ...(noRust ? [] : RUST_JOBS)].find((n) => !names.has(n));
  if (lost) return `it has no job "${lost}"`;
  for (const engine of UI_ENGINES) {
    const shards = [...names].map((n) => /^UI \((\w+), shard (\d+)\/(\d+)\)$/.exec(n)).filter((m) => m?.[1] === engine);
    const of = Number(shards[0]?.[3] ?? 0);
    if (!of || shards.length !== of || shards.some((m) => Number(m[3]) !== of || Number(m[2]) < 1 || Number(m[2]) > of)) return `its UI shards on ${engine} are not complete`;
  }
  return null;
}

/**
 * The green run of the merged pull request that tested exactly the tree of `sha`, and whether it ran the Rust jobs
 * (`rust`), or why there is none.
 * `get(path)` reads the GitHub API below /repos/<repo>/ and throws when it cannot.
 */
export async function findReusable({ repo, sha, get, now = Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  try {
    need(isSha(sha), 'the pushed commit is not known');
    const pushed = await get(`git/commits/${sha}`);
    need(pushed.sha === sha && isSha(pushed.tree?.sha), 'the pushed commit cannot be read');
    need(pushed.parents?.length === 2, 'the pushed commit is not the merge of a pull request');
    const tree = pushed.tree.sha, head = pushed.parents[1].sha;

    const mergedAs = async () => (await get(`commits/${sha}/pulls?per_page=100`)).filter((p) => p.merge_commit_sha === sha && p.merged_at);
    let pulls = await mergedAs();
    // This runs seconds after the merge: GitHub may not have connected the two yet.
    for (let wait = 0; !pulls.length && wait < 2; wait++) { await sleep(WAIT_MS); pulls = await mergedAs(); }
    need(pulls.length === 1, `${pulls.length} merged pull requests have this merge commit, not one`);
    const [pr] = pulls;
    need(Number.isInteger(pr.number), 'the pull request cannot be read');
    need(pr.base?.ref === 'main' && pr.base.repo?.full_name === repo, `#${pr.number} was not merged into main`);
    need(pr.head?.repo?.full_name === repo, `#${pr.number} comes from a fork, whose runs are not relied on`);
    need(pr.head.sha === head, `the head of #${pr.number} is not the commit that was merged`);

    for (let wait = 0; ; wait++) {
      const same = await runsOfTree({ repo, get, pr: pr.number, head, tree });
      if (same.some((r) => r.status !== 'completed') && wait < WAITS) {
        await sleep(WAIT_MS);
        continue;
      }
      const bad = same.find((r) => r.status !== 'completed' || r.conclusion !== 'success');
      need(!bad, `run ${bad?.id} of #${pr.number} tested this tree and is "${bad?.conclusion ?? bad?.status}"`);
      const run = same.reduce((a, b) => (b.id > a.id ? b : a));
      const age = (now - Date.parse(run.created_at)) / 86_400_000;
      need(age >= 0 && age <= MAX_AGE_DAYS, `run ${run.id} of #${pr.number} is more than ${MAX_AGE_DAYS} days old`);
      const { total_count, jobs } = await get(`actions/runs/${run.id}/jobs?filter=latest&per_page=100`);
      need(Array.isArray(jobs) && jobs.length === total_count && jobs.every((j) => j.run_id === run.id && j.head_sha === head), `the jobs of run ${run.id} cannot be read`);
      const problem = jobsProblem(jobs);
      need(!problem, `run ${run.id} of #${pr.number} did not test everything: ${problem}`);
      return { reuse: true, rust: !skippedRust(jobs), run: run.id, attempt: run.run_attempt, pr: pr.number, tree };
    }
  } catch (e) {
    return { reuse: false, why: e instanceof Refusal ? e.message : `GitHub could not be asked (${e?.message ?? e})` };
  }
}

/**
 * The runs of ci.yml for this pull request that checked out `tree`. A run's record has the pull request's head, not the
 * merge that was tested. But ci.yml calls deploy.yml by a local path, and for that GitHub records the commit the
 * workflow files were taken from: the merge commit it made (refs/pull/N/merge), which is the run's GITHUB_SHA.
 */
async function runsOfTree({ repo, get, pr, head, tree }) {
  const { total_count, workflow_runs: runs } = await get(`actions/workflows/ci.yml/runs?event=pull_request&head_sha=${head}&per_page=100`);
  need(Array.isArray(runs) && runs.length === total_count, `the runs of #${pr} cannot be read`);
  const same = [], other = new Set();
  for (const r of runs) {
    need(Number.isInteger(r.id) && r.event === 'pull_request' && r.path === CI && r.head_sha === head && r.head_repository?.full_name === repo, `a run of #${pr} is not what was asked for`);
    const [w, ...more] = r.referenced_workflows ?? [];
    need(w && !more.length && isSha(w.sha) && w.path === `${repo}/${DEPLOY}@${w.sha}`, `GitHub does not say which commit run ${r.id} tested`);
    if (w.ref !== `refs/pull/${pr}/merge`) continue; // another pull request with the same head
    const tested = await get(`git/commits/${w.sha}`);
    need(tested.sha === w.sha && isSha(tested.tree?.sha) && tested.verification?.verified === true && tested.parents?.length === 2 && tested.parents[1].sha === head,
      `the commit that run ${r.id} tested is not GitHub's merge of #${pr}`);
    if (tested.tree.sha === tree) same.push(r);
    else other.add(tested.tree.sha);
  }
  need(same.length, other.size ? `#${pr} was tested on a different tree (main had moved)` : `#${pr} has no run of ci.yml`);
  return same;
}

/** The newest commit that a run of main deployed; null when none is found. A deploy that stopped or failed is none. */
export async function lastDeployed({ get }) {
  const { workflow_runs: runs } = await get(`actions/workflows/ci.yml/runs?event=push&branch=main&status=completed&per_page=${DEPLOYS_BACK}`);
  for (const r of runs) {
    if (r.event !== 'push' || r.head_branch !== 'main' || r.path !== CI || !isSha(r.head_sha)) continue;
    const { jobs } = await get(`actions/runs/${r.id}/jobs?filter=latest&per_page=100`);
    const job = jobs.find((j) => j.name === `Deploy / Deploy ${r.head_sha}` && j.conclusion === 'success');
    // The job also succeeds when its guard stops it.
    if (job?.steps?.some((s) => s.name === 'Deploy the site' && s.conclusion === 'success')) return r.head_sha;
  }
  return null;
}

/**
 * `code`, `run`, `rust` and why. `changed(from)` lists the files that differ between `from`, an ancestor, and the commit
 * being run, or gives null when it cannot tell. `rustNeeds(files)` says why a change to them runs the Rust jobs, null when it
 * does not.
 *
 * The files decide on a pull request only. On main the Rust jobs are skipped for one reason: the pull request's run of this
 * tree ran every one of them. (Another reason to skip them there would be one more place that sets `rust` below; the jobs, the
 * gate and the deploy go by `rust` alone.)
 *
 * On main "documentation only" must hold against the last push and against what was last deployed. A run that waits for its
 * turn is canceled when another push comes, and a deploy stands back for a newer commit, so the last push alone does
 * not say that the code before it ever went out (#296).
 */
export async function decide({ event, base, before, repo, sha, attempt = 1, setting = '', get, changed, rustNeeds, now, sleep }) {
  const since = (from) => (from ? changed(from) : null);
  const docs = (from) => { const files = since(from); return files !== null && onlyDocs(files); };
  const full = (why) => ({ code: true, run: true, rust: true, why });
  if (event === 'pull_request') {
    const files = since(base);
    if (!files?.length) return full('what this pull request changes is not known');
    if (onlyDocs(files)) return { code: false, run: false, rust: false, why: 'only documentation changed' };
    if (attempt > 1) return full('all jobs were run again by hand');
    let reason;
    try { reason = rustNeeds(files); } catch (e) { reason = `what they read is not known (${e?.message ?? e})`; }
    if (reason === null) return { ...full('this is a pull request, and it changes nothing that the Rust jobs read'), rust: false };
    return full(`this is a pull request, and for the Rust jobs: ${reason ?? 'what they read is not known'}`);
  }
  if (event !== 'push') return full(`this run was started by "${event}"`);
  let behind = '';
  if (docs(before)) {
    let live = null;
    try { live = await lastDeployed({ get }); } catch { /* not known: as if nothing were deployed */ }
    if (docs(live)) return { code: false, run: false, rust: false, why: `only documentation changed since ${live}, which is deployed` };
    behind = 'only documentation changed, but the code before it is not known to be deployed; ';
  }
  if (attempt > 1) return full(`${behind}all jobs were run again by hand`);
  if (!['', 'on', 'true'].includes(setting)) return full(`${behind}the repository variable CI_REUSE turns reuse off`);
  const found = await findReusable({ repo, sha, get, now, sleep });
  return found.reuse ? { code: true, run: false, rust: !found.rust, why: 'the pull request tested the same tree', found } : full(behind + found.why);
}

/** The run's summary. Everything in it is ours, a number or a hash, but for what an error says: that is kept plain. */
export function summary({ code, run, rust, why, found }, repo, server = 'https://github.com') {
  if (found) {
    const link = `[CI run ${found.run}](${server}/${repo}/actions/runs/${found.run}) of #${found.pr} (attempt ${found.attempt}) was green on this same tree, \`${found.tree}\``;
    return rust
      ? `### Only the Rust jobs run\n\n${link}, but it skipped the Rust jobs, so those run here. Its other jobs do not run again.\n`
      : `### Verification reused from the pull request\n\n${link}, with the Rust jobs, so its jobs do not run again.\n`;
  }
  const plain = why.replace(/[\r\n]+/g, ' ').replace(/[\\`*_[\]<>|&@]/g, (c) => `&#${c.charCodeAt(0)};`);
  if (run) return `### ${rust ? 'Full run' : 'Everything runs but the Rust jobs'}\n\nBecause ${plain}.\n${rust ? '' : '\nOn main the Rust jobs run after the merge, before the deploy.\n'}`;
  return `### Nothing to ${code ? 'run' : 'verify or deploy'}\n\nBecause ${plain}.\n`;
}

const git = (...a) => execFileSync('git', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 26 });
/** --no-renames: a source file moved into docs/ must show as gone from where it was. */
const filesBetween = (from, to) => git('diff', '--no-renames', '--name-only', '-z', from, to, '--').split('\0').filter(Boolean);

function changedSince(from) {
  try {
    if (!isSha(from)) return null;
    git('cat-file', '-e', `${from}^{commit}`);
    const files = filesBetween(from, 'HEAD');
    // Names are a pull request's own text: quoted, so that none is a workflow command.
    console.log(`Changed since ${from}:\n${files.map((f) => `  ${JSON.stringify(f)}`).join('\n')}`);
    return files;
  } catch {
    return null;
  }
}

/** Main must have been at `from`: its diff says nothing otherwise. */
function changedOnMain(from) {
  try { git('merge-base', '--is-ancestor', from, 'HEAD'); } catch { return null; }
  return changedSince(from);
}

export function api(repo, token, base = 'https://api.github.com', fetcher = fetch) {
  return async (path) => {
    for (let tries = 1; ; tries++) {
      const res = await fetcher(`${base}/repos/${repo}/${path}`, {
        headers: { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', ...(token ? { authorization: `Bearer ${token}` } : {}) },
        signal: AbortSignal.timeout(15_000),
      });
      if (res.ok) return res.json();
      if (res.status < 500 || tries === 3) throw new Error(`HTTP ${res.status}`);
      await new Promise((r) => setTimeout(r, 2000));
    }
  };
}

async function main([command, ...args]) {
  const env = process.env;
  if (command === 'newer') {
    console.log(onlyDocs(filesBetween(args[0], args[1])) ? 'docs' : 'code');
  } else if (command === 'check') {
    const [repo, ...shas] = args, get = api(repo, env.GH_TOKEN);
    for (const sha of shas) {
      const f = await findReusable({ repo, sha, get, sleep: async () => {} });
      console.log(`${sha.slice(0, 7)}  ${f.reuse ? `reuse  run ${f.run} (#${f.pr}, attempt ${f.attempt}), ${f.rust ? 'all jobs' : 'all but the Rust jobs'}, tree ${f.tree}` : `full   ${f.why}`}`);
    }
  } else if (command === 'decide') {
    const event = env.GITHUB_EVENT_NAME, repo = env.GITHUB_REPOSITORY;
    const d = await decide({
      event, repo, sha: env.GITHUB_SHA, base: env.BASE, before: env.BEFORE, attempt: Number(env.GITHUB_RUN_ATTEMPT), setting: env.CI_REUSE,
      get: api(repo, env.GH_TOKEN, env.GITHUB_API_URL), changed: event === 'push' ? changedOnMain : changedSince,
      rustNeeds: (files) => rustReason(files, traceCheckout()),
    });
    const text = summary(d, repo, env.GITHUB_SERVER_URL);
    console.log(text);
    if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, text);
    // Last, and in one write: whatever fails before leaves the outputs that ci.yml falls back to.
    if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `code=${d.code}\nrun=${d.run}\nrust=${d.rust}\n`);
  } else throw new Error('usage: ci-changes.mjs decide | newer <sha> <head> | check <owner/repo> <sha>...');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv.slice(2));
