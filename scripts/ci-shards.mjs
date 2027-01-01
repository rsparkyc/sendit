#!/usr/bin/env node
/**
 * Splits the browser UI tests over CI's `ui` jobs by measured time (README, "Browser shards"; .github/workflows/ci.yml,
 * jobs "plan" and "report").
 *
 *   node scripts/ci-shards.mjs plan <list.json> <dir> [timings.json]     list.json: `playwright test --list --reporter=json`.
 *        Writes <dir>/<engine>-<n>.txt (Playwright --test-list files), <dir>/plan.json and <dir>/timings.json (what it
 *        weighed the tests by), and the job matrix to $GITHUB_OUTPUT. Fails unless every test is in exactly one shard.
 *   node scripts/ci-shards.mjs report <dir> <merged.json>                planned and actual time of each shard, on the run's
 *        summary. Fails when a planned test has no result (skipped is a result). Being out of balance is a warning.
 *   node scripts/ci-shards.mjs record <dir> <merged.json> <timings.json> writes the timings with this run's added.
 *
 * Timings only ever move tests between shards: without them, or with a damaged file, the averages in
 * scripts/ci-shards-seed.json do, and without those every test weighs the same.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

/** GitHub runs at most 20 jobs of the account at once: these, and the 5 that run beside them (README). */
export const SHARDS = 13;
/** Playwright's workers in each job (half the cores of a GitHub runner). */
export const WORKERS = 2;
/**
 * How much faster a test goes while the other worker is idle: two tests share a runner's cores, and each is then this much
 * slower (15 WebKit planner tests seen both ways in 6 CI runs, #408). So a shard whose last tests run alone, as those with a
 * lock do, loses next to nothing; but their times must be made those of a shared runner, or they look half as long as they are.
 */
const ALONE = 1.87;
/** Runs a test's time is the median of: one slow runner does not move it, a real change shows after three. */
const SAMPLES = 5;
/** A skipped test still costs a moment; and a time for when nothing at all is known. */
const SKIPPED_S = 0.05, UNKNOWN_S = 20;
/** Slowest shard over the mean: a plan can be near 1; a run has runners that differ up to 1.7 times in speed. */
const PLANNED_LIMIT = 1.2, ACTUAL_LIMIT = 1.5;

const SEP = ' › ';
const sum = (xs) => xs.reduce((a, x) => a + x, 0);
const mean = (xs) => (xs.length ? sum(xs) / xs.length : 0);
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** Every test of a Playwright JSON report, one entry per engine: `key` is "engine › file › describe › title", without line numbers. */
export function testsIn(report) {
  const out = [];
  const walk = (suite, titles) => {
    for (const sp of suite.specs ?? []) {
      for (const t of sp.tests ?? []) {
        const path = [...titles, sp.title];
        out.push({ key: [t.projectName, sp.file, ...path].join(SEP), engine: t.projectName, file: sp.file, titles: path, results: t.results ?? [] });
      }
    }
    for (const c of suite.suites ?? []) walk(c, [...titles, c.title]);
  };
  for (const file of report.suites ?? []) walk(file, []);
  return out;
}

