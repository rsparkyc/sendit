/** How CI splits the browser tests over its jobs (scripts/ci-shards.mjs; README, "Browser shards"). */
import { describe, expect, it } from 'vitest';

interface Result { status: string; duration: number; startTime: string }
interface Test { key: string; engine: string; file: string; titles: string[]; results: Result[] }
interface Unit { name: string; serial: boolean; seconds: number; tests: string[] }
interface Shard { engine: string; shard: number; of: number; seconds: number; units: Unit[] }
interface Plan { shards: Shard[] }
type Timings = Record<string, number[]>;
interface Shards {
  SHARDS: number;
  testsIn(report: object): Test[];
  isSerial(source: string): boolean;
  parseTimings(text: string): Timings;
  weigher(timings: Timings, seed?: object): (t: Test) => number;
  makePlan(tests: Test[], o: { weigh: (t: Test) => number; serialFiles?: Set<string>; count?: number }): Plan;
  listFile(s: Shard): string;
  problems(tests: Test[], lists: string[]): string[];
  missing(plan: Plan, results: Test[]): string[];
  actualTimes(plan: Plan, results: Test[]): (number | null)[];
  warnings(plan: Plan, actual: (number | null)[]): string[];
  record(timings: Timings, plan: Plan, results: Test[]): Timings;
}
const SCRIPT = '../scripts/ci-shards.mjs', FS = 'node:fs'; // not literals: the app's tsconfig has no Node types
const S = (await import(/* @vite-ignore */ SCRIPT)) as Shards;
const { readFileSync } = (await import(/* @vite-ignore */ FS)) as { readFileSync(f: URL, e: string): string };

const test = (engine: string, file: string, ...titles: string[]): Test => ({ key: [engine, file, ...titles].join(' › '), engine, file, titles, results: [] });
const ran = (t: Test, seconds: number, from = 0, status = 'passed'): Test => ({ ...t, results: [{ status, duration: seconds * 1000, startTime: new Date(from * 1000).toISOString() }] });
const shardOf = (plan: Plan, t: Test) => plan.shards.filter((s) => s.units.some((u) => u.tests.includes(t.key)));
const check = (tests: Test[], plan: Plan) => S.problems(tests, plan.shards.map(S.listFile));

/** 200 tests an engine in 20 files: Chromium's take 1 to 60 s, most of WebKit's are skipped. */
const many = ['chromium', 'webkit'].flatMap((e) => Array.from({ length: 200 }, (_, i) => test(e, `f${i % 20}.e2e.ts`, `case ${i}`)));
const seconds = (t: Test) => { const i = Number(t.titles[0].slice(5)); return t.engine === 'webkit' && i % 4 ? 0 : 1 + ((i * 37) % 60); };
const times: Timings = Object.fromEntries(many.map((t) => [t.key, [seconds(t)]]));

describe('packing', () => {
  it('has every test in exactly one shard, evenly by time, with more shards for the engine that takes longer', () => {
    const plan = S.makePlan(many, { weigh: S.weigher(times) });
    expect(plan.shards).toHaveLength(S.SHARDS);
    expect(check(many, plan)).toEqual([]);
    const s = plan.shards.map((x) => x.seconds);
    expect(Math.max(...s) / (s.reduce((a, b) => a + b) / s.length)).toBeLessThan(1.15);
    const n = (e: string) => plan.shards.filter((x) => x.engine === e).length;
    expect(n('chromium')).toBeGreaterThan(2 * n('webkit'));
    expect(plan.shards.filter((x) => x.engine === 'webkit').map((x) => [x.shard, x.of])).toEqual(Array.from({ length: n('webkit') }, (_, i) => [i + 1, n('webkit')]));
  });

  it('is the same for the same tests', () => {
    expect(S.makePlan([...many].reverse(), { weigh: S.weigher(times) }).shards.map((s) => s.seconds).sort()).toEqual(S.makePlan(many, { weigh: S.weigher(times) }).shards.map((s) => s.seconds).sort());
  });

  it('keeps a serial file whole, for each engine, and counts it as one worker’s work', () => {
    const plan = S.makePlan(many, { weigh: S.weigher(times), serialFiles: new Set(['f3.e2e.ts']) });
    expect(check(many, plan)).toEqual([]);
    for (const e of ['chromium', 'webkit']) {
      const own = many.filter((t) => t.engine === e && t.file === 'f3.e2e.ts');
      expect(new Set(own.map((t) => shardOf(plan, t)[0])).size).toBe(1);
      expect(shardOf(plan, own[0])[0].seconds).toBeGreaterThanOrEqual(own.reduce((a, t) => a + Math.max(seconds(t), 0.05), 0) - 1e-6);
    }
  });

  it('knows a serial spec by its source', () => {
    expect(S.isSerial("test.describe.configure({ mode: 'serial' });")).toBe(true);
    expect(S.isSerial("test.describe.serial('x', () => {});")).toBe(true);
    expect(S.isSerial("test.describe.configure({ mode: 'parallel' }); // a serial number")).toBe(false);
    const spec = (f: string) => readFileSync(new URL(`../e2e/${f}.e2e.ts`, import.meta.url), 'utf8');
    expect(S.isSerial(spec('editor'))).toBe(true);
    expect(S.isSerial(spec('planner')), 'planner.e2e.ts takes longer than a shard on one worker').toBe(false);
  });
});

