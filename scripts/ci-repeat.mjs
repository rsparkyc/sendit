#!/usr/bin/env node
/**
 * Repeats chosen browser tests on several CI runners, to see how often they fail (README, "Repeating a browser test";
 * .github/workflows/repeat.yml, started by hand).
 *
 *   node scripts/ci-repeat.mjs plan <list.json> <dir> [timings.json]   list.json: `playwright test --list --reporter=json`.
 *        What to run comes from the environment: FILES, GREP, ENGINE, REPEATS, RUNNERS. Writes <dir>/<engine>.txt (Playwright
 *        --test-list files) and <dir>/plan.json, and the job matrix to $GITHUB_OUTPUT.
 *   node scripts/ci-repeat.mjs summary <dir> <results>                 one row per test, from the runners' JSON reports
 *        (<results>/<engine>-<runner>.json). Fails when a test failed or something planned did not run to its end.
 *
 * It only reads the recorded test times (to estimate how long this takes), never writes them.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { isSerial, listFile, parseTimings, problems, testsIn, weigher, WORKERS } from './ci-shards.mjs';

export const ENGINES = ['chromium', 'webkit'];
/** Runs of a test per engine; runners per engine (both engines: twice as many jobs). */
export const MAX_REPEATS = 200, MAX_RUNNERS = 5;
/** What the workflow gives the tests (its --global-timeout), and from when on the plan warns that they may not fit. */
export const LIMIT_MIN = 50;
const WARN_MIN = 40;
/** Neighbors come from files whose tests take about this long: long enough to be real work, and not skipped on the engine. */
const NEIGHBOR_S = [15, 90];