/** A spec whose tests must stay together, in order: any `serial` in it keeps the whole file in one shard. */
export const isSerial = (source) => /\bmode:\s*['"`]serial['"`]|\bdescribe\.serial\b/.test(source);

/**
 * Version 1 was recorded with antialiased WebGL on Chromium, and with the times of tests that ran alone as they were. Until
 * `main` has saved newer ones, they are converted by what was measured for #408. Can go once no cache has version 1.
 */
const VERSION = 2;
const sinceV1 = (key) => (key.startsWith('chromium') ? 0.65 : /^webkit › (planner|explore)\.e2e\.ts › /.test(key) ? 1.5 : 1);

/** The recorded timings, or none when the text is missing or damaged: { "engine › file › title": [seconds, ...] }, 0 for skipped. */
export function parseTimings(text) {
  try {
    const { version, tests } = JSON.parse(text);
    if (![1, VERSION].includes(version) || typeof tests !== 'object' || tests === null) return {};
    const good = (s) => Array.isArray(s) && s.length > 0 && s.every((x) => Number.isFinite(x) && x >= 0);
    const now = (key, s) => (version === VERSION ? s : s.map((x) => x * sinceV1(key)));
    return Object.fromEntries(Object.entries(tests).filter(([, s]) => good(s)).map(([key, s]) => [key, now(key, s)]));
  } catch {
    return {};
  }
}

/** What a test is expected to take: its own median; new, the average of its file; in a new file, that of the engine's tests that run. */
export function weigher(timings, seed = {}) {
  const byFile = new Map(), ran = new Map();
  const add = (map, k, x) => (map.get(k) ?? map.set(k, []).get(k)).push(x);
  for (const [key, samples] of Object.entries(timings)) {
    const [engine, file] = key.split(SEP), s = median(samples);
    add(byFile, engine + SEP + file, s);
    if (s > 0) add(ran, engine, s);
  }
  const usable = (x) => Number.isFinite(x) && x >= 0;
  return (test) => {
    const own = timings[test.key], file = byFile.get(engineFile(test)), seeds = seed?.[test.engine] ?? {};
    const s = own ? median(own)
      : file ? mean(file)
      : usable(seeds[test.file]) ? seeds[test.file]
      : mean(ran.get(test.engine) ?? Object.values(seeds).filter((x) => usable(x) && x > 0)) || UNKNOWN_S;
    return Math.max(s, SKIPPED_S);
  };
}
const engineFile = (t) => t.engine + SEP + t.file;

/** How long a shard with these units takes: its workers share the work, but a unit stays on one of them. */
const timeOf = (total, longest) => Math.max(total / WORKERS, longest);

/** Longest first, each into the shard that is then done earliest. */
export function pack(units, count) {
  const shards = Array.from({ length: count }, () => ({ units: [], total: 0, longest: 0 }));
  for (const u of [...units].sort((a, b) => b.seconds - a.seconds || (a.name < b.name ? -1 : 1))) {
    const after = (s) => timeOf(s.total + u.seconds, Math.max(s.longest, u.seconds));
    const best = shards.reduce((a, b) => (after(b) < after(a) || (after(b) === after(a) && b.total < a.total) ? b : a));
    best.units.push(u);
    best.total += u.seconds;
    best.longest = Math.max(best.longest, u.seconds);
  }
  return shards.map((s) => ({ units: s.units, seconds: timeOf(s.total, s.longest) }));
}

/** The plan: `serialFiles` whole, `count` shards given one by one to the engine whose slowest shard is the slowest. */
export function makePlan(tests, { weigh, serialFiles = new Set(), count = SHARDS }) {
  const units = new Map();
  for (const t of tests) {
    const serial = serialFiles.has(t.file), name = serial ? engineFile(t) : t.key;
    const u = units.get(name) ?? units.set(name, { name, serial, engine: t.engine, seconds: 0, tests: [] }).get(name);
    u.seconds += weigh(t);
    u.tests.push(t.key);
  }
  const engines = [...new Set(tests.map((t) => t.engine))].map((engine) => {
    const own = [...units.values()].filter((u) => u.engine === engine);
    return { engine, own, shards: pack(own, 1) };
  });
  const slowest = (e) => Math.max(...e.shards.map((s) => s.seconds));
  for (let n = engines.length; n < count; n++) {
    const e = engines.reduce((a, b) => (slowest(b) > slowest(a) ? b : a));
    e.shards = pack(e.own, e.shards.length + 1);
  }
  return { shards: engines.flatMap(({ engine, shards }) => shards.map((s, i) => ({ engine, shard: i + 1, of: shards.length, ...s }))) };
}

/** A shard's --test-list file. */
export const listFile = (shard) => shard.units.flatMap((u) => u.tests).map((key) => `[${shard.engine}]${key.slice(shard.engine.length)}\n`).join('');

/**
 * What is wrong with the shards' list files, read the way Playwright 1.65 reads them (loadTestList in its runner): split at
 * "›", trimmed, and an entry also takes every test under a describe of that name. Playwright says nothing about an entry
 * that matches no test, so this has to. Empty when every test is in exactly one shard.
 */
export function problems(tests, lists) {
  const entries = lists.map((text) => new Set(text.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).map((l) => l.split('›').map((x) => x.trim()).join(SEP))));
  const out = [];
  for (const t of tests) {
    const names = t.titles.map((_, i) => [`[${t.engine}]`, t.file, ...t.titles.slice(0, i + 1)]);
    // A title that would be split or trimmed can match nothing.
    const matchable = names.filter((n) => n.every((x) => x === x.trim() && !/[›\n\r]/.test(x))).map((n) => n.join(SEP));
    const found = entries.filter((e) => matchable.some((n) => e.has(n))).length;
    if (found !== 1) out.push(`${JSON.stringify(t.key)} is in ${found} shards${found ? ' (a test and a describe of the same name?)' : ' (Playwright\'s test lists cannot name a title with "›", a line break, or a space at either end)'}`);
  }
  const keys = new Set(tests.map((t) => t.key));
  if (keys.size !== tests.length) out.push(`${tests.length - keys.size} tests have the name of another in their file`);
  return out;
}

