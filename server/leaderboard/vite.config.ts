/**
 * Bundle the leaderboard Lambda (and the admin script) into self-contained ES
 * modules for Node 22. No physics: the verdict comes from the Rust verifier
 * function (core/scripts/package-lambda.sh builds that one).
 *
 *   pnpm build:leaderboard  ->  dist-server/leaderboard/{handler,admin}.mjs
 */
import { resolve } from 'node:path';
import { defineConfig } from 'vite';

const root = resolve(import.meta.dirname, '../..');

export default defineConfig({
  root,
  publicDir: false,
  logLevel: 'warn',
  build: {
    ssr: true,
    target: 'node22',
    outDir: resolve(root, 'dist-server/leaderboard'),
    emptyOutDir: true,
    minify: false,
    sourcemap: true,
    assetsInlineLimit: 0,
    rollupOptions: {
      input: {
        handler: resolve(root, 'server/leaderboard/lambda.ts'),
        admin: resolve(root, 'server/leaderboard/admin.ts'),
      },
      output: { format: 'es', entryFileNames: '[name].mjs', chunkFileNames: '[name]-[hash].mjs' },
    },
  },
  ssr: { noExternal: true, target: 'node' },
});
