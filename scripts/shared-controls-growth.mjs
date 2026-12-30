#!/usr/bin/env node
/**
 * Do the exceptions to the shared controls (test/shared-controls.json) grow between two commits?
 *
 *   node scripts/shared-controls-growth.mjs [base] [head]
 *
 * base: by default where this branch left origin/main. head: by default the files as they are on the disk.
 * Exits 0 when nothing grew, 1 when something did (it says what), 2 when it cannot tell. CI (ci.yml, "Shared controls")
 * then lets a PR pass only with the owner's label "ui-exception". What the numbers mean: test/helpers/shared-controls.ts.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const RECORDS = 'test/shared-controls.json';
/** What decides what is found: a change here can hide a one-off as well as a number can. */
const RULE = ['test/helpers/shared-controls.ts', 'test/shared-controls.test.ts', 'scripts/shared-controls-growth.mjs', '.github/workflows/ci.yml'];

/** What `head` allows and `base` did not, a line each. `was`: the old path of a file that was renamed. */
export function growth(base, head, was = {}) {
  const out = [];
  for (const [list, what] of [['sharedModules', 'a module that may make controls'], ['chartModules', 'a module that may draw charts'], ['notOnPage', 'a shared control that need not be on /controls.html']]) {
    const old = base[list] ?? {};
    for (const key of Object.keys(head[list] ?? {})) if (!(key in old) && !(was[key] in old)) out.push(`"${list}": ${key} is new (${what})`);
  }
  const counts = (r, file) => {
    const c = r.chartModules?.[file] ?? {}, e = r.exceptions?.[file] ?? {}, sum = {};
    for (const k of ['drawing', 'wheel']) if (c[k]) sum[k] = c[k];
    for (const [k, v] of Object.entries(e)) sum[k] = (sum[k] ?? 0) + v.n;
    return sum;
  };
  for (const file of new Set([...Object.keys(head.chartModules ?? {}), ...Object.keys(head.exceptions ?? {})])) {
    const old = { ...(was[file] ? counts(base, was[file]) : {}), ...counts(base, file) };
    for (const [kind, n] of Object.entries(counts(head, file))) if (!(n <= (old[kind] ?? 0))) out.push(`${file}: ${n} of kind "${kind}", ${old[kind] ?? 0} before`);
  }
  return out;
}

function main([baseArg, headArg]) {
  const git = (...a) => execFileSync('git', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 26 });
  const base = git('rev-parse', '--verify', `${baseArg ?? git('merge-base', 'origin/main', 'HEAD').trim()}^{commit}`).trim();
  const to = headArg ? [git('rev-parse', '--verify', `${headArg}^{commit}`).trim()] : [];
  const has = (c) => git('ls-tree', '--name-only', c, '--', RECORDS).trim() !== '';
  if (!has(base)) {
    console.log(`${RECORDS} is not in ${base.slice(0, 7)}: nothing to compare with.`);
    return 0;
  }
  const head = JSON.parse(to.length ? git('show', `${to[0]}:${RECORDS}`) : readFileSync(RECORDS, 'utf8'));
  const was = Object.fromEntries(git('diff', '-M', '--diff-filter=R', '--name-status', '-z', base, ...to, '--').split('\0').reduce((rows, x, i) => (i % 3 ? rows[rows.length - 1].push(x) : rows.push([x]), rows), []).filter((r) => r.length === 3).map(([, from, now]) => [now, from]));
  const changed = git('diff', '--name-only', base, ...to, '--', ...RULE).trim();
  if (changed) console.log(`::notice::This changes how the shared-controls rule itself works (${changed.split('\n').join(', ')}): no number shows what that lets through, so look at it.`);
  const grown = growth(JSON.parse(git('show', `${base}:${RECORDS}`)), head, was);
  if (!grown.length) {
    console.log('The exceptions to the shared controls did not grow.');
    return 0;
  }
  console.log(`The exceptions to the shared controls grew (${RECORDS}):\n${grown.map((g) => `  ${g}`).join('\n')}

Use the shared control instead: /controls.html (pnpm dev) shows them all, and "pnpm vitest run test/shared-controls.test.ts" says
which one takes the place of what. If none fits, extend the shared one and show that in src/controls/page.ts.
If that cannot work either, tell the owner why. Only the owner allows an exception, with the label "ui-exception" on the PR.
Agents: never add that label yourself.`);
  return 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (e) {
    console.error(`shared-controls-growth: ${e.stderr || e.message}`);
    process.exitCode = 2;
  }
}
