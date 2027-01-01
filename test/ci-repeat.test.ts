/** Repeating chosen browser tests in CI (scripts/ci-repeat.mjs, .github/workflows/repeat.yml; README, "Repeating a browser test"). */
import { describe, expect, it } from 'vitest';

interface Test { key: string; engine: string; file: string; titles: string[]; results: object[] }
interface Input { files: string[]; grep: RegExp | null; engines: string[]; repeats: number; runners: number }
interface Engine { engine: string; tests: string[]; neighbors: string[]; repeats: number[]; minutes: number }
interface Plan { engines: Engine[] }
interface Row { name: string; runs: number; planned: number; skipped: number; failures: number; runners: number[]; median: number | null; slowest: number | null }
interface Repeat {
  LIMIT_MIN: number;
  readInputs(env: Record<string, string>): Input;
  split(repeats: number, runners: number): number[];
  makePlan(tests: Test[], input: Input, o: { weigh: (t: Test) => number; source: (file: string) => string }): Plan;
  matrixOf(plan: Plan): { engine: string; runner: number; of: number; repeats: number }[];
  summarize(plan: Plan, reports: Record<string, object>): { rows: Row[]; wrong: string[] };
  markdown(s: { rows: Row[]; wrong: string[] }): string;
}
const SCRIPT = '../scripts/ci-repeat.mjs', FS = 'node:fs'; // not literals: the app's tsconfig has no Node types
const { readFileSync } = (await import(/* @vite-ignore */ FS)) as { readFileSync(f: URL, e: string): string };
const { LIMIT_MIN, readInputs, split, makePlan, matrixOf, summarize, markdown } = (await import(/* @vite-ignore */ SCRIPT)) as Repeat;

const env = (over: Record<string, string> = {}) => ({ FILES: 'a.e2e.ts', GREP: '', ENGINE: 'chromium', REPEATS: '50', RUNNERS: '4', ...over });
const entry = (file: string, title: string, engine = 'chromium'): Test => ({ key: `${engine} › ${file} › ${title}`, engine, file, titles: [title], results: [] });

describe('the inputs of a repeat run', () => {
  it('takes files with or without the folder, a filter and both engines', () => {
    expect(readInputs(env({ FILES: ' e2e/a.e2e.ts, b.e2e.ts a.e2e.ts', GREP: 'zoom|drag', ENGINE: 'both' }))).toEqual({ files: ['a.e2e.ts', 'b.e2e.ts'], grep: /zoom|drag/i, engines: ['chromium', 'webkit'], repeats: 50, runners: 4 });
  });
  it.each([['FILES', ' '], ['GREP', '('], ['ENGINE', 'firefox'], ['REPEATS', '201'], ['REPEATS', '0'], ['REPEATS', '1e2'], ['REPEATS', '5; ls'], ['RUNNERS', '6']])('refuses %s = %j', (k, v) => {
    expect(() => readInputs(env({ [k]: v }))).toThrow();
  });
  it('splits the repeats evenly, with two or more on each runner', () => {
    expect(split(50, 4)).toEqual([13, 13, 12, 12]);
    expect(split(5, 4)).toEqual([3, 2]);
    expect(split(1, 4)).toEqual([1]);
  });
});

describe('the plan of a repeat run', () => {
  const tests = [entry('a.e2e.ts', 'one'), entry('a.e2e.ts', 'two'), entry('b.e2e.ts', 'b1'), entry('b.e2e.ts', 'b2'), entry('c.e2e.ts', 'c1'), entry('serial.e2e.ts', 's'), entry('short.e2e.ts', 'x'), entry('a.e2e.ts', 'one', 'webkit')];
  const plan = (over: Record<string, string>, lock: string) => makePlan(tests, readInputs(env(over)), {
    weigh: (t) => (t.file === 'short.e2e.ts' ? 1 : 30),
    source: (f) => (f === lock ? "test.describe.configure({ lock: 'planner' });" : f === 'serial.e2e.ts' ? "test.describe.configure({ mode: 'serial' });" : "const block: string = 'x';"),
  });
  it('takes the tests of the files that match the filter', () => {
    expect(plan({ GREP: 'TWO' }, '').engines).toEqual([{ engine: 'chromium', tests: ['chromium › a.e2e.ts › two'], neighbors: [], repeats: [13, 13, 12, 12], minutes: 3.25 }]);
    expect(matrixOf(plan({ GREP: 'one', ENGINE: 'both', REPEATS: '5' }, ''))).toEqual(['chromium', 'webkit'].flatMap((engine) => [{ engine, runner: 1, of: 2, repeats: 3 }, { engine, runner: 2, of: 2, repeats: 2 }]));
  });
  it('gives tests with a lock neighbors from other specs, for as long as they take', () => {
    expect(plan({}, 'a.e2e.ts').engines[0].neighbors).toEqual(['chromium › b.e2e.ts › b1', 'chromium › c.e2e.ts › c1']);
  });
  it('refuses a file or a filter that matches nothing', () => {
    expect(() => plan({ FILES: 'nope.e2e.ts' }, '')).toThrow('no such spec');
    expect(() => plan({ GREP: 'nope' }, '')).toThrow('matches the title filter');
  });
});

