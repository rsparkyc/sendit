import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Plugin } from 'vite';
import { configDefaults, defineConfig } from 'vitest/config';

/**
 * virtual:core-wasm: the URL of the Rust core's module (public/core/sendit_core.wasm, built by
 * core/scripts/build-web.sh, not checked in). In a build it is emitted content-hashed into assets/ (so
 * it can be cached immutably); in dev, or when the file is absent, the unhashed public path (a missing
 * module is a 404, and the game falls back to the TypeScript).
 */
function coreWasm(): Plugin {
  const id = '\0virtual:core-wasm';
  const file = resolve(import.meta.dirname, 'public/core/sendit_core.wasm');
  let build = false;
  return {
    name: 'sendit-core-wasm',
    configResolved(c) { build = c.command === 'build'; },
    resolveId(s) { return s === 'virtual:core-wasm' ? id : null; },
    load(s) {
      if (s !== id) return null;
      if (!build || !existsSync(file)) return "export default `${import.meta.env.BASE_URL}core/sendit_core.wasm`;";
      const ref = this.emitFile({ type: 'asset', name: 'sendit_core.wasm', source: readFileSync(file) });
      return `export default import.meta.ROLLUP_FILE_URL_${ref};`;
    },
  };
}

export default defineConfig({
  plugins: [coreWasm()],
  build: {
    outDir: 'dist',
    target: 'es2022',
    // three.js alone is ~500 kB minified.
    chunkSizeWarningLimit: 800,
    rollupOptions: {
      input: {
        main: resolve(import.meta.dirname, 'index.html'),
        check: resolve(import.meta.dirname, 'check.html'),
      },
    },
  },
  worker: { format: 'es' },
  // Several tests build real ephemeris chunks; the 5 s default is too tight on a loaded CI runner.
  // Other agents' git worktrees under .claude/ are not this checkout's tests.
  test: { testTimeout: 30_000, exclude: [...configDefaults.exclude, '**/.claude/**'] },
});