const plannedTests = (plan) => plan.shards.flatMap((s) => s.units.flatMap((u) => u.tests));

/** The planned tests without a result: their job died, or was never given them. */
export function missing(plan, results) {
  const have = new Set(results.filter((t) => t.results.length > 0).map((t) => t.key));
  return plannedTests(plan).filter((k) => !have.has(k));
}

/** Seconds from a shard's first test starting to its last one ending, for each shard; null when none ran. */
export function actualTimes(plan, results) {
  const byKey = new Map(results.map((t) => [t.key, t]));
  return plan.shards.map((s) => {
    const ran = s.units.flatMap((u) => u.tests).flatMap((k) => byKey.get(k)?.results ?? []).filter((r) => r.status !== 'skipped')
      .map((r) => [Date.parse(r.startTime), Date.parse(r.startTime) + r.duration]).filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b));
    return ran.length ? (Math.max(...ran.map((r) => r[1])) - Math.min(...ran.map((r) => r[0]))) / 1000 : null;
  });
}

const slowestOverMean = (xs) => (xs.length ? Math.max(...xs) / mean(xs) : 0);

/** What to say about the balance; never a failure, for runner speed must not turn CI red. */
export function warnings(plan, actual) {
  const planned = plan.shards.map((s) => s.seconds), ran = actual.filter((x) => x !== null), out = [];
  const p = slowestOverMean(planned), a = slowestOverMean(ran);
  if (p > PLANNED_LIMIT) out.push(`The slowest shard was planned at ${p.toFixed(2)} times the mean.`);
  if (a > ACTUAL_LIMIT) out.push(`The slowest shard took ${a.toFixed(2)} times the mean: a slow runner if it was planned even, otherwise timings that are out of date.`);
  const share = sum(plan.shards.flatMap((s) => s.units.map((u) => u.seconds))) / WORKERS / plan.shards.length;
  for (const u of plan.shards.flatMap((s) => s.units)) {
    if (u.seconds > share) out.push(`${u.name} takes ${clock(u.seconds)} on one worker, more than an even shard (${clock(share)}): ${u.serial ? 'split the file, or make it parallel' : 'split the test'}.`);
  }
  return out;
}

