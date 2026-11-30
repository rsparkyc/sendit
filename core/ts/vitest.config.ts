// The core's end-to-end checks against the frozen TypeScript results (core/ts/*.vec.ts), not part of
// `pnpm test`; core/scripts/test.sh runs them with CORE_WASM / LAMBDA_BIN.
import { defineConfig } from 'vitest/config';

export default defineConfig({
  root: new URL('../..', import.meta.url).pathname,
  test: { include: ['core/ts/**/*.vec.ts'], testTimeout: 1_200_000, hookTimeout: 1_200_000, fileParallelism: false },
});
