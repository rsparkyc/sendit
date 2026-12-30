import { execSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Plugin } from 'vite';
import { configDefaults, defineConfig } from 'vitest/config';

/**
 * virtual:core-wasm: the URLs of the Rust core's module, `scalar` and `simd` (public/core/sendit_core.wasm and
 * sendit_core_simd.wasm, built by core/scripts/build-web.sh, not checked in; `simd` is null when absent). In a build each is emitted content-hashed into assets/ (so
 * it can be cached immutably); in dev, or when the file is absent, the unhashed public path (a missing
 * module is a 404, and the game falls back to the TypeScript).
 */
function coreWasm(): Plugin {
  const id = '\0virtual:core-wasm';
  const files = { scalar: 'sendit_core.wasm', simd: 'sendit_core_simd.wasm' };
  let build = false;
  return {
    name: 'sendit-core-wasm',
    configResolved(c) { build = c.command === 'build'; },
    resolveId(s) { return s === 'virtual:core-wasm' ? id : null; },
    load(s) {
      if (s !== id) return null;
      return Object.entries(files).map(([name, file]) => {
        const path = resolve(import.meta.dirname, 'public/core', file);
        const built = existsSync(path);
        if (!built && name === 'simd') return `export const ${name} = null;`;
        if (!build || !built) return `export const ${name} = \`\${import.meta.env.BASE_URL}core/${file}\`;`;
        return `export const ${name} = import.meta.ROLLUP_FILE_URL_${this.emitFile({ type: 'asset', name: file, source: readFileSync(path) })};`;
      }).join('\n');
    },
  };
}

/** Build stamp shown in the "?" dialog (src/app/build-info.ts): UI only, never physics or replays. */
function buildSha(): string {
  const env = process.env.GITHUB_SHA;
  if (env) return env.slice(0, 7);
  try { return execSync('git rev-parse --short=7 HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() || 'dev'; }
  catch { return 'dev'; }
}

export default defineConfig({
  plugins: [coreWasm()],
  define: {
    __BUILD_SHA__: JSON.stringify(buildSha()),
    __BUILD_TIME__: JSON.stringify(new Date().toISOString()),
    __BUILD_RUN__: JSON.stringify(process.env.GITHUB_RUN_NUMBER ?? ''),
  },
  build: {
    outDir: 'dist',
    target: 'es2022',
    // three.js alone is ~500 kB minified.
    chunkSizeWarningLimit: 800,
    rollupOptions: {
      input: {
        main: resolve(import.meta.dirname, 'index.html'),
        check: resolve(import.meta.dirname, 'check.html'),
        controls: resolve(import.meta.dirname, 'controls.html'),
      },
    },
  },
  worker: { format: 'es' },
  // Several tests build real ephemeris chunks; the 5 s default is too tight on a loaded CI runner.
  // Other agents' git worktrees under .claude/ are not this checkout's tests.
  // Inside a lease (scripts/lease.sh) vitest uses at most the lease's workers.
  test: { testTimeout: 30_000, ...(Number(process.env.VITEST_MAX_WORKERS) > 0 ? { maxWorkers: Number(process.env.VITEST_MAX_WORKERS) } : {}), exclude: [...configDefaults.exclude, '**/.claude/**'] },
});