describe('completeness', () => {
  const a = test('webkit', 'a.e2e.ts', 'group', 'one'), b = test('webkit', 'a.e2e.ts', 'group', 'two');
  it('finds a test in no shard, in two, and one taken along by a describe of its name', () => {
    expect(S.problems([a, b], ['[webkit] › a.e2e.ts › group › one\n'])).toEqual([expect.stringContaining('two" is in 0 shards')]);
    const both = '[webkit] › a.e2e.ts › group › one\n[webkit] › a.e2e.ts › group › two\n';
    expect(S.problems([a, b], [both, '[webkit] › a.e2e.ts › group › two\n'])).toEqual([expect.stringContaining('two" is in 2 shards')]);
    expect(S.problems([a, b], [both, '[webkit] › a.e2e.ts › group\n'])).toHaveLength(2);
    expect(S.problems([a, b], [both])).toEqual([]);
  });

  it('refuses a title that Playwright’s test lists cannot name, and two tests of one name', () => {
    for (const title of ['x › y', ' x', 'x\ny']) {
      const t = test('webkit', 'a.e2e.ts', title);
      expect(check([a, t], S.makePlan([a, t], { weigh: () => 1, count: 2 })), JSON.stringify(title)).toHaveLength(1);
    }
    expect(check([a, a], S.makePlan([a, a], { weigh: () => 1, count: 1 }))).toEqual([expect.stringContaining('name of another')]);
  });

  it('takes any other title: "#", ">", brackets, quotes', () => {
    const odd = ['# x', 'a > b', '[webkit] x', '"$(x)" `y`', 'a, b: 3:4'].map((x) => test('webkit', 'a.e2e.ts', x));
    expect(check(odd, S.makePlan(odd, { weigh: () => 1, count: 3 }))).toEqual([]);
  });

  it('misses a planned test that is not in the results, or has none; skipped is one', () => {
    const c = test('webkit', 'a.e2e.ts', 'three'), d = test('webkit', 'a.e2e.ts', 'four');
    const plan = S.makePlan([a, b, c, d], { weigh: () => 1, count: 2 });
    expect(S.missing(plan, [ran(a, 1), ran(b, 0, 0, 'skipped'), c]).sort()).toEqual([d.key, c.key].sort());
  });
});

describe('times', () => {
  const old = test('webkit', 'a.e2e.ts', 'old'), skipped = test('webkit', 'b.e2e.ts', 'skipped');
  const known: Timings = { [old.key]: [10, 90, 12], [skipped.key]: [0], 'chromium › a.e2e.ts › old': [500] };

  it('weighs a test by its median, a skipped one next to nothing, a new one like its file, or like the engine', () => {
    const w = S.weigher(known, { webkit: { 'c.e2e.ts': 33 } });
    expect(w(old)).toBe(12);
    expect(w(skipped)).toBe(0.05);
    expect(w(test('webkit', 'a.e2e.ts', 'new'))).toBe(12);
    expect(w(test('webkit', 'c.e2e.ts', 'new'))).toBe(33);
    expect(w(test('webkit', 'd.e2e.ts', 'new'))).toBe(12);
  });

  it('plans every test without times, with damaged ones, and without the seed', () => {
    const whole = JSON.stringify({ version: 2, tests: times });
    for (const text of ['', '{', 'null', '[]', '{"version":1}', '{"version":2,"tests":null}', '{"version":3,"tests":{}}', whole.slice(0, 500)]) {
      expect(S.parseTimings(text), text).toEqual({});
    }
    expect(S.parseTimings('{"version":2,"tests":{"a":[1],"b":[-1],"c":"x","d":[],"e":[null]}}')).toEqual({ a: [1] });
    expect(S.parseTimings(whole)).toEqual(times);
    for (const seed of [undefined, {}, { chromium: { 'f1.e2e.ts': 'x' } }, { chromium: null }]) {
      const plan = S.makePlan(many, { weigh: S.weigher({}, seed) });
      expect(plan.shards).toHaveLength(S.SHARDS);
      expect(check(many, plan)).toEqual([]);
    }
  });

  it('converts the times recorded before Chromium drew without antialiasing', () => {
    const tests = { 'chromium › planner.e2e.ts › a': [100, 0], 'webkit › planner.e2e.ts › a': [100], 'webkit › clock.e2e.ts › a': [100] };
    expect(Object.values(S.parseTimings(JSON.stringify({ version: 1, tests })))).toEqual([[65, 0], [150], [100]]);
  });

  it('counts the time a test ran alone as what it takes beside another, so that a lock does not hide work', () => {
    const [a, b, c] = ['a', 'b', 'c'].map((x) => test('webkit', 'p.e2e.ts', x));
    const plan = S.makePlan([a, b, c], { weigh: () => 100, count: 1 });
    // b is beside a all the time; a has 40 s alone, c all of its 100 s.
    const t = S.record({}, plan, [ran(a, 100), ran(b, 60), ran(c, 100, 100)]);
    expect([a, b, c].map((x) => t[x.key][0])).toEqual([134.8, 60, 187]);
  });

  it('records the last five runs, forgets tests that are gone, and starts over when a test is no longer skipped', () => {
    const fresh = test('webkit', 'a.e2e.ts', 'new'), broken = test('webkit', 'a.e2e.ts', 'broken');
    const plan = S.makePlan([old, skipped, fresh, broken], { weigh: () => 1, count: 1 });
    let t: Timings = { ...known, [broken.key]: [7] };
    for (const s of [11, 12, 13, 14]) t = S.record(t, plan, [ran(old, s), ran(skipped, 5), ran(fresh, 0, 0, 'skipped'), ran(broken, 180, 0, 'failed')]);
    expect(t).toEqual({ [old.key]: [12, 11, 12, 13, 14], [skipped.key]: [5, 5, 5, 5], [fresh.key]: [0, 0, 0, 0], [broken.key]: [7] });
  });
});

