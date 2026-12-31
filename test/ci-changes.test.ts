/** What a CI run has to do, and when main may rely on the pull request's run (scripts/ci-changes.mjs; README, "Reusing the pull request's result"). */
import { describe, expect, it } from 'vitest';

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Get = (path: string) => Promise<unknown>;
interface Found { reuse: boolean; rust?: boolean; why?: string; run?: number; attempt?: number; pr?: number; tree?: string }
interface Decision { code: boolean; run: boolean; rust: boolean; why: string; found?: Found; onMain?: OnMain | null }
interface OnMain { ok: boolean; run?: number; sha?: string; why?: string }
interface Changes {
  REQUIRED_JOBS: string[];
  RUST_JOBS: string[];
  RUST_SKIPPED: string;
  MAX_AGE_DAYS: number;
  onlyDocs(files: string[]): boolean;
  jobsProblem(jobs: Json[]): string | null;
  findReusable(o: { repo: string; sha: string; get: Get; now?: number; sleep?: () => Promise<void> }): Promise<Found>;
  findRustOnMain(o: Json): Promise<OnMain>;
  lastDeployed(o: { get: Get }): Promise<string | null>;
  decide(o: Json): Promise<Decision>;
  summary(d: Decision, repo: string): string;
  api(repo: string, token: string, base: string, fetcher: (url: string, o: Json) => Promise<Json>): Get;
}
const SCRIPT = '../scripts/ci-changes.mjs', FS = 'node:fs', CHILD = 'node:child_process'; // not literals: the app's tsconfig has no Node types
const C = (await import(/* @vite-ignore */ SCRIPT)) as Changes;
const { readFileSync } = (await import(/* @vite-ignore */ FS)) as { readFileSync(f: URL, e: string): string };
const { spawnSync } = (await import(/* @vite-ignore */ CHILD)) as { spawnSync(c: string, a: string[], o: Json): { status: number; stdout: string } };
const workflow = (name: string) => readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), 'utf8');

const REPO = 'o/r', NOW = Date.parse('2026-12-31T12:00:00Z');
const id = (c: string) => c.repeat(40);
const PUSHED = id('a'), HEAD = id('b'), BASE = id('c'), TESTED = id('d'), TREE = id('e'), OTHER = id('f'), LIVE = id('1');
const RUN = 100, RUNS = `actions/workflows/ci.yml/runs?event=pull_request&head_sha=${HEAD}&per_page=100`;
const JOBS = (run: number) => `actions/runs/${run}/jobs?filter=latest&per_page=100`;

const job = (name: string, conclusion: string | null = 'success', run = RUN): Json => ({ name, conclusion, status: conclusion ? 'completed' : 'in_progress', run_id: run, head_sha: HEAD });
const allJobs = (run = RUN) => [
  ...[...C.REQUIRED_JOBS, ...C.RUST_JOBS].map((n) => job(n, 'success', run)),
  ...[1, 2].map((n) => job(`UI (chromium, shard ${n}/2)`, 'success', run)), job('UI (webkit, shard 1/1)', 'success', run),
  job('Deploy', 'skipped', run),
];
/** As GitHub lists them when the matrix is skipped (seen in runs 52692397122 and 52933156642): one entry, its name not filled in. */
const withoutRust = () => [...allJobs().filter((j) => !C.RUST_JOBS.includes(j.name)), job('Rust core (${{ matrix.runner }}, ${{ matrix.part }})', 'skipped')];
const prRun = (over: Json = {}): Json => ({
  id: RUN, event: 'pull_request', path: '.github/workflows/ci.yml', head_sha: HEAD, head_repository: { full_name: REPO }, status: 'completed', conclusion: 'success',
  run_attempt: 1, created_at: '2026-12-31T10:00:00Z',
  referenced_workflows: [{ path: `${REPO}/.github/workflows/deploy.yml@${TESTED}`, ref: 'refs/pull/7/merge', sha: TESTED }], ...over,
});
/** GitHub's answers for a merge whose pull request tested the same tree. */
const good = () => ({
  [`git/commits/${PUSHED}`]: { sha: PUSHED, tree: { sha: TREE }, parents: [{ sha: BASE }, { sha: HEAD }] } as Json,
  [`commits/${PUSHED}/pulls?per_page=100`]: [{ number: 7, merge_commit_sha: PUSHED, merged_at: '2026-12-31T11:00:00Z', base: { ref: 'main', repo: { full_name: REPO } }, head: { sha: HEAD, repo: { full_name: REPO } } }] as Json[],
  [RUNS]: { total_count: 1, workflow_runs: [prRun()] } as Json,
  [`git/commits/${TESTED}`]: { sha: TESTED, tree: { sha: TREE }, parents: [{ sha: BASE }, { sha: HEAD }], verification: { verified: true } } as Json,
  [JOBS(RUN)]: { total_count: allJobs().length, jobs: allJobs() } as Json,
});
type World = ReturnType<typeof good> & Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const reader = (world: object): Get => async (path) => {
  const x = (world as Json)[path];
  if (x === undefined) throw new Error('HTTP 404');
  return structuredClone(x);
};
const find = (world: object) => C.findReusable({ repo: REPO, sha: PUSHED, get: reader(world), now: NOW, sleep: async () => {} });
const pull = (w: World) => w[`commits/${PUSHED}/pulls?per_page=100`][0];
const setRuns = (w: World, runs: Json[]) => { w[RUNS] = { total_count: runs.length, workflow_runs: runs }; };
const setJobs = (w: World, jobs: Json[]) => { w[JOBS(RUN)] = { total_count: jobs.length, jobs }; };