/** A spec with a lock: no two of its tests run at once, so repeating it alone would leave the other worker idle. */
export const hasLock = (source) => /\block:\s*['"`]/.test(source);

const whole = (name, text, max) => {
  const n = /^\d{1,6}$/.test((text ?? '').trim()) ? Number(text) : NaN;
  if (!(n >= 1 && n <= max)) throw new Error(`${name} must be a whole number from 1 to ${max}, not ${JSON.stringify(text)}`);
  return n;
};

/** The workflow's inputs, checked. They are free text: they never reach a shell. */
export function readInputs(env) {
  const files = [...new Set((env.FILES ?? '').split(/[\s,]+/).filter(Boolean).map((f) => f.replace(/^(\.\/)?e2e\//, '')))];
  if (!files.length) throw new Error('name at least one spec file, such as gizmo.e2e.ts');
  const engine = env.ENGINE ?? '';
  if (![...ENGINES, 'both'].includes(engine)) throw new Error(`the engine must be chromium, webkit or both, not ${JSON.stringify(engine)}`);
  let grep = null;
  if ((env.GREP ?? '').trim()) {
    try { grep = new RegExp(env.GREP.trim(), 'i'); } catch (e) { throw new Error(`the title filter is not a regular expression: ${e.message}`); }
  }
  return { files, grep, engines: engine === 'both' ? ENGINES : [engine], repeats: whole('repeats', env.REPEATS, MAX_REPEATS), runners: whole('runners', env.RUNNERS, MAX_RUNNERS) };
}

/** `repeats` over at most `runners` jobs, evenly, and at least one for each worker of a job (so that a test has a neighbor). */
export function split(repeats, runners) {
  const n = Math.max(1, Math.min(runners, Math.floor(repeats / WORKERS)));
  return Array.from({ length: n }, (_, i) => Math.floor(repeats / n) + (i < repeats % n ? 1 : 0));
}

/** What runs: per engine the chosen tests, their neighbors, and the repeats of each runner. `source`: a spec's text. */
export function makePlan(tests, input, { weigh, source }) {
  const missing = input.files.filter((f) => !tests.some((t) => t.file === f));
  if (missing.length) throw new Error(`no such spec among the UI tests: ${missing.join(', ')}`);
  const seconds = (ts) => ts.reduce((a, t) => a + weigh(t), 0);
  const engines = input.engines.map((engine) => {
    const own = tests.filter((t) => t.engine === engine);
    const chosen = own.filter((t) => input.files.includes(t.file) && (!input.grep || input.grep.test([t.file, ...t.titles].join(' '))));
    if (!chosen.length) throw new Error(`no ${engine} test in ${input.files.join(', ')} matches the title filter`);
    const locked = chosen.filter((t) => hasLock(source(t.file))), free = chosen.filter((t) => !locked.includes(t));
    // Other specs' tests, one of each file in turn, until they keep the other worker busy for as long as the locked ones take.
    const count = new Map();
    const spare = own
      .filter((t) => !input.files.includes(t.file) && weigh(t) >= NEIGHBOR_S[0] && weigh(t) <= NEIGHBOR_S[1] && !hasLock(source(t.file)) && !isSerial(source(t.file)))
      .map((t) => { const turn = count.get(t.file) ?? 0; count.set(t.file, turn + 1); return { t, turn }; })
      .sort((a, b) => a.turn - b.turn).map((x) => x.t);
    const neighbors = [];
    while (spare.length && seconds(free) + seconds(neighbors) < seconds(locked)) neighbors.push(spare.shift());
    const repeats = split(input.repeats, input.runners);
    const longest = Math.max(seconds(locked), (seconds(chosen) + seconds(neighbors)) / WORKERS);
    return { engine, tests: chosen.map((t) => t.key), neighbors: neighbors.map((t) => t.key), repeats, minutes: (longest * Math.max(...repeats)) / 60 };
  });
  return { engines };
}

export const matrixOf = (plan) => plan.engines.flatMap((e) => e.repeats.map((repeats, i) => ({ engine: e.engine, runner: i + 1, of: e.repeats.length, repeats })));

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const cell = (s) => s.replace(/[\\|]/g, '\\$&').replace(/\s*[\r\n]+\s*/g, ' ').replace(/</g, '&lt;');
const secs = (ms) => (ms === null ? '' : `${(ms / 1000).toFixed(1)} s`);

/** One row per planned test, and what is wrong. `reports`: "<engine>-<runner>" to that runner's JSON report. */
export function summarize(plan, reports) {
  const wrong = [], rows = [];
  for (const { engine, runner, of } of matrixOf(plan)) if (!reports[`${engine}-${runner}`]) wrong.push(`${engine} runner ${runner}/${of} left no report (canceled, or it stopped before the tests)`);
  for (const e of plan.engines) {
    const planned = e.repeats.reduce((a, x) => a + x, 0), results = new Map(), own = [];
    e.repeats.forEach((_, i) => {
      const report = reports[`${e.engine}-${i + 1}`];
      for (const t of report ? testsIn(report) : []) results.set(t.key, [...(results.get(t.key) ?? []), ...t.results.map((x) => ({ ...x, runner: i + 1 }))]);
      for (const err of report?.errors ?? []) wrong.push(`${e.engine} runner ${i + 1}: ${String(err.message ?? 'an error outside the tests').replace(/\u001b\[[0-9;]*m/g, '').split('\n')[0]}`);
    });
    for (const key of [...e.tests, ...e.neighbors]) {
      const all = results.get(key) ?? [], is = (...s) => all.filter((x) => s.includes(x.status));
      const failed = is('failed', 'timedOut'), ended = [...is('passed'), ...failed], times = ended.map((x) => x.duration);
      own.push({
        engine: e.engine, name: key.slice(e.engine.length + 3), neighbor: e.neighbors.includes(key), planned, runs: ended.length, skipped: is('skipped').length,
        failures: failed.length, runners: [...new Set(failed.map((x) => x.runner))], median: times.length ? median(times) : null, slowest: times.length ? Math.max(...times) : null,
      });
    }
    const short = own.filter((r) => r.runs + r.skipped < r.planned).length;
    if (short) wrong.push(`${e.engine}: ${short} ${short === 1 ? 'test' : 'tests'} did not run as often as planned (out of time?)`);
    if (!own.some((r) => !r.neighbor && r.runs)) wrong.push(`${e.engine}: none of the chosen tests ran`);
    rows.push(...own);
  }
  const failures = rows.reduce((a, r) => a + r.failures, 0);
  if (failures) wrong.unshift(`${failures} failed ${failures === 1 ? 'run' : 'runs'}`);
  return { rows, wrong };
}

export function markdown({ rows, wrong }) {
  const runs = (r) => `${r.runs === r.planned ? r.runs : `${r.runs} of ${r.planned}`}${r.skipped ? ` (${r.skipped} skipped)` : ''}`;
  return [
    '### Repeated browser tests', '',
    ...(wrong.length ? wrong.map((w) => `- **${cell(w)}**`) : ['No run failed.']), '',
    '| engine | test | runs | failures | median | slowest |', '|---|---|---|---|---|---|',
    ...rows.map((r) => `| ${r.engine} | ${cell(r.name)}${r.neighbor ? ' (neighbor)' : ''} | ${runs(r)} | ${r.failures ? `**${r.failures}** (runner ${r.runners.join(', ')})` : 0} | ${secs(r.median)} | ${secs(r.slowest)} |`),
    ...(wrong.length ? ['', 'Reports and traces of the runners where something failed: `repeat-report-<engine>-<runner>` on this page, under Artifacts.'] : []), '',
  ].join('\n');
}

const root = resolve(import.meta.dirname, '..');
const json = (path) => JSON.parse(readFileSync(path, 'utf8'));
const say = (text) => {
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n\n`);
};

function planCommand(list, dir, timings) {
  const input = readInputs(process.env);
  const weigh = weigher(timings && existsSync(timings) ? parseTimings(readFileSync(timings, 'utf8')) : {}, json(resolve(root, 'scripts/ci-shards-seed.json')));
  const tests = testsIn(json(list));
  const plan = makePlan(tests, input, { weigh, source: (f) => readFileSync(resolve(root, 'e2e', f), 'utf8') });
  mkdirSync(dir, { recursive: true });
  for (const e of plan.engines) {
    const keys = new Set([...e.tests, ...e.neighbors]), text = listFile({ engine: e.engine, units: [{ tests: [...keys] }] });
    const bad = problems(tests.filter((t) => keys.has(t.key)), [text]);
    if (bad.length) throw new Error(bad.join('\n'));
    writeFileSync(resolve(dir, `${e.engine}.txt`), text);
    say(`${e.engine}: ${e.tests.length} ${e.tests.length === 1 ? 'test' : 'tests'}, ${e.repeats.join(' + ')} times${e.neighbors.length ? `, beside ${e.neighbors.length} of other specs (the chosen ones take a lock)` : ''}; about ${Math.ceil(e.minutes)} min.`);
    if (e.minutes > 2 * LIMIT_MIN) throw new Error(`${e.engine} would take about ${Math.ceil(e.minutes)} min a runner, and the tests have ${LIMIT_MIN}: use fewer repeats, more runners or a title filter`);
    if (e.minutes > WARN_MIN) say(`**${e.engine} may not finish in the ${LIMIT_MIN} min the tests have:** use fewer repeats, more runners or a title filter.`);
  }
  writeFileSync(resolve(dir, 'plan.json'), JSON.stringify(plan, null, 1));
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `matrix=${JSON.stringify(matrixOf(plan))}\n`);
}

function summaryCommand(dir, results) {
  const plan = json(resolve(dir, 'plan.json')), reports = {};
  for (const { engine, runner } of matrixOf(plan)) {
    const path = resolve(results, `${engine}-${runner}.json`);
    if (existsSync(path)) reports[`${engine}-${runner}`] = json(path);
  }
  const s = summarize(plan, reports);
  say(markdown(s));
  if (s.wrong.length) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const [command, ...args] = process.argv.slice(2);
  try {
    if (command === 'plan' && args.length >= 2) planCommand(...args);
    else if (command === 'summary' && args.length === 2) summaryCommand(...args);
    else throw new Error('usage: ci-repeat.mjs plan <list.json> <dir> [timings.json] | summary <dir> <results>');
  } catch (e) {
    console.error(process.env.GITHUB_ACTIONS ? `::error::${e.message.replace(/%/g, '%25').replace(/\r?\n/g, '%0A')}` : e.message);
    process.exit(1);
  }
}
