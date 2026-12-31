#!/usr/bin/env node
/**
 * Which files the Rust jobs of CI (core/scripts/test.sh and the steps around it in .github/workflows/ci.yml) read, so that a
 * pull request that changes none of them can skip those jobs (scripts/ci-changes.mjs; README, "Skipping the Rust jobs").
 *
 *   node scripts/ci-rust-inputs.mjs            lists the files traced outside core/, each with the file that names it
 *   node scripts/ci-rust-inputs.mjs <path>...  says for each path whether a change to it runs the Rust jobs
 *
 * Every file counts unless it is known not to matter. Only documentation and the folders of AREAS are ever left out, and of
 * those only what the trace does not reach: from every file in core/, follow each quoted path (imports, `new URL`,
 * include_str!, a path given to fs) and, in scripts and Rust, each path in the text. A path to a folder, or one that is put
 * together in a template, counts for the whole folder. Nothing is kept by hand, so there is no list to go stale.
 *
 * Why the checked-out commit is enough, however far back the other commit is: only what differs between the two trees
 * matters, not what happened between them. What a file names can only change with that file, and a file that is reached
 * counts. So does each name where a file could turn up or go missing (`wanted`), also in a folder that is gone (`gone`).
 * When none of these differ, a trace of the other commit takes the same steps and ends at the same files.
 * What it cannot see is a path put together from pieces; test/ci-rust-inputs.test.ts keeps an eye on the files that could.
 */
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** The folders and pages where a file that the trace does not reach has no effect on the Rust jobs. */
const AREAS = /^(src|test|server|e2e|scripts|infra|public|docs)\/|^(index|check|controls)\.html$/;
/** These decide what runs, whatever the trace says. */
const OWN = ['scripts/ci-changes.mjs', 'scripts/ci-rust-inputs.mjs'];
/** Tools look for these by name, in any folder: dotfiles, and the settings of node, TypeScript, Vite and Vitest. */
const SETTINGS = /(^|\/)(\.[^/]*|package\.json|tsconfig[^/]*\.json|(vite|vitest)\.[^/]*|__mocks__\/.*)$/;
const CODE = /\.(ts|tsx|mts|cts|js|mjs|cjs|jsx|css|html|sh|rs|py)$/;
const ENDINGS = ['', '.ts', '.tsx', '.mts', '.cts', '.js', '.mjs', '.cjs', '.jsx', '.json'];
export const isDoc = (f) => /\.md$|^docs\//.test(f);

