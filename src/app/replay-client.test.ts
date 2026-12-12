import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('./core-module', () => ({ coreModule: () => new Promise(() => {}) }));
vi.mock('./core-report', () => ({ reportCore: () => {} }));
vi.mock('./core-failure', () => ({ coreFailed: () => {} }));

class FakeWorker {
  static all: FakeWorker[] = [];
  sent: any[] = [];
  terminated = false;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onerror: unknown = null;
  onmessageerror: unknown = null;
  constructor() { FakeWorker.all.push(this); }
  postMessage(m: unknown): void { this.sent.push(m); }
  terminate(): void { this.terminated = true; }
  say(data: unknown): void { this.onmessage?.({ data }); }
}

describe('ReplayClient cancel (#72)', () => {
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); FakeWorker.all = []; });

  it('cancels a long run for an edit made before the run had replayed CANCEL_AFTER_MS', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('Worker', FakeWorker);
    const { ReplayClient, CANCEL_AFTER_MS, DEBOUNCE_MS } = await import('./replay-client');
    const eph = { chunkIndex: () => 0, chunk: () => null } as any;
    const c = new ReplayClient(eph, { onResult: () => {}, onChunk: () => {}, onStatus: () => {}, onError: () => {} });
    const plan = (n: number) => ({ epoch: 0, duration: n } as any);
    c.request(plan(1), 'm');
    vi.advanceTimersByTime(DEBOUNCE_MS);
    const busy = FakeWorker.all[0];
    const run = busy.sent.find((m) => m.type === 'run');
    // The edit arrives while the first run is still building chunks.
    c.request(plan(2), 'm');
    vi.advanceTimersByTime(DEBOUNCE_MS);
    expect(c.stats.cancels).toBe(0);
    busy.say({ type: 'replaying', id: run.id, chunkMs: 0 });
    vi.advanceTimersByTime(CANCEL_AFTER_MS + 5);
    expect(c.stats.cancels).toBe(1);
    expect(busy.terminated).toBe(true);
    const next = FakeWorker.all[1].sent.find((m) => m.type === 'run');
    expect(next.plan.duration).toBe(2);
  });
});

describe('ReplayClient invalidate (a node deleted)', () => {
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); FakeWorker.all = []; });

  it('cancels the old plan\'s run at once and never delivers its result', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('Worker', FakeWorker);
    const { ReplayClient, DEBOUNCE_MS } = await import('./replay-client');
    const eph = { chunkIndex: () => 0, chunk: () => null } as any;
    const results: any[] = [];
    const c = new ReplayClient(eph, { onResult: (d) => results.push(d), onChunk: () => {}, onStatus: () => {}, onError: () => {} });
    const plan = (n: number) => ({ epoch: 0, duration: n } as any);
    c.request(plan(1), 'm');
    vi.advanceTimersByTime(DEBOUNCE_MS);
    const busy = FakeWorker.all[0];
    const run = busy.sent.find((m) => m.type === 'run');
    busy.say({ type: 'replaying', id: run.id, chunkMs: 0 });
    // A preview of the old plan arrives before the deletion: shown.
    busy.say({ type: 'result', id: run.id, preview: 10, result: {}, samples: new Float64Array(), ms: 1 });
    expect(results.length).toBe(1);
    // The node is deleted just after the run started replaying (well under CANCEL_AFTER_MS).
    c.invalidate();
    c.request(plan(2), 'm');
    vi.advanceTimersByTime(DEBOUNCE_MS);
    expect(c.stats.cancels).toBe(1);
    expect(busy.terminated).toBe(true);
    // The old worker's late answer is never drawn.
    busy.say({ type: 'result', id: run.id, preview: null, result: {}, evaluation: null, samples: new Float64Array(), ms: 1 });
    expect(results.length).toBe(1);
    const fresh = FakeWorker.all[1];
    const next = fresh.sent.find((m) => m.type === 'run');
    expect(next.plan.duration).toBe(2);
    fresh.say({ type: 'result', id: next.id, preview: null, result: {}, evaluation: null, samples: new Float64Array(), ms: 1 });
    expect(results.length).toBe(2);
    expect(results[1].plan.duration).toBe(2);
  });

  it('drops a result of the old plan that arrives in the same turn as the deletion', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('Worker', FakeWorker);
    const { ReplayClient, DEBOUNCE_MS } = await import('./replay-client');
    const eph = { chunkIndex: () => 0, chunk: () => null } as any;
    const results: any[] = [];
    const c = new ReplayClient(eph, { onResult: (d) => results.push(d), onChunk: () => {}, onStatus: () => {}, onError: () => {} });
    const plan = (n: number) => ({ epoch: 0, duration: n } as any);
    c.request(plan(1), 'm');
    vi.advanceTimersByTime(DEBOUNCE_MS);
    const w = FakeWorker.all[0];
    const run = w.sent.find((m) => m.type === 'run');
    c.invalidate();
    c.request(plan(2), 'm');
    // Before the debounce fires, the old run finishes.
    w.say({ type: 'result', id: run.id, preview: null, result: {}, evaluation: null, samples: new Float64Array(), ms: 1 });
    expect(results.length).toBe(0);
    vi.advanceTimersByTime(DEBOUNCE_MS);
    expect(w.sent.filter((m) => m.type === 'run').at(-1).plan.duration).toBe(2);
  });
});
