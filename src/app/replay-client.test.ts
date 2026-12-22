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
    const c = new ReplayClient(eph, { flown: () => 0, onPlanned: () => {}, onResult: () => {}, onChunk: () => {}, onStatus: () => {}, onError: () => {} });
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

describe('ReplayClient: what is ahead of the cursor (#203)', () => {
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); FakeWorker.all = []; });

  it('delivers the planned flight before the scored one, asks again when a burn is passed, and drops stale bands', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('Worker', FakeWorker);
    const { ReplayClient, DEBOUNCE_MS } = await import('./replay-client');
    const eph = { chunkIndex: () => 0, chunk: () => null } as any;
    const got: string[] = [];
    const c = new ReplayClient(eph, {
      flown: () => 1, onPlanned: (d) => got.push(`planned ${d.k} ${d.scored}`), onBand: (d) => got.push(`band ${d.k}`),
      onResult: () => got.push('result'), onChunk: () => {}, onStatus: () => {}, onError: () => {},
    });
    const plan = { epoch: 0, duration: 1 } as any;
    c.request(plan, 'm');
    vi.advanceTimersByTime(DEBOUNCE_MS);
    const w = FakeWorker.all[0];
    const run = w.sent.find((m) => m.type === 'run');
    expect(run.k).toBe(1);
    c.requestAhead(2); // nothing to ask about before the result
    const planned = (k: number) => w.say({ type: 'planned', id: run.id, k, result: {}, samples: new Float64Array(), coast: null, ms: 1 });
    const band = (k: number) => w.say({ type: 'band', id: run.id, k, legs: [], runs: 8, ms: 1 });
    planned(1);
    w.say({ type: 'result', id: run.id, result: {}, evaluation: null, samples: new Float64Array(), ms: 1, preview: null });
    band(1);
    c.requestAhead(1); // what it has
    c.requestAhead(2);
    expect(w.sent.filter((m) => m.type === 'ahead').map((m) => m.k)).toEqual([2]);
    band(1); // of the burn just passed
    planned(2);
    band(2);
    expect(got).toEqual(['planned 1 false', 'result', 'band 1', 'planned 2 true', 'band 2']);
  });
});

describe('ReplayClient while the page is being left (#104)', () => {
  afterEach(() => { vi.unstubAllGlobals(); FakeWorker.all = []; });

  it('a worker failing after the page started being left is not shown, logged or counted; one failing in a page that stays is', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    const { ReplayClient } = await import('./replay-client');
    const { pageLifecycle } = await import('./page-leaving');
    const errors: string[] = [];
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const eph = { chunkIndex: () => 0, chunk: () => null } as any;
    const c = new ReplayClient(eph, { flown: () => 0, onPlanned: () => {}, onResult: () => {}, onChunk: () => {}, onStatus: () => {}, onError: (m) => errors.push(m) });
    const [worker] = FakeWorker.all;
    const message = 'the physics engine (Rust core) did not load: Load failed';
    try {
      pageLifecycle('beforeunload'); // WebKit: the worker's fetch is cut off right after this, before pagehide
      worker.say({ type: 'core-error', message, missionId: '' });
      (worker.onerror as (e: { message: string }) => void)({ message: 'Load failed' });
      expect({ errors, coreErrors: c.core.errors, warned: warn.mock.calls.length }).toEqual({ errors: [], coreErrors: 0, warned: 0 });
      pageLifecycle('pageshow');
      FakeWorker.all[FakeWorker.all.length - 1].say({ type: 'core-error', message, missionId: '' });
      expect({ coreErrors: c.core.errors, last: c.core.last, warned: warn.mock.calls.length }).toEqual({ coreErrors: 1, last: message, warned: 1 });
    } finally {
      pageLifecycle('pageshow');
      warn.mockRestore();
    }
  });
});