/** What each test of a shard would have taken, ms, with another beside it all the time (ALONE). By key; only those that ran. */
function sharedTimes(shard, byKey) {
  const ran = shard.units.flatMap((u) => u.tests).map((key) => ({ key, r: byKey.get(key) })).filter(({ r }) => r && r.status !== 'skipped')
    .map(({ key, r }) => ({ key, from: Date.parse(r.startTime), to: Date.parse(r.startTime) + r.duration }));
  return new Map(ran.map((t) => {
    let alone = 0, at = t.from;
    for (const o of ran.filter((x) => x !== t && x.to > t.from && x.from < t.to).sort((a, b) => a.from - b.from)) {
      alone += Math.max(0, o.from - at);
      at = Math.max(at, o.to);
    }
    alone += Math.max(0, t.to - at);
    return [t.key, t.to - t.from + (ALONE - 1) * alone];
  }));
}

/**
 * The timings with a run's results added; tests that are gone are dropped. A slow runner slows all tests of its shard alike
 * (up to 1.7 times), and they would then be taken for long ones, so each shard's times are divided by how much slower than
 * planned it was, against the run's median shard.
 */
export function record(timings, plan, results) {
  const byKey = new Map(results.map((t) => [t.key, t.results.at(-1)])), out = {}, slowness = new Map();
  const shared = new Map(plan.shards.flatMap((s) => [...sharedTimes(s, byKey)]));
  const took = (key) => (byKey.get(key)?.status === 'passed' ? shared.get(key) / 1000 : 0);
  const ratios = plan.shards.map((s) => sum(s.units.flatMap((u) => u.tests).map(took)) / sum(s.units.map((u) => u.seconds)));
  const usual = median(ratios.filter((x) => x > 0));
  plan.shards.forEach((s, i) => s.units.forEach((u) => u.tests.forEach((key) => slowness.set(key, ratios[i] / usual))));
  for (const key of [...slowness.keys()].sort()) {
    const r = byKey.get(key), was = timings[key] ?? [];
    if (r?.status !== 'passed' && r?.status !== 'skipped') {
      if (was.length) out[key] = was;
      continue;
    }
    const now = r.status === 'skipped' ? 0 : Math.max(0.1, Math.round((took(key) / slowness.get(key)) * 10) / 10);
    // A test that began or ceased to be skipped starts over: the old times say nothing about it.
    out[key] = [...was.filter((x) => (x === 0) === (now === 0)), now].slice(-SAMPLES);
  }
  return out;
}