/** The paths a file names, as written. More than it reads (a path in a string counts), never fewer. */
export function named(file, text) {
  // Between any two quotes, paired or not: an apostrophe in a comment must not hide an import.
  const found = [...text.matchAll(/(?<=['"`])[^'"`\s]+(?=['"`])/g)].map((m) => m[0]);
  if (/\.(sh|rs|py)$/.test(file)) found.push(...(text.match(/[\w@.+-]*(?:\/[\w@.+-]+)+\/?/g) ?? []));
  return found.map((x) => x.replace(/[?#].*$/, '')).filter((x) => /[/.]/.test(x) && !/^[a-z]+:|^[./]+$/.test(x));
}

/**
 * What the files in core/ reach. `files`: every file of the commit; `read(file)`: its text.
 * reached: file -> the file that names it (null in core/); folders: that count whole; wanted: names without a file;
 * gone: names without a folder, each with the file that names it.
 */
export function trace(files, read) {
  const all = new Set(files), reached = new Map(), folders = new Map(), wanted = new Map(), gone = new Map();
  const isFolder = new Set(files.flatMap((f) => f.split('/').slice(0, -1).map((_, i, a) => a.slice(0, i + 1).join('/'))));
  const queue = files.filter((f) => f.startsWith('core/') && !isDoc(f)).map((f) => [f, null]);
  const reach = (f, by) => { if (!reached.has(f) && !isDoc(f)) queue.push([f, by]); };
  while (queue.length) {
    const [file, by] = queue.pop();
    if (reached.has(file)) continue;
    reached.set(file, by);
    if (!CODE.test(file)) continue;
    for (const name of named(file, read(file))) {
      const fixed = name.replace(/(\$\{|\$|\*|\{).*$/, ''); // up to where it is put together
      const open = fixed !== name;
      if (open && !fixed.includes('/')) continue; // no folder is named: text, or one of the paths the test looks after
      // Relative to the file, to the repository, and (cargo's own folder, and where its scripts work) to core/.
      const places = [posix.join(posix.dirname(file), fixed)];
      if (!/^\.{1,2}(\/|$)/.test(fixed)) places.push(posix.normalize(fixed));
      if (file.startsWith('core/')) places.push(posix.join('core', fixed));
      for (const raw of new Set(places)) {
        const place = raw.replace(/\/$/, '');
        if (!place || place.startsWith('.') || place.startsWith('/')) continue; // not in the repository
        if (open || isFolder.has(place)) {
          const folder = open && !raw.endsWith('/') ? posix.dirname(place) : place;
          // A top folder only when something in it is picked (`src/${f}`, '../**'): "src" alone is a word.
          if ((open || folder.includes('/')) && isFolder.has(folder) && !folders.has(folder)) {
            folders.set(folder, file);
            for (const f of files) if (f.startsWith(`${folder}/`)) reach(f, file);
          }
          if (open) {
            if (!isFolder.has(folder) && !gone.has(folder)) gone.set(folder, file);
            continue;
          }
        } else if (!all.has(place) && !gone.has(place)) gone.set(place, file);
        const stem = place.replace(/\.[cm]?jsx?$/, '');
        for (const c of new Set([place, stem].flatMap((p) => [...ENDINGS.map((e) => p + e), ...ENDINGS.slice(1).map((e) => `${p}/index${e}`)]))) {
          if (all.has(c)) reach(c, file);
          else if (!wanted.has(c)) wanted.set(c, file);
        }
      }
    }
  }
  return { reached, folders, wanted, gone };
}

/** Why a change to these files runs the Rust jobs, or null when none of them can matter. */
export function rustReason(changed, { reached, folders, wanted, gone }) {
  const suites = [...reached.keys()].filter((f) => /\.(test|vec)\.ts$/.test(f));
  for (const f of changed) {
    if (reached.has(f)) return `they read ${f}`;
    if (wanted.has(f)) return `${wanted.get(f)} names ${f}`;
    const folder = [...folders.keys()].find((d) => f.startsWith(`${d}/`));
    if (isDoc(f)) continue;
    if (folder) return `they read ${folder}/`;
    const lost = [...gone.keys()].find((d) => f.startsWith(`${d}/`));
    if (lost) return `${gone.get(lost)} names ${lost}/`;
    if (OWN.includes(f) || SETTINGS.test(f) || !AREAS.test(f)) return `${f} is not known to leave them alone`;
    // Vitest takes the files it is told to run as part of a path.
    if (suites.some((s) => f.includes(s))) return `they would run ${f}`;
  }
  return null;
}

/** The trace of the commit that is checked out at `root`. Throws when a file is not a plain one. */
export function traceCheckout(root = fileURLToPath(new URL('..', import.meta.url))) {
  const files = execFileSync('git', ['-C', root, 'ls-files', '-z'], { encoding: 'utf8', maxBuffer: 1 << 26 }).split('\0').filter(Boolean);
  if (!files.includes('core/scripts/test.sh')) throw new Error('core/scripts/test.sh is not there');
  return trace(files, (f) => {
    if (!lstatSync(posix.join(root, f)).isFile()) throw new Error(`${f} is not a plain file`);
    return readFileSync(posix.join(root, f), 'utf8');
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const t = traceCheckout(), paths = process.argv.slice(2);
  if (paths.length) for (const p of paths) console.log(`${p}: ${rustReason([p], t) ?? 'no'}`);
  else {
    for (const [d, by] of t.folders) console.log(`${d}/  (all of it: ${by})`);
    for (const [f, by] of [...t.reached].sort()) if (!f.startsWith('core/')) console.log(`${f}  (${by})`);
  }
}