describe('the summary of a repeat run', () => {
  const plan: Plan = { engines: [{ engine: 'chromium', tests: ['chromium › a.e2e.ts › o|ne'], neighbors: [], repeats: [2, 2], minutes: 1 }] };
  const report = (...results: [string, number][]) => ({ suites: [{ title: 'a.e2e.ts', file: 'a.e2e.ts', specs: results.map(([status, duration]) => ({ title: 'o|ne', file: 'a.e2e.ts', tests: [{ projectName: 'chromium', results: [{ status, duration }] }] })) }] });
  it('counts runs and failures over the runners', () => {
    const s = summarize(plan, { 'chromium-1': report(['passed', 1000], ['passed', 2000]), 'chromium-2': report(['timedOut', 9000], ['passed', 4000]) });
    expect(s.rows).toMatchObject([{ runs: 4, planned: 4, failures: 1, runners: [2], median: 3000, slowest: 9000 }]);
    expect(s.wrong).toEqual(['1 failed run']);
    expect(markdown(s)).toContain('| chromium | a.e2e.ts › o\\|ne | 4 | **1** (runner 2) | 3.0 s | 9.0 s |');
  });
  it('is green only when everything planned ran', () => {
    const good = report(['passed', 1000], ['passed', 1000]);
    expect(summarize(plan, { 'chromium-1': good, 'chromium-2': good }).wrong).toEqual([]);
    expect(summarize(plan, { 'chromium-1': good }).wrong).toHaveLength(2);
    expect(summarize(plan, { 'chromium-1': good, 'chromium-2': report(['passed', 1000]) }).wrong).toHaveLength(1);
    const skipped = report(['skipped', 0], ['skipped', 0]);
    expect(summarize(plan, { 'chromium-1': skipped, 'chromium-2': skipped }).wrong).toEqual(['chromium: none of the chosen tests ran']);
  });
});

describe('repeat.yml', () => {
  const read = (name: string) => readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), 'utf8');
  const text = read('repeat.yml'), ci = read('ci.yml');
  const uses = (t: string) => [...t.matchAll(/uses: (.*)/g)].map((m) => m[1]);
  it('uses the actions and versions of ci.yml', () => {
    expect(uses(text).filter((u) => !uses(ci).includes(u))).toEqual([]);
    for (const v of ['PNPM_VERSION', 'NODE_VERSION']) expect(text.match(new RegExp(`${v}: .*`))![0]).toBe(ci.match(new RegExp(`${v}: .*`))![0]);
  });
  it('starts by hand only, reads only, and expands nothing in a shell', () => {
    expect(text.match(/\non:\n {2}(.*)\n {4}/)![1]).toBe('workflow_dispatch:');
    expect(text.match(/\non:\n([\s\S]*?)\n\w/)![1].match(/^ {2}\S.*/gm)).toEqual(['  workflow_dispatch:']);
    expect(text.match(/permissions:[\s\S]*?\n\n/g)).toEqual(['permissions:\n  contents: read\n\n']);
    const runs = [...text.matchAll(/^( *)(?:- )?run: (?:[|>]-?\n((?:\1 {2,}.*\n)+)|(.*))/gm)].map((m) => m[2] ?? m[3]);
    expect(runs.length).toBe(text.match(/\brun: /g)!.length);
    expect(runs.filter((r) => r.includes('${{'))).toEqual([]);
  });
  it('stops the tests at the limit the plan reckons with, and records no times', () => {
    expect(text).toContain(`--global-timeout=${LIMIT_MIN * 60_000}`);
    expect(text).not.toMatch(/cache\/save|ci-shards\.mjs record/);
  });
});
