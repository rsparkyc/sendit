/// <reference lib="webworker" />
/** The canonical determinism scenario (src/fixtures/determinism.ts), flown in the Rust core. */
import { onCore } from './load-core';

export interface CheckResult {
  y: Float64Array;
  ms: number;
}

onCore((engine): CheckResult => {
  const start = performance.now();
  const y = engine.determinism();
  return { y, ms: performance.now() - start };
});
