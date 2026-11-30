import { describe, expect, it } from 'vitest';
import { loadTestCore } from '../src/app/core-test-module';
import { EXPECTED_HEX, toHex } from '../src/fixtures/determinism';

// The Rust core (Node, wasm); skipped without a module (src/app/core-test-module.ts).
const engine = await loadTestCore();

describe.skipIf(!engine)('the canonical determinism scenario', () => {
  it('reproduces the stored final state bit for bit in the core', () => {
    expect(toHex(engine!.determinism())).toEqual(EXPECTED_HEX);
  });
});