describe('relying on the pull request\'s run', () => {
  it('does when it was green on the same tree', async () => {
    expect(await find(good())).toEqual({ reuse: true, rust: true, run: RUN, attempt: 1, pr: 7, tree: TREE });
  });

  it('does when it skipped the Rust jobs, all of them, and says so', async () => {
    const w = good();
    setJobs(w, withoutRust());
    expect(await find(w)).toEqual({ reuse: true, rust: false, run: RUN, attempt: 1, pr: 7, tree: TREE });
  });

  const refusals: [string, (w: World) => void, RegExp][] = [
    ['a direct push', (w) => { w[`git/commits/${PUSHED}`].parents.pop(); }, /not the merge of a pull request/],
    ['a merge that no pull request knows', (w) => { w[`commits/${PUSHED}/pulls?per_page=100`].length = 0; }, /^0 merged pull requests/],
    ['a pull request that contains the commit but was merged as another', (w) => { pull(w).merge_commit_sha = OTHER; }, /^0 merged pull requests/],
    ['two pull requests with this merge commit', (w) => { w[`commits/${PUSHED}/pulls?per_page=100`].push({ ...pull(w), number: 8 }); }, /^2 merged/],
    ['a merge into another branch', (w) => { pull(w).base.ref = 'next'; }, /not merged into main/],
    ['a fork', (w) => { pull(w).head.repo.full_name = 'x/r'; }, /fork/],
    ['a deleted fork', (w) => { pull(w).head.repo = null; }, /fork/],
    ['a head that is not what was merged', (w) => { pull(w).head.sha = OTHER; }, /not the commit that was merged/],
    ['no run', (w) => setRuns(w, []), /has no run/],
    ['more runs than one page', (w) => { w[RUNS].total_count = 2; }, /cannot be read/],
    ['a run of a fork with the same commit', (w) => setRuns(w, [prRun({ head_repository: { full_name: 'x/r' } })]), /not what was asked for/],
    ['a run of another workflow', (w) => setRuns(w, [prRun({ path: '.github/workflows/mine.yml' })]), /not what was asked for/],
    ['a run of another event', (w) => setRuns(w, [prRun({ event: 'workflow_dispatch' })]), /not what was asked for/],
    ['a run without the tested commit', (w) => setRuns(w, [prRun({ referenced_workflows: [] })]), /does not say which commit/],
    ['a second referenced workflow', (w) => setRuns(w, [prRun({ referenced_workflows: [...prRun().referenced_workflows, { path: `x/r/w.yml@${OTHER}`, sha: OTHER }] })]), /does not say which commit/],
    ['a reference that is not the local deploy.yml', (w) => setRuns(w, [prRun({ referenced_workflows: [{ path: `x/r/.github/workflows/deploy.yml@${TESTED}`, ref: 'refs/pull/7/merge', sha: TESTED }] })]), /does not say which commit/],
    ['only the run of another pull request with the same head', (w) => setRuns(w, [prRun({ referenced_workflows: [{ ...prRun().referenced_workflows[0], ref: 'refs/pull/8/merge' }] })]), /has no run/],
    ['a different tree', (w) => { w[`git/commits/${TESTED}`].tree.sha = OTHER; }, /different tree/],
    ['a tested commit that is gone', (w) => { delete (w as Json)[`git/commits/${TESTED}`]; }, /could not be asked \(HTTP 404\)/],
    ['a tested commit that GitHub did not make', (w) => { w[`git/commits/${TESTED}`].verification.verified = false; }, /not GitHub's merge/],
    ['a tested merge of another head', (w) => { w[`git/commits/${TESTED}`].parents[1].sha = OTHER; }, /not GitHub's merge/],
    ['a failed run', (w) => setRuns(w, [prRun({ conclusion: 'failure' })]), /is "failure"/],
    ['a canceled run', (w) => setRuns(w, [prRun({ conclusion: 'cancelled' })]), /is "cancelled"/],
    ['a run that does not end', (w) => setRuns(w, [prRun({ status: 'in_progress', conclusion: null })]), /is "in_progress"/],
    ['a green and a failed run of the same tree', (w) => setRuns(w, [prRun({ id: 101 }), prRun({ conclusion: 'failure' })]), /run 100 .* is "failure"/],
    ['an old run', (w) => setRuns(w, [prRun({ created_at: '2026-12-24T11:00:00Z' })]), /more than 7 days old/],
    ['a run without a date', (w) => setRuns(w, [prRun({ created_at: undefined })]), /days old/],
    ['a pull request of documentation only', (w) => setJobs(w, allJobs().map((j) => (j.name === 'Build' ? { ...j, conclusion: 'skipped' } : j))), /"Build" is "skipped"/],
    ['a failed job in a green run', (w) => setJobs(w, [...allJobs(), job('Something new', 'failure')]), /"Something new" is "failure"/],
    ['a job that is missing', (w) => setJobs(w, allJobs().filter((j) => j.name !== 'Rust core (ubuntu-24.04-arm, native)')), /no job "Rust core \(ubuntu-24.04-arm, native\)"/],
    ['Rust jobs of which one was skipped', (w) => setJobs(w, allJobs().map((j) => (j.name === C.RUST_JOBS[1] ? { ...j, conclusion: 'skipped' } : j))), /"Rust core .*" is "skipped"/],
    ['Rust jobs that were skipped and also ran', (w) => setJobs(w, [...allJobs(), withoutRust().pop()!]), /some of the Rust jobs/],
    ['one Rust job beside the skipped ones', (w) => setJobs(w, [...withoutRust(), job(C.RUST_JOBS[0])]), /some of the Rust jobs/],
    ['no Rust job at all', (w) => setJobs(w, withoutRust().slice(0, -1)), /no job "Rust core/],
    ...['failure', 'cancelled', 'timed_out', 'neutral', null].flatMap((c): [string, (w: World) => void, RegExp][] => [
      [`a Rust job that ended as ${c}`, (w) => setJobs(w, allJobs().map((j) => (j.name === C.RUST_JOBS[0] ? job(j.name, c) : j))), /"Rust core/],
      [`the Rust jobs as one entry that is ${c}`, (w) => setJobs(w, withoutRust().map((j) => (j.name === C.RUST_SKIPPED ? job(j.name, c) : j))), /"Rust core/],
    ]),
    ['the Rust jobs as one entry that succeeded', (w) => setJobs(w, withoutRust().map((j) => (j.name === C.RUST_SKIPPED ? job(j.name) : j))), /no job "Rust core/],
    ['another matrix that was skipped', (w) => setJobs(w, [...withoutRust().filter((j) => !j.name.startsWith('Determinism')), job('Determinism (${{ matrix.engine }})', 'skipped')]), /"Determinism .* is "skipped"/],
    ['another skipped job beside the skipped Rust jobs', (w) => setJobs(w, withoutRust().map((j) => (j.name === 'Build' ? { ...j, conclusion: 'skipped' } : j))), /"Build" is "skipped"/],
    ['a missing shard', (w) => setJobs(w, allJobs().filter((j) => j.name !== 'UI (chromium, shard 2/2)')), /shards on chromium/],
    ['no shard of an engine', (w) => setJobs(w, allJobs().filter((j) => !j.name.startsWith('UI (webkit'))), /shards on webkit/],
    ['more jobs than one page', (w) => { w[JOBS(RUN)].total_count++; }, /jobs of run 100 cannot be read/],
    ['jobs of another run', (w) => { w[JOBS(RUN)].jobs[0].run_id = 1; }, /jobs of run 100 cannot be read/],
    ['an answer of another shape', (w) => { (w as Json)[RUNS] = { message: 'x' }; }, /cannot be read/],
  ];
  it.each(refusals)('does not for %s', async (_, spoil, why) => {
    const w = good();
    spoil(w);
    const f = await find(w);
    expect(f.reuse).toBe(false);
    expect(f.why).toMatch(why);
  });

  it('does not when any one answer of GitHub is missing', async () => {
    for (const path of Object.keys(good())) {
      const w = good() as Json;
      delete w[path];
      expect((await find(w)).reuse, path).toBe(false);
    }
  });

  it('leaves out runs of other trees, and waits for one that is about to end', async () => {
    const w: World = good(), earlier = id('2');
    w[`git/commits/${earlier}`] = { ...w[`git/commits/${TESTED}`], sha: earlier, tree: { sha: OTHER } };
    const old = prRun({ id: 99, conclusion: 'failure', referenced_workflows: [{ path: `${REPO}/.github/workflows/deploy.yml@${earlier}`, ref: 'refs/pull/7/merge', sha: earlier }] });
    setRuns(w, [prRun({ status: 'in_progress', conclusion: null }), old]);
    let waits = 0;
    const f = await C.findReusable({ repo: REPO, sha: PUSHED, get: reader(w), now: NOW, sleep: async () => { if (++waits === 3) setRuns(w, [prRun(), old]); } });
    expect([f.reuse, f.run, waits]).toEqual([true, RUN, 3]);
  });

  it('asks again after a server error, not after a refusal', async () => {
    const answers = [{ ok: false, status: 502 }, { ok: true, json: async () => 1 }];
    expect(await C.api(REPO, 't', 'https://x', async () => answers.shift()!)('p')).toBe(1);
    let asked = 0;
    await expect(C.api(REPO, 't', 'https://x', async () => { asked++; return { ok: false, status: 403 }; })('p')).rejects.toThrow('HTTP 403');
    expect(asked).toBe(1);
  });
});

const PASSED = id('3'), MAIN_RUNS = 'actions/workflows/ci.yml/runs?branch=main&per_page=50';
const onMain = (n: number, over: Json = {}): Json => ({
  id: n, event: 'push', head_branch: 'main', path: '.github/workflows/ci.yml', head_sha: n === 90 ? PASSED : id('4'), head_repository: { full_name: REPO },
  status: 'completed', conclusion: 'success', created_at: new Date(NOW - (100 - n) * 3600_000).toISOString(), ...over,
});
const mainJobs = (r: Json, jobs: Json[]): Json => ({ total_count: jobs.length, jobs: jobs.map((j) => ({ ...j, run_id: r.id, head_sha: r.head_sha })) });
const rust = (conclusion: string | null = 'success') => C.RUST_JOBS.map((n) => job(n, conclusion));
const SKIPPED = () => [job('Build', 'skipped'), job(C.RUST_SKIPPED, 'skipped')];
/** main's runs, newest first: the given ones, then run 90, which passed the Rust jobs on PASSED. */
const mainRuns = (...newer: [Json, Json[]][]): Json => {
  const all: [Json, Json[]][] = [...newer, [onMain(90), [job('Build'), ...rust()]]];
  return { [MAIN_RUNS]: { total_count: 999, workflow_runs: all.map(([r]) => r) }, ...Object.fromEntries(all.map(([r, jobs]) => [JOBS(r.id), mainJobs(r, jobs)])) };
};

describe('relying on an earlier run of main for the Rust jobs', () => {
  const look = (w: Json, over: Json = {}) => C.findRustOnMain({ repo: REPO, get: reader(w), changed: (from: string) => (from === PASSED ? ['src/a.ts'] : null), rustNeeds: () => null, now: NOW, ...over });
  const YES = { ok: true, run: 90, sha: PASSED };

  it('does when the newest run that ran them passed them all and nothing they read changed since', async () => {
    const seen: string[][] = [];
    expect(await look(mainRuns(), { rustNeeds: (f: string[]) => { seen.push(f); return null; } })).toEqual(YES);
    expect(seen).toEqual([['src/a.ts']]);
    expect(await look(mainRuns(), { changed: () => [] })).toEqual(YES); // the same commit, or the same files again
    const w = mainRuns();
    w[JOBS(90)].jobs[0].conclusion = 'failure'; // "Build"
    w[MAIN_RUNS].workflow_runs[0].conclusion = 'failure';
    w[MAIN_RUNS].workflow_runs[0].event = 'schedule';
    expect(await look(w)).toEqual(YES);
  });

  it('passes over runs that ran none of them', async () => {
    for (const [r, jobs] of [
      [onMain(95), SKIPPED()],
      [onMain(95, { conclusion: 'cancelled' }), []], // canceled while it waited for its turn
      [onMain(95, { status: 'pending', conclusion: null }), []],
      [onMain(95, { status: 'in_progress', conclusion: null }), [job('Changed files', null)]],
      [onMain(95, { status: 'in_progress', conclusion: null }), rust(null)],
      [onMain(95, { event: 'pull_request', head_repository: { full_name: 'x/r' } }), rust('failure')],
    ] as [Json, Json[]][]) expect(await look(mainRuns([r, jobs])), JSON.stringify([r, jobs])).toEqual(YES);
  });

  const old = ['main', 'engine-full-scalar', 'engine-full-simd'].flatMap((p) => ['ubuntu-24.04', 'ubuntu-24.04-arm'].map((r) => job(`Rust core (${r}, ${p})`)));
  const newer: [string, Json, Json[], RegExp][] = [
    ...['failure', 'cancelled', 'timed_out', 'skipped', 'neutral'].map((c): [string, Json, Json[], RegExp] => [`one ended as ${c}`, onMain(95, { conclusion: 'failure' }), [...rust().slice(1), job(C.RUST_JOBS[0], c)], new RegExp(`run 95 .*"${c}"`)]),
    ['a red scheduled run', onMain(95, { event: 'schedule', conclusion: 'failure' }), [...rust().slice(1), job(C.RUST_JOBS[0], 'failure')], /run 95 .*"failure"/],
    ['one has failed in a run that is not over', onMain(95, { status: 'in_progress', conclusion: null }), [...rust(null).slice(1), job(C.RUST_JOBS[0], 'failure')], /run 95 .*"failure"/],
    ['it was canceled after some had passed', onMain(95, { conclusion: 'cancelled' }), rust().slice(3), /run 95 .*as they are now/],
    ['it was canceled as one entry', onMain(95, { conclusion: 'cancelled' }), [job(C.RUST_SKIPPED, 'cancelled')], /run 95 .*"cancelled"/],
    ['one is missing', onMain(95), rust().slice(1), /as they are now/],
    ['one is there twice', onMain(95), [...rust(), job(C.RUST_JOBS[0])], /as they are now/],
    ['some ran and some were skipped', onMain(95), [...rust(), job(C.RUST_SKIPPED, 'skipped')], /as they are now/],
    ['the entry for all of them succeeded', onMain(95), [job(C.RUST_SKIPPED)], /as they are now/],
    ['they had other names then', onMain(95), old, /as they are now/],
    ['it has no such job', onMain(95), [job('Build')], /as they are now/],
    ['it has no job and was not canceled', onMain(95, { conclusion: 'startup_failure' }), [], /as they are now/],
    ['one is not over though the run is', onMain(95), [...rust().slice(1), job(C.RUST_JOBS[0], null)], /as they are now/],
    ['it is a run of another workflow', onMain(95, { path: 'x.yml' }), rust(), /not what was asked for/],
    ['it is a run of another branch', onMain(95, { head_branch: 'x' }), rust(), /not what was asked for/],
    ['it is a run of another repository', onMain(95, { head_repository: null }), rust(), /not what was asked for/],
    ['it has no date', onMain(95, { created_at: undefined }), rust(), /cannot be read/],
    ['it is from the future', onMain(200), rust(), /in the last 7 days/],
  ];
  it.each(newer)('does not, and looks no further back, when in the newest run %s', async (_, r, jobs, why) => {
    const f = await look(mainRuns([r, jobs]));
    expect(f.ok).toBe(false);
    expect(f.why).toMatch(why);
  });

  it('does not when the run is old, not an ancestor, or something they read changed', async () => {
    expect((await look(mainRuns(), { now: NOW + 7 * 86_400_000 })).why).toMatch(/in the last 7 days/);
    expect((await look(mainRuns(), { changed: () => null })).why).toMatch(/what changed since run 90 of main is not known/);
    expect((await look(mainRuns(), { rustNeeds: () => 'they read src/a.ts' })).why).toBe('since run 90 of main passed them: they read src/a.ts');
    expect((await look(mainRuns(), { rustNeeds: () => undefined })).ok).toBe(false);
    expect((await look(mainRuns(), { rustNeeds: () => { throw new Error('x'); } })).why).toBe('it could not be found out (x)');
  });

  it('does not when nothing is found, or an answer is missing or cut off', async () => {
    const w = mainRuns([onMain(95), SKIPPED()]);
    for (const path of Object.keys(w)) expect((await look({ ...w, [path]: undefined })).ok, path).toBe(false);
    expect((await look({ ...w, [MAIN_RUNS]: { message: 'x' } })).ok).toBe(false);
    expect((await look({ ...w, [MAIN_RUNS]: { workflow_runs: [] } })).why).toMatch(/none of the last 0 runs/);
    expect((await look({ ...w, [MAIN_RUNS]: { workflow_runs: [onMain(95)] } })).why).toMatch(/none of the last 1 runs/);
    for (const spoil of [(j: Json) => { j.total_count++; }, (j: Json) => { j.jobs[0].run_id = 1; }, (j: Json) => { j.jobs[0].head_sha = OTHER; }]) {
      const x = structuredClone(w);
      spoil(x[JOBS(95)]);
      expect((await look(x)).why).toMatch(/jobs of run 95 cannot be read/);
    }
  });

  it('goes by the dates, whatever order GitHub lists the runs in', async () => {
    const w = mainRuns([onMain(95), rust('failure')]);
    w[MAIN_RUNS].workflow_runs.reverse();
    expect((await look(w)).why).toMatch(/run 95/);
  });
});

describe('what has to run', () => {
  const mainRun = (n: number, sha: string): Json => ({ id: n, event: 'push', head_branch: 'main', path: '.github/workflows/ci.yml', head_sha: sha });
  const deployJob = (sha: string, step = 'success', conclusion = 'success') => ({ jobs: [{ name: `Deploy / Deploy ${sha}`, conclusion, steps: [{ name: 'Deploy the site', conclusion: step }] }] });
  const MAIN = 'actions/workflows/ci.yml/runs?event=push&branch=main&status=completed&per_page=20';
  /** main deployed LIVE; the runs after it, newest first, did not deploy. */
  const world = (...after: Json[]): Json => ({
    ...good(), [MAIN]: { workflow_runs: [...after.map((_, i) => mainRun(50 - i, id('9'))), mainRun(1, LIVE)] },
    ...Object.fromEntries(after.map((a, i) => [JOBS(50 - i), a])), [JOBS(1)]: deployJob(LIVE),
  });
  const push = (files: Record<string, string[]>, w: object = world(), over: Json = {}) => C.decide({
    event: 'push', repo: REPO, sha: PUSHED, before: BASE, get: reader(w), now: NOW, sleep: async () => {}, changed: (from: string) => files[from] ?? null, ...over,
  });
  const docs = ['README.md', 'docs/a.png'], code = ['README.md', 'src/a.ts'];
  const does = ({ code: c, run, rust }: Decision) => ({ code: c, run, rust });
  const FULL = { code: true, run: true, rust: true }, NOTHING = { code: false, run: false, rust: false }, DEPLOY = { code: true, run: false, rust: false };
  const NO_RUST = { code: true, run: true, rust: false }, ONLY_RUST = { code: true, run: false, rust: true };

  it('knows documentation', () => {
    expect([docs, code, [], ['src/docs/a.ts'], ['a.mdx']].map(C.onlyDocs)).toEqual([true, false, false, false, false]);
  });

  const pr = (files: string[] | null, rustNeeds: (f: string[]) => string | null = () => 'a reason', over: Json = {}) =>
    C.decide({ event: 'pull_request', repo: REPO, sha: PUSHED, base: BASE, changed: () => files, rustNeeds, get: reader(good()), now: NOW, ...over });

  it('on a pull request: everything, but for documentation; never the reuse', async () => {
    expect(does(await pr(code))).toEqual(FULL);
    expect(does(await pr(docs))).toEqual(NOTHING);
    expect(does(await pr([]))).toEqual(FULL);
    expect(does(await pr(null))).toEqual(FULL);
  });

  it('on a pull request: no Rust jobs when it changes nothing they read, and only when that is known', async () => {
    const seen: string[][] = [];
    expect(does(await pr(code, (f) => { seen.push(f); return null; }))).toEqual(NO_RUST);
    expect(seen).toEqual([code]);
    const none = () => null;
    expect(does(await pr(docs, none))).toEqual(NOTHING);
    expect(does(await pr([], none))).toEqual(FULL);
    expect(does(await pr(null, none))).toEqual(FULL);
    expect(does(await pr(code, none, { base: '' }))).toEqual(FULL);
    expect(does(await pr(code, none, { attempt: 2 }))).toEqual(FULL);
    expect(does(await pr(code, () => { throw new Error('x'); }))).toEqual(FULL);
    expect(does(await pr(code, () => undefined as unknown as null))).toEqual(FULL);
    expect(does(await pr(code, undefined, { rustNeeds: undefined }))).toEqual(FULL);
  });

  it('on main: the Rust jobs are skipped only when the pull request ran them, or an earlier run of main stands in', async () => {
    const rustNeeds = () => null;
    expect(does(await push({ [BASE]: code }, world(), { rustNeeds }))).toEqual(DEPLOY);
    const w = world();
    w[JOBS(RUN)] = { total_count: withoutRust().length, jobs: withoutRust() };
    expect(does(await push({ [BASE]: code }, w, { rustNeeds }))).toEqual(ONLY_RUST); // (GitHub does not list main's runs)
    Object.assign(w, mainRuns());
    expect(does(await push({ [BASE]: code, [PASSED]: code }, w, { rustNeeds }))).toEqual(DEPLOY);
    expect(does(await push({ [BASE]: code, [PASSED]: code }, w, { rustNeeds: () => 'a reason' }))).toEqual(ONLY_RUST);
    expect(does(await push({ [BASE]: code }, w, { rustNeeds }))).toEqual(ONLY_RUST);
    for (const over of [{ setting: 'off' }, { attempt: 2 }, { event: 'schedule' }]) expect(does(await push({ [BASE]: code, [PASSED]: code }, w, { rustNeeds, ...over }))).toEqual(FULL);
    w[`git/commits/${TESTED}`].tree.sha = OTHER;
    expect(does(await push({ [BASE]: code, [PASSED]: code }, w, { rustNeeds }))).toEqual(FULL);
  });

  it('on main: only the deploy when the pull request tested the tree, else everything', async () => {
    expect(does(await push({ [BASE]: code }))).toEqual(DEPLOY);
    const w = world();
    w[`git/commits/${TESTED}`].tree.sha = OTHER;
    expect(does(await push({ [BASE]: code }, w))).toEqual(FULL);
    expect(does(await push({}, {}))).toEqual(FULL);
  });

  it('everything when reuse is off, when all jobs are run again, and in the scheduled run', async () => {
    for (const setting of ['off', 'false', 'no', 'x']) expect(does(await push({ [BASE]: code }, world(), { setting })), setting).toEqual(FULL);
    for (const setting of ['', 'on', 'true']) expect(does(await push({ [BASE]: code }, world(), { setting })), setting).toEqual(DEPLOY);
    expect(does(await push({ [BASE]: code }, world(), { attempt: 2 }))).toEqual(FULL);
    expect(does(await push({ [BASE]: docs, [LIVE]: docs }, world(), { event: 'schedule' }))).toEqual(FULL);
  });

  it('nothing for documentation on top of what is deployed', async () => {
    expect(does(await push({ [BASE]: docs, [LIVE]: docs }))).toEqual(NOTHING);
    expect(does(await push({ [BASE]: docs, [LIVE]: docs }, world({ jobs: [] })))).toEqual(NOTHING);
  });

  it('does not strand code that documentation landed on (#296)', async () => {
    const w = world({ jobs: [job('Deploy', 'cancelled')] });
    w[JOBS(RUN)].jobs.find((j: Json) => j.name === 'Build').conclusion = 'skipped'; // the documentation's own pull request
    const d = await push({ [BASE]: docs, [LIVE]: code }, w);
    expect(does(d)).toEqual(FULL);
    expect(d.why).toMatch(/not known to be deployed; run 100 .*"Build" is "skipped"/);
    // Unknown is not deployed either: no deploy found, GitHub not answering, or a commit that is not on main.
    expect(does(await push({ [BASE]: docs, [LIVE]: docs }, { ...w, [MAIN]: { workflow_runs: [] } }))).toEqual(FULL);
    expect(does(await push({ [BASE]: docs, [LIVE]: docs }, { ...w, [MAIN]: undefined }))).toEqual(FULL);
    expect(does(await push({ [BASE]: docs }, w))).toEqual(FULL);
  });

  it('takes for deployed only what a finished deploy put there', async () => {
    const sha = id('9');
    for (const j of [deployJob(sha, 'skipped'), deployJob(sha, 'success', 'failure'), deployJob(OTHER)]) expect(await C.lastDeployed({ get: reader(world(j)) })).toBe(LIVE);
    expect(await C.lastDeployed({ get: reader(world(deployJob(sha))) })).toBe(sha);
  });

  it('says what it relied on, or why everything runs, without markup from outside', async () => {
    expect(C.summary(await push({ [BASE]: code }), REPO)).toContain(`[CI run ${RUN}](https://github.com/${REPO}/actions/runs/${RUN}) of #7`);
    expect(C.summary({ ...FULL, why: 'a <b>\n[x](y)' }, REPO)).toBe('### Full run\n\nBecause a &#60;b&#62; &#91;x&#93;(y).\n');
    expect(C.summary(await pr(code, () => null), REPO)).toMatch(/^### Everything runs but the Rust jobs\n\nBecause .*nothing that the Rust jobs read/);
    const w = world();
    w[JOBS(RUN)] = { total_count: withoutRust().length, jobs: withoutRust() };
    expect(C.summary(await push({ [BASE]: code }, w), REPO)).toMatch(/^### Only the Rust jobs run\n\n\[CI run 100\].* it skipped the Rust jobs\.[^]*no earlier run of main stands in for them: it could not be found out/);
    const both = C.summary(await push({ [BASE]: code, [PASSED]: code }, { ...w, ...mainRuns() }, { rustNeeds: () => null }), REPO);
    expect(both).toContain(`[CI run ${RUN}](https://github.com/${REPO}/actions/runs/${RUN}) of #7`);
    expect(both).toContain(`[CI run 90](https://github.com/${REPO}/actions/runs/90) of main passed those on \`${PASSED}\``);
  });
});

describe('ci.yml', () => {
  const text = workflow('ci.yml');
  const blocks = text.slice(text.indexOf('\njobs:\n')).split(/\n(?= {2}[\w-]+:\n)/).slice(1).map((b) => ({ id: /^ {2}([\w-]+):/.exec(b)![1], name: /\n {4}name: (.*)/.exec(b)![1], text: b }));
  const needs = (b: { text: string }) => /\n {4}needs: \[(.*)\]/.exec(b.text)![1].split(', ');
  const others = blocks.filter((b) => b.id !== 'deploy');

  it('has only jobs that a reused run is checked for, and those', () => {
    const names = others.filter((b) => b.id !== 'ui').flatMap((b) => {
      const lists = [...b.name.matchAll(/\$\{\{ matrix\.(\w+) \}\}/g)].map(([hole, key]) => [hole, new RegExp(`\\n {8}${key}: \\[(.*)\\]`).exec(b.text)![1].split(', ')] as const);
      return lists.reduce((all, [hole, values]) => all.flatMap((n) => values.map((v) => n.replace(hole, v))), [b.name]);
    });
    expect(names.sort()).toEqual([...C.REQUIRED_JOBS, ...C.RUST_JOBS].sort());
    expect(blocks.find((b) => b.id === 'rust')!.name).toBe(C.RUST_SKIPPED);
    expect(blocks.find((b) => b.id === 'ui')!.name).toBe('UI (${{ matrix.engine }}, shard ${{ matrix.shard }}/${{ matrix.of }})');
  });

  it('deploys only on a push, after "CI passed" and every other job', () => {
    const gate = blocks.find((b) => b.id === 'gate')!, deploy = blocks.find((b) => b.id === 'deploy')!;
    expect(deploy.name).toBe('Deploy');
    expect(needs(gate).sort()).toEqual(others.map((b) => b.id).filter((x) => x !== 'gate').sort());
    expect(needs(deploy).sort()).toEqual(others.map((b) => b.id).sort());
    for (const x of ['unit', 'build', 'rust', 'engines', 'plan', 'ui', 'firefox', 'report']) expect(gate.text).toContain(`\${{ needs.${x}.result }}`);
    for (const x of ["github.event_name == 'push'", "needs.gate.result == 'success'", "!contains(needs.*.result, 'failure')", "!contains(needs.*.result, 'cancelled')", '!cancelled()']) expect(deploy.text).toContain(x);
  });

  it('goes by `rust` for the Rust jobs and by `run` for the rest, and runs everything when it cannot decide', () => {
    const first = (id: string) => /\n {4}if: (.*)/.exec(blocks.find((b) => b.id === id)!.text)?.[1];
    expect(first('rust')).toBe("${{ needs.changes.outputs.rust == 'true' }}");
    for (const x of ['unit', 'build', 'plan']) expect(first(x), x).toBe("${{ needs.changes.outputs.run == 'true' }}");
    for (const x of ['engines', 'ui', 'firefox']) expect([first(x), /\n {4}needs: (.*)/.exec(blocks.find((b) => b.id === x)!.text)![1]], x).toEqual([undefined, expect.stringContaining('build')]);
    expect(blocks.find((b) => b.id === 'rust')!.text).toContain('\n    needs: changes\n');
    expect(blocks.find((b) => b.id === 'changes')!.text).toContain("printf 'code=true\\nrun=true\\nrust=true\\n'");
  });

  it('"CI passed" is green only when each group succeeded, or was skipped as decided', () => {
    const script = /\n {8}run: \|\n([\s\S]*)/.exec(blocks.find((b) => b.id === 'gate')!.text)![1].split('\n').filter((l) => l.startsWith(' '.repeat(10))).map((l) => l.slice(10)).join('\n');
    expect(script).toContain('check "$RUST" "$RUST_RESULT"');
    const gate = (run: string, rust: string, results: string, rustResult: string, over: Json = {}) =>
      spawnSync('bash', ['-e', '-c', script], { encoding: 'utf8', env: { CHANGES: 'success', UI_EXCEPTIONS: 'success', PR: '', REPO: REPO, RUN: run, RUST: rust, RESULTS: results, RUST_RESULT: rustResult, ...over } }).status === 0;
    const ENDS = ['success', 'skipped', 'failure', 'cancelled', ''];
    const all = (x: string) => Array(7).fill(x).join(' ');
    const green: string[] = [];
    for (const run of ['true', 'false', '']) for (const rust of ['true', 'false', '']) for (const a of ENDS) for (const b of ENDS) if (gate(run, rust, all(a), b)) green.push([run, rust, a, b].join());
    expect(green).toEqual(['true,true,success,success', 'true,false,success,skipped', 'false,true,skipped,success', 'false,false,skipped,skipped']);
    for (const bad of ['skipped', 'failure', 'cancelled']) expect(gate('true', 'false', `${all('success')} ${bad}`, 'skipped'), bad).toBe(false);
    expect(gate('false', 'true', `${all('skipped')} success`, 'success')).toBe(false);
    for (const over of [{ CHANGES: 'failure' }, { UI_EXCEPTIONS: 'failure' }]) expect(gate('true', 'true', all('success'), 'success', over)).toBe(false);
  });

  it('calls deploy.yml by the path that says which commit a run tested, and nothing else', () => {
    expect([...text.matchAll(/\n {4}uses: (.*)/g)].map((m) => m[1])).toEqual(['./.github/workflows/deploy.yml']);
    expect(workflow('deploy.yml')).toMatch(/\n {4}name: Deploy \$\{\{ inputs\.sha \|\| github\.sha \}\}\n/);
    expect(workflow('deploy.yml')).toContain('\n      - name: Deploy the site\n');
  });
});
