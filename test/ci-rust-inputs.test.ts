/** Which changes let a pull request skip the Rust jobs (scripts/ci-rust-inputs.mjs; README, "Skipping the Rust jobs"). */
import { describe, expect, it } from 'vitest';

interface Trace { reached: Map<string, string | null>; folders: Map<string, string>; wanted: Map<string, string>; gone: Map<string, string> }
interface Inputs {
  trace(files: string[], read: (f: string) => string): Trace;
  traceCheckout(): Trace;
  rustReason(changed: string[], t: Trace): string | null;
}
const SCRIPT = '../scripts/ci-rust-inputs.mjs', FS = 'node:fs'; // not literals: the app's tsconfig has no Node types
const I = (await import(/* @vite-ignore */ SCRIPT)) as Inputs;
const { readFileSync } = (await import(/* @vite-ignore */ FS)) as { readFileSync(f: URL, e: string): string };
const text = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

describe('the trace', () => {
  const world: Record<string, string> = {
    'core/scripts/test.sh': 'cp ../test/fixtures/a.txt . # vitest run core/ts/x.vec.ts src/app/fly.test.ts',
    'core/ts/x.vec.ts': "// it doesn't\nimport { a } from '../../src/a';\nconst d = new URL('../../src/data/big.bin', import.meta.url), e = `../../test/kept/${n}.json`;",
    'core/src/lib.rs': 'include_str!("../../test/fixtures/golden.json"); concat!(env!("CARGO_MANIFEST_DIR"), "/../src/data/asset.bin")',
    'core/README.md': 'src/app/ui.ts',
    'src/a.ts': "import type { B } from './b';\nexport * from './lib';\nconst w = new Worker(new URL('./w.ts', import.meta.url)); import('./gone');",
    'src/b.ts': '', 'src/lib/index.ts': "import '../deep.json'", 'src/deep.json': "'./no'", 'src/w.ts': '', 'src/no.ts': '',
    'src/app/fly.test.ts': '', 'src/app/ui.ts': "import '../a';", 'src/data/big.bin': '', 'src/data/asset.bin': '', 'src/data/other.bin': '',
    'test/fixtures/a.txt': '', 'test/fixtures/golden.json': '', 'test/fixtures/other.json': '', 'test/kept/one.json': '',
    'e2e/x.e2e.ts': '', 'package.json': '', 'index.html': '',
  };
  const t = I.trace(Object.keys(world), (f) => world[f]);
  const reason = (...f: string[]) => I.rustReason(f, t);

  it('follows what is imported, opened, embedded or run, from core/ on', () => {
    for (const f of ['src/a.ts', 'src/b.ts', 'src/lib/index.ts', 'src/deep.json', 'src/w.ts', 'src/data/big.bin', 'src/data/asset.bin', 'src/app/fly.test.ts', 'test/fixtures/a.txt', 'test/fixtures/golden.json', 'test/kept/one.json', 'core/new.rs']) expect(reason(f), f).toBeTruthy();
    for (const f of ['src/app/ui.ts', 'src/no.ts', 'src/data/other.bin', 'test/fixtures/other.json', 'e2e/x.e2e.ts', 'index.html', 'README.md', 'core/README.md', 'docs/a.png', 'public/x.png']) expect(reason(f), f).toBeNull();
    expect(reason('src/app/ui.ts', 'README.md')).toBeNull();
    expect(reason('src/app/ui.ts', 'src/b.ts')).toBe('they read src/b.ts');
  });

  it('counts a file that is gone, one that would now be found, and all of a folder that is picked from', () => {
    expect(reason('src/gone.ts')).toBe('src/a.ts names src/gone.ts');
    expect(reason('src/lib.ts')).toBeTruthy();
    expect(reason('src/a/index.ts')).toBeTruthy();
    expect(reason('test/kept/two.json')).toBe('they read test/kept/');
  });

  it('counts what was in a folder that is gone', () => {
    const left = Object.keys(world).filter((f) => !f.startsWith('test/kept/') && !f.startsWith('src/lib/'));
    const after = I.trace(left, (f) => world[f]);
    expect(I.rustReason(['test/kept/one.json'], after)).toBe('core/ts/x.vec.ts names test/kept/');
    expect(I.rustReason(['src/lib/index.ts'], after)).toBeTruthy();
    expect(I.rustReason(['src/lib/more.txt'], after)).toBe('src/a.ts names src/lib/');
    expect(I.rustReason(['src/keptother/x.ts'], after)).toBeNull();
  });

  /** What lets one commit stand in for another, however far apart: a change that matters in one direction does in the other. */
  it('sees from either commit that something it reads differs', () => {
    const files = Object.keys(world), count = (from: Record<string, string>, changed: string[]) => I.rustReason(changed, I.trace(Object.keys(from), (f) => from[f])) !== null;
    for (const f of files) {
      const less = Object.fromEntries(Object.entries(world).filter(([x]) => x !== f));
      if (f === 'core/scripts/test.sh') continue; // (traceCheckout refuses without it)
      expect(count(less, [f]), `${f} deleted`).toBe(count(world, [f]));
    }
  });

  it('counts whatever it does not know', () => {
    for (const f of ['package.json', 'pnpm-lock.yaml', 'tsconfig.json', 'vite.config.ts', '.npmrc', 'new/x.ts', 'new.html', 'src/tsconfig.json', 'src/app/package.json', 'src/.env', 'test/.gitattributes', 'src/app/__mocks__/a.ts', '.github/workflows/ci.yml', '.github/actions/x/action.yml', 'scripts/ci-changes.mjs', 'scripts/ci-rust-inputs.mjs', 'e2e/src/app/fly.test.ts']) expect(reason(f), f).toBeTruthy();
  });
});