it('does not take the tests of a slow runner for long ones, nor lose a test that did become longer', () => {
  const plan = S.makePlan(many, { weigh: S.weigher(times) });
  const slow = new Set(plan.shards[2].units.flatMap((u) => u.tests)), longer = plan.shards[4].units[0].tests[0];
  // Each shard's tests on two workers. What ends after the other worker ran partly alone, which is a case of its own (above).
  const from = new Map<string, number>(), alone = new Set<string>(), took = (x: Test) => seconds(x) * (slow.has(x.key) ? 1.6 : 1) * (x.key === longer ? 2 : 1);
  for (const s of plan.shards) {
    const free = [0, 0];
    for (const x of many.filter((y) => shardOf(plan, y)[0] === s).sort((a, b) => took(b) - took(a))) {
      const w = free[0] <= free[1] ? 0 : 1;
      from.set(x.key, free[w]);
      free[w] += took(x);
    }
    for (const u of s.units.flatMap((x) => x.tests)) {
      const x = many.find((y) => y.key === u)!;
      if (from.get(u)! + took(x) > Math.min(...free)) alone.add(u);
    }
  }
  const t = S.record({}, plan, many.map((x) => (seconds(x) ? ran(x, took(x), from.get(x.key)) : ran(x, 0, 0, 'skipped'))));
  for (const x of many.filter((y) => slow.has(y.key) && !alone.has(y.key))) expect(Math.abs(t[x.key][0] - seconds(x))).toBeLessThanOrEqual(0.05 * seconds(x) + 0.1);
  expect(t[longer][0]).toBeGreaterThan(1.7 * times[longer][0]);
});

describe('the summary', () => {
  const [a, b, c] = ['a', 'b', 'c'].map((x) => test('webkit', `${x}.e2e.ts`, x));
  it('times a shard from its first test to its last, skipped ones apart', () => {
    const plan = S.makePlan([a, b, c], { weigh: () => 1, count: 1 });
    expect(S.actualTimes(plan, [ran(a, 10, 100), ran(b, 30, 105), ran(c, 0, 5, 'skipped')])).toEqual([35]);
    expect(S.actualTimes(plan, [])).toEqual([null]);
  });

  it('warns about a slow shard and a test too long for one, and not about an even run', () => {
    const even = S.makePlan([a, b, c], { weigh: () => 10, count: 3 });
    expect(S.warnings(even, [10, 11, 12]).filter((w) => /times the mean/.test(w))).toEqual([]);
    expect(S.warnings(even, [10, 10, 40])).toContainEqual(expect.stringContaining('took 2.00 times the mean'));
    const long = S.makePlan(many, { weigh: (t) => (t === many[0] ? 5000 : 5) });
    expect(S.warnings(long, []).join('\n')).toMatch(/planned at .* times the mean[\s\S]*case 0 takes 83m20s on one worker/);
    expect(S.warnings(S.makePlan(many, { weigh: S.weigher(times) }), [])).toEqual([]);
  });
});

it('reads tests out of a Playwright JSON report, without line numbers', () => {
  const spec = { title: 'one', file: 'a.e2e.ts', line: 7, tests: [{ projectName: 'chromium', results: [] }, { projectName: 'webkit' }] };
  const report = { suites: [{ title: 'a.e2e.ts', specs: [], suites: [{ title: 'group', specs: [spec] }] }] };
  expect(S.testsIn(report).map((t) => t.key)).toEqual(['chromium › a.e2e.ts › group › one', 'webkit › a.e2e.ts › group › one']);
});