const clock = (s) => `${Math.floor(Math.round(s) / 60)}m${String(Math.round(s) % 60).padStart(2, '0')}s`;
const read = (file) => (file && existsSync(file) ? readFileSync(file, 'utf8') : '');
const json = (file) => JSON.parse(readFileSync(file, 'utf8'));
/** Test titles are a pull request's own text: no workflow command and no Markdown may come of them. */
const command = (s) => s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const markdown = (s) => s.replace(/[\r\n]+/g, ' ').replace(/[\\`*_[\]<>|&@#]/g, (c) => `&#${c.charCodeAt(0)};`);

function planCommand([listJson, dir, timingsFile]) {
  const list = json(listJson), tests = testsIn(list);
  if (list.errors?.length) throw new Error(`Playwright could not list the tests: ${list.errors.map((e) => e.message).join('\n')}`);
  for (const engine of ['chromium', 'webkit']) if (!tests.some((t) => t.engine === engine)) throw new Error(`No ${engine} tests listed`);
  const text = read(timingsFile), timings = parseTimings(text);
  let seed = {};
  try { seed = json(resolve(import.meta.dirname, 'ci-shards-seed.json')); } catch (e) { console.log(`::warning title=Browser shards::No seed: ${command(String(e))}`); }
  const known = tests.filter((t) => timings[t.key]).length;
  if (text && !known) console.log('::warning title=Browser shards::The recorded timings cannot be read; using scripts/ci-shards-seed.json.');
  const serialFiles = new Set([...new Set(tests.map((t) => t.file))].filter((f) => isSerial(readFileSync(resolve(list.config.rootDir, f), 'utf8'))));
  const plan = { known, ...makePlan(tests, { weigh: weigher(timings, seed), serialFiles }) };

  mkdirSync(dir, { recursive: true });
  const files = plan.shards.map((s) => resolve(dir, `${s.engine}-${s.shard}.txt`));
  plan.shards.forEach((s, i) => writeFileSync(files[i], listFile(s)));
  const wrong = problems(tests, files.map((f) => readFileSync(f, 'utf8')));
  if (wrong.length) throw new Error(`The shards do not have every test exactly once:\n${wrong.join('\n')}`);
  writeFileSync(resolve(dir, 'plan.json'), JSON.stringify(plan));
  writeFileSync(resolve(dir, 'timings.json'), JSON.stringify({ version: VERSION, tests: timings }));

  console.log(`${tests.length} tests, ${known} with recorded times; whole files: ${[...serialFiles].join(', ') || 'none'}`);
  for (const s of plan.shards) console.log(`${s.engine} ${s.shard}/${s.of}: ${s.units.flatMap((u) => u.tests).length} tests, ${clock(s.seconds)}`);
  const matrix = JSON.stringify(plan.shards.map(({ engine, shard, of }) => ({ engine, shard, of })));
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `matrix=${matrix}\n`);
}

function reportCommand([dir, merged]) {
  const plan = json(resolve(dir, 'plan.json')), results = testsIn(json(merged));
  const actual = actualTimes(plan, results), lost = missing(plan, results), warn = warnings(plan, actual);
  const planned = plan.shards.map((s) => s.seconds), ran = actual.filter((x) => x !== null), count = plannedTests(plan).length;
  const lines = [
    '### Browser shards', '',
    `${count} tests planned, ${plan.known} by recorded times, ${lost.length} without a result. From the first test's start to the last one's end:`, '',
    '| shard | tests | planned | actual |', '|---|---|---|---|',
    ...plan.shards.map((s, i) => `| ${s.engine} ${s.shard}/${s.of} | ${s.units.flatMap((u) => u.tests).length} | ${clock(s.seconds)} | ${actual[i] === null ? 'no test ran' : clock(actual[i])} |`),
    `| **slowest / mean** | | ${clock(Math.max(...planned))} / ${clock(mean(planned))} | ${ran.length ? `${clock(Math.max(...ran))} / ${clock(mean(ran))}` : ''} |`,
    ...(warn.length ? ['', ...warn.map((w) => `- ⚠️ ${markdown(w)}`)] : []),
    ...(lost.length ? ['', '**Planned, but without a result:**', '', ...lost.slice(0, 50).map((k) => `- ${markdown(k)}`), ...(lost.length > 50 ? [`- and ${lost.length - 50} more`] : [])] : []),
  ];
  const text = `${lines.join('\n')}\n`;
  process.stdout.write(text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n${text}`);
  for (const w of warn) console.log(`::warning title=Browser shards::${command(w)}`);
  if (lost.length) {
    console.log(`::error title=Browser shards::${lost.length} planned tests have no result (listed in the run's summary).`);
    process.exitCode = 1;
  }
}

function recordCommand([dir, merged, out]) {
  const timings = record(parseTimings(read(resolve(dir, 'timings.json'))), json(resolve(dir, 'plan.json')), testsIn(json(merged)));
  mkdirSync(dirname(resolve(out)), { recursive: true });
  writeFileSync(out, JSON.stringify({ version: VERSION, tests: timings }));
  console.log(`${Object.keys(timings).length} tests recorded`);
}

if (process.argv[1] && import.meta.filename === resolve(process.argv[1])) {
  const [name, ...args] = process.argv.slice(2);
  const run = { plan: planCommand, report: reportCommand, record: recordCommand }[name];
  if (!run) throw new Error('usage: ci-shards.mjs plan|report|record ...');
  run(args);
}