describe('this repository', () => {
  const t = I.traceCheckout();
  const reason = (f: string) => I.rustReason([f], t);

  it('runs the Rust jobs for every file that core/ says it uses', () => {
    const run = text('core/scripts/test.sh').match(/[\w./-]+\.(?:test|vec)\.ts/g)!.filter((f) => f.includes('/'));
    expect(run.length).toBeGreaterThan(25);
    for (const f of run) expect(t.reached.has(f), f).toBe(true);
    const embedded = [...t.reached.keys()].filter((f) => f.endsWith('.rs')).flatMap((f) => [...text(f).matchAll(/(?:include_str!|include_bytes!|include!)\s*\(\s*"([^"]+)"|"\/\.\.\/(src\/[^"]+)"|"\.\.\/(src\/[^"]+)"/g)].map((m) => m[2] ?? m[3] ?? new URL(m[1], `file:///${f}`).pathname.slice(1)));
    expect(new Set(embedded).size).toBeGreaterThan(8);
    for (const f of embedded) expect(t.reached.has(f), f).toBe(true);
    for (const f of ['core/src/lib.rs', 'test/fixtures/golden.json', 'src/data/checkpoints-1950-2100.bin', 'src/mission/data/missions/lunar-flyby.json', 'src/mission/world.ts', 'src/physics/dmath.ts', 'server/leaderboard/service.ts',
      'test/helpers/campaign-solutions.ts', 'package.json', 'pnpm-lock.yaml', 'vite.config.ts', 'tsconfig.json', '.github/workflows/ci.yml', 'core/rust-toolchain.toml']) expect(reason(f), f).toBeTruthy();
  });

  it('skips them for the interface, the browser tests and the hosting', () => {
    // If one of these fails: a file that the Rust jobs run now imports the interface. That is safe, but the skip is worth less.
    for (const f of ['src/app/main.ts', 'src/app/window.css', 'src/app/layout.ts', 'src/app/scene.ts', 'src/assets/sky/stars.bin', 'src/controls/main.ts', 'e2e/smoke.e2e.ts', 'index.html', 'public/manifest.webmanifest', 'infra/site.yaml', 'scripts/deploy.sh', 'test/ci-changes.test.ts']) expect(reason(f), f).toBeNull();
  });

  /**
   * The trace sees a path that is written out, not one put together from pieces (`join(dir, name)`, an environment variable).
   * So these are the reached files that open files or start programs, each looked at: everything they open is in core/, is
   * written out, or is handed to them by one of the others. For a new one: check that
   * `node scripts/ci-rust-inputs.mjs <path>` says the Rust jobs run for what it opens, then add it.
   */
  it('has no new file that opens files unseen', () => {
    const opens = /node:fs|node:child_process|createRequire|import\.meta\.glob|\bfs::|File::open|\breadFile|\breaddir|process\.cwd/;
    expect([...t.reached.keys()].filter((f) => /\.(ts|mjs|js|rs)$/.test(f) && opens.test(text(f))).sort()).toEqual([
      'core/scripts/run-wasm.mjs',
      ...['bin/bench.rs', 'bin/fixture_chunks.rs', 'bin/gen_checkpoints.rs', 'bin/lambda.rs', 'bin/verify.rs', 'galilean.rs', 'spacecraft.rs'].map((f) => `core/src/${f}`),
      ...['later.rs', 'near_small_moons.rs', 'parity.rs', 'planet_gravity.rs', 'resume.rs', 'sampling.rs', 'seeds.rs', 'small_moons.rs', 'stall.rs'].map((f) => `core/tests/${f}`),
      ...['add-core-check.vec.ts', 'conformance-parity.vec.ts', 'engine-full.vec.ts', 'frozen.ts', 'gen-check-plans.vec.ts', 'gen-data.vec.ts', 'model3-entries.vec.ts', 'native-lambda.ts', 'plan-validation.vec.ts', 'planner.vec.ts', 'stand-in-verifier.vec.ts', 'wasm-verifier.ts'].map((f) => `core/ts/${f}`),
      ...['client.test.ts', 'node-io.ts'].map((f) => `server/leaderboard/${f}`),
      ...['core-test-module.ts', 'core-trap.test.ts'].map((f) => `src/app/${f}`),
    ].sort());
  });
});
