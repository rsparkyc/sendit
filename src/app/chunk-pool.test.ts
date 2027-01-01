import { afterEach, expect, it, vi } from 'vitest';

vi.mock('./core-module', () => ({ coreModule: () => new Promise(() => {}) }));
vi.mock('./core-report', () => ({ reportCore: () => {} }));
vi.mock('./core-failure', () => ({ coreFailed: () => {} }));

class FakeWorker {
  static all: FakeWorker[] = [];
  built: number[] = [];
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  constructor() { FakeWorker.all.push(this); }
  postMessage(m: { type: string; k: number }): void { if (m.type === 'build') this.built.push(m.k); }
  /** The chunk asked for last is done. */
  done(): void {
    const k = this.built.at(-1)!;
    this.onmessage!({ data: { type: 'chunk', k, coeffs: Float64Array.of(k), ms: 1 } });
    this.onmessage!({ data: { type: 'done', k } });
  }
}
afterEach(() => { vi.unstubAllGlobals(); FakeWorker.all = []; });

it('builds a long flight for the replay worker from its end, and keeps what there is room for', async () => {
  vi.stubGlobal('Worker', FakeWorker);
  const { ChunkPool } = await import('./chunk-pool');
  // The page has the chunks around the view, and 496.
  const have = new Map<number, Float64Array<ArrayBuffer>>([-3, -2, -1, 0, 1, 2, 3, 496].map((k) => [k, Float64Array.of(k)]));
  const eph = { chunkSpan: 128 * 86400, chunks: () => [...have.keys()], chunk: (k: number) => have.get(k) ?? null, install: (k: number, c: Float64Array<ArrayBuffer>) => { have.set(k, c); return true; }, evict: () => 0 } as any;
  const pool = new ChunkPool(eph, { lo: -142, hi: 1426 }, { onInstall: () => {}, onError: () => {} }, { workers: 2, budget: 9 });
  const given: number[] = [];
  const stop = pool.feed(Array.from({ length: 100 }, (_, i) => 400 + i), (k, c) => { expect(c).toEqual(Float64Array.of(k)); given.push(k); });
  const [a, b] = FakeWorker.all;
  expect([a.built, b.built]).toEqual([[499], [498]]);
  a.done();
  b.done();
  // 496 is there already: handed over, and not built.
  expect([a.built, b.built, given]).toEqual([[499, 497], [498, 495], [499, 498, 496]]);
  // One more was all the page had room for, as a copy: what is handed over is gone from here.
  expect([...have.keys()].slice(8)).toEqual([499]);
  expect(have.get(496)!.length).toBe(1);
  // The replay worker has built all up to 493 itself: one is left, and then none.
  stop(493);
  a.done();
  b.done();
  expect([a.built, b.built]).toEqual([[499, 497, 494], [498, 495]]);
  stop();
  a.done();
  expect(a.built.length).toBe(3);
});
