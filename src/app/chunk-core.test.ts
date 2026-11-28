import { describe, expect, it } from 'vitest';
import { compileCore, CoreEngine } from './core-engine';
import { assetChunkRange, ReplayEphemeris } from './physics';

const FS = 'node:fs';
const { existsSync, readFileSync } = (await import(/* @vite-ignore */ FS)) as { existsSync: (u: URL) => boolean; readFileSync: (u: URL) => Uint8Array<ArrayBuffer> };

// The chunk pool worker (worker.ts) builds chunks in the core in 'on' mode; the main thread's Ephemeris
// cannot tell, because the coefficients are the same bits. Needs core/scripts/build-web.sh (skipped without it),
// or CORE_WASM=path (core/scripts/test.sh runs it so, in CI's Rust core job; the unit job has no module).
const CORE_WASM = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env.CORE_WASM;
const WASM = CORE_WASM ? new URL(CORE_WASM, `file://${(globalThis as { process?: { cwd(): string } }).process!.cwd()}/`) : new URL('../../public/core/sendit_core.wasm', import.meta.url);
describe.skipIf(!existsSync(WASM))('chunks built in the Rust core (the chunk pool worker, wasm)', () => {
  it('are bit-identical to the TypeScript build, inside and just outside the checkpoint asset', async () => {
    const asset = readFileSync(new URL('../physics/data/checkpoints-1950-2100.bin', import.meta.url));
    const engine = await CoreEngine.create(await compileCore(readFileSync(WASM)), asset);
    const eph = new ReplayEphemeris();
    eph.installCheckpoints(asset);
    const span = eph.physics.layout.chunkSpan;
    const a = assetChunkRange(span);
    const k0 = eph.chunkIndex(eph.physics.t0);
    const ks = [a.lo, a.lo + 1, k0 - 1, k0, k0 + 1, k0 + 7, Math.floor((a.lo + a.hi) / 2), a.hi - 1, a.hi, a.hi + 1, a.lo - 1];
    for (const k of ks) {
      // As worker.ts does for each engine: build, copy every chunk present, evict.
      const present = engine.ensureChunk(k);
      expect(present, `core chunk ${k}`).toContain(k);
      const t = eph.physics.t0 + k * span;
      const built = eph.ensure(t, t);
      const tsKs = built.includes(k) ? built : [...built, k];
      expect([...present].sort((x, y) => x - y), `chunks built for ${k}`).toEqual([...tsKs].sort((x, y) => x - y));
      for (const b of present) {
        const c = engine.chunk(b)!;
        const ts = eph.copy(b)!;
        expect(c.length, `chunk ${b} length`).toBe(ts.length);
        const x = new Uint32Array(c.buffer, c.byteOffset, c.length * 2);
        const y = new Uint32Array(ts.buffer, ts.byteOffset, ts.length * 2);
        let first = -1;
        for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) { first = i >> 1; break; }
        expect(first, `chunk ${b}: first differing coefficient (core ${c[first]}, TypeScript ${ts[first]})`).toBe(-1);
        engine.evict(b);
      }
      eph.evict(tsKs);
    }
  }, 300_000);
});
