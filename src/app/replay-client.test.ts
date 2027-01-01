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

describe('ReplayClient: a flight of decades', () => {
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); FakeWorker.all = []; });
  /** A client whose page has no chunks, one chunk a second; with what it asks of the pool. */
  async function long() {
    vi.useFakeTimers();
    vi.stubGlobal('Worker', FakeWorker);
    const { ReplayClient, CANCEL_AFTER_MS, DEBOUNCE_MS } = await import('./replay-client');
    const eph = { chunkIndex: (t: number) => Math.floor(t), chunk: () => null } as any;
    const fed: { ks: number[]; give: (k: number, c: Float64Array) => void; stop: ReturnType<typeof vi.fn> }[] = [];
    const loading: unknown[] = [];
    const c = new ReplayClient(eph, {
      onResult: () => {}, onChunk: () => {}, onStatus: () => {}, onError: () => {}, onLoading: (x) => loading.push(x),
      feed: (ks, give) => { const stop = vi.fn(); fed.push({ ks, give, stop }); return stop; },
    });
    const ask = (n: number) => { c.request({ epoch: 0, duration: n } as any, 'm'); vi.advanceTimersByTime(DEBOUNCE_MS); };
    const w = FakeWorker.all[0], runs = () => w.sent.filter((m) => m.type === 'run');
    return { c, w, ask, runs, fed, loading, CANCEL_AFTER_MS };
  }

  it('hands the worker what the pool builds of it, until it has them all', async () => {
    const { w, ask, runs, fed, loading } = await long();
    ask(400);
    const id = runs()[0].id;
    w.say({ type: 'wants', id, ks: [0, 1, 2, 3] });
    expect(fed[0].ks).toEqual([0, 1, 2, 3]);
    fed[0].give(3, new Float64Array(2));
    expect(w.sent.at(-1)).toMatchObject({ type: 'chunks', chunks: [{ k: 3 }] });
    w.say({ type: 'loading', id, left: 3, total: 4 });
    w.say({ type: 'chunk', k: 0, coeffs: new Float64Array(2) });
    expect(fed[0].stop).toHaveBeenLastCalledWith(1); // (1 is being built there)
    w.say({ type: 'replaying', id, chunkMs: 0 });
    expect(fed[0].stop).toHaveBeenLastCalledWith();
    expect(loading).toEqual([{ left: 3, total: 4 }, null]);
  });

  it('gives way to a newer edit while it loads, and its worker is not given up with its chunks once it flies', async () => {
    const { c, w, ask, runs, fed, CANCEL_AFTER_MS } = await long();
    ask(400);
    w.say({ type: 'wants', id: runs()[0].id, ks: [0, 1, 2, 3] });
    ask(300);
    expect(runs().map((r) => r.plan.duration)).toEqual([400, 300]);
    w.say({ type: 'wants', id: runs()[1].id, ks: [1, 2] });
    expect(fed.map((f) => f.stop.mock.calls.length)).toEqual([1, 0]);
    w.say({ type: 'replaying', id: runs()[1].id, chunkMs: 0 });
    vi.advanceTimersByTime(CANCEL_AFTER_MS + 5);
    ask(301);
    expect([c.stats.cancels, w.terminated, runs().length]).toEqual([0, false, 2]);
    w.say({ type: 'error', id: runs()[1].id, message: 'x' });
    expect(runs().at(-1).plan.duration).toBe(301);
  });
});

it('tells every worker which lunar field drag previews fly, unless the address turns it off (rough-preview.ts)', async () => {
  vi.stubGlobal('Worker', FakeWorker);
  const { ReplayClient } = await import('./replay-client');
  const hooks = { onResult: () => {}, onChunk: () => {}, onStatus: () => {}, onError: () => {} };
  const sent = (search: string) => {
    FakeWorker.all = [];
    vi.stubGlobal('location', { search });
    new ReplayClient({ chunkIndex: () => 0, chunk: () => null } as any, hooks);
    return FakeWorker.all.map((w) => w.sent.filter((m) => m.type === 'rough').map((m) => m.rough));
  };
  expect(sent('')).toEqual(Array(2).fill([{ degree: 20, rtol: 0 }]));
  expect(sent('?preview=off')).toEqual(Array(2).fill([]));
  vi.unstubAllGlobals();
  FakeWorker.all = [];
});

describe('ReplayClient: the flight, its coast and its band (#203, #205)', () => {
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); FakeWorker.all = []; });

  it('delivers the coast with the flight it belongs to, then its band, and drops a band of an older flight', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('Worker', FakeWorker);
    const { ReplayClient, DEBOUNCE_MS } = await import('./replay-client');
    const eph = { chunkIndex: () => 0, chunk: () => null } as any;
    const got: string[] = [];
    const c = new ReplayClient(eph, {
      onBand: (d) => got.push(`band ${d.k}`),
      onResult: (d) => got.push(`result ${d.ahead ? `${d.ahead.k} ${d.ahead.coast!.length}` : 'all flown'}`), onChunk: () => {}, onStatus: () => {}, onError: () => {},
    });
    const w = FakeWorker.all[0];
    const run = (n: number, k: number | null) => {
      c.request({ epoch: 0, duration: n } as any, 'm');
      vi.advanceTimersByTime(DEBOUNCE_MS);
      const { id } = w.sent.filter((m) => m.type === 'run').at(-1);
      if (k !== null) w.say({ type: 'coast', id, k, coast: new Float64Array(8) });
      w.say({ type: 'result', id, result: {}, evaluation: null, samples: new Float64Array(), ms: 1, preview: null });
      return id;
    };
    const band = (id: number, k: number) => w.say({ type: 'band', id, k, legs: [], runs: 8, ms: 1 });
    const a = run(1, 1);
    band(a, 1);
    const b = run(2, null); // every burn flown: no coast, no band
    band(a, 1);
    expect(b).not.toBe(a);
    expect(got).toEqual(['result 1 8', 'band 1', 'result all flown']);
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
    const c = new ReplayClient(eph, { onResult: () => {}, onChunk: () => {}, onStatus: () => {}, onError: (m) => errors.push(m) });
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

describe('ReplayClient drag previews', () => {
  afterEach(() => { vi.unstubAllGlobals(); FakeWorker.all = []; });

  it('posts every edit at once and hands on the rest of an earlier one among the first slices of the newer, until the drag ends', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    const { ReplayClient } = await import('./replay-client');
    const got: string[] = [];
    const c = new ReplayClient({ chunkIndex: () => 0, chunk: () => null } as any, {
      onResult: () => {}, onChunk: () => {}, onStatus: () => {}, onError: () => {},
      onPreview: (d) => got.push(`${d.plan.duration} ${d.from}-${d.t}${d.first ? ' first' : ''}`),
    });
    const [w] = FakeWorker.all;
    for (const n of [1, 2, 3, 4]) c.requestPreview({ epoch: 0, duration: n } as any, 'm', 0);
    const ids = w.sent.filter((m) => m.type === 'preview').map((m) => m.id);
    expect(ids).toHaveLength(4);
    const slice = (k: number, from: number, first = false) => w.say({ type: 'preview', id: ids[k - 1], from, samples: new Float64Array(8), t: from + 5, first, done: false, ms: 1 });
    slice(1, 0, true);
    slice(1, 5);
    slice(3, 0, true); // (2 was overtaken in the worker)
    slice(1, 10);
    w.say({ type: 'preview-unavailable', id: ids[2] });
    slice(3, 5);
    slice(1, 15); // the rest is of 3 now
    slice(4, 0, true);
    expect(got).toEqual(['1 0-5 first', '1 5-10', '3 0-5 first', '1 10-15', '3 5-10', '4 0-5 first']);
    expect(c.stats.previewFallbacks).toBe(0);
    c.endPreview();
    slice(4, 5);
    expect(got).toHaveLength(6);
  });
});

describe('ReplayClient invalidate: a burn deleted (#134)', () => {
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); FakeWorker.all = []; });

  const plan = (n: number) => ({ epoch: 0, duration: n } as any);
  const result = (id: number, preview: number | null = null) => ({ type: 'result', id, preview, result: {}, evaluation: null, samples: new Float64Array(), ms: 1, tracking: null });
  async function client() {
    vi.useFakeTimers();
    vi.stubGlobal('Worker', FakeWorker);
    const { ReplayClient, DEBOUNCE_MS } = await import('./replay-client');
    const eph = { chunkIndex: () => 0, chunk: () => null } as any;
    const got: string[] = [];
    const c = new ReplayClient(eph, {
      onResult: (d) => got.push(`${d.plan.duration}${d.preview === null ? '' : ' preview'}`), onBand: () => got.push('band'), onCut: () => got.push('cut'),
      onChunk: () => {}, onStatus: () => {}, onError: (m) => got.push(m),
    });
    const fly = () => vi.advanceTimersByTime(DEBOUNCE_MS);
    const run = (w: FakeWorker) => w.sent.filter((m) => m.type === 'run').at(-1);
    return { c, got, fly, run };
  }

  it('cancels the run in flight at the next request, without waiting for CANCEL_AFTER_MS', async () => {
    const { c, got, fly, run } = await client();
    c.request(plan(1), 'm');
    fly();
    const old = FakeWorker.all[0], { id } = run(old);
    old.say({ type: 'replaying', id, chunkMs: 0 });
    old.say(result(id, 10));
    c.invalidate();
    c.request(plan(2), 'm');
    fly();
    expect(c.stats.cancels).toBe(1);
    expect(old.terminated).toBe(true);
    old.say(result(id));
    const next = FakeWorker.all[1];
    next.say(result(run(next).id));
    expect(got).toEqual(['1 preview', '2']);
  });

  it('drops what the old run still answers before the new one is sent', async () => {
    const { c, got, fly, run } = await client();
    c.request(plan(1), 'm');
    fly();
    const w = FakeWorker.all[0], { id } = run(w);
    c.invalidate();
    c.request(plan(2), 'm');
    w.say(result(id, 10));
    w.say({ type: 'error', id, message: 'failed' });
    expect(got).toEqual([]);
    fly();
    expect(run(w).plan.duration).toBe(2);
    w.say(result(run(w).id));
    expect(got).toEqual(['2']);
  });

  it('drops the band and the cut of the flight that was shown, and a request not sent yet', async () => {
    const { c, got, fly, run } = await client();
    c.request(plan(1), 'm');
    fly();
    const w = FakeWorker.all[0], { id } = run(w);
    w.say(result(id));
    c.request(plan(3), 'm');
    c.invalidate();
    w.say({ type: 'band', id, k: 0, legs: [], ms: 1, spread: {}, done: true });
    w.say({ type: 'cut', id, first: false, cut: null, ms: 1 });
    fly();
    expect(got).toEqual(['1']);
    expect(run(w).id).toBe(id);
    expect(c.idle).toBe(true);
  });
});

it('asks once for a later burn\'s coast of the latest flight, and hands on only the answer for that flight (burn-way.ts)', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('Worker', FakeWorker);
  const { ReplayClient, DEBOUNCE_MS } = await import('./replay-client');
  const got: unknown[] = [];
  const c = new ReplayClient({ chunkIndex: () => 0, chunk: () => null } as any, { onResult: () => {}, onWay: (p, k, x) => got.push([(p as any).duration, k, x.length]), onChunk: () => {}, onStatus: () => {}, onError: () => {} });
  const w = FakeWorker.all[0];
  const fly = (n: number) => {
    c.request({ epoch: 0, duration: n } as any, 'm');
    vi.advanceTimersByTime(DEBOUNCE_MS);
    const { id } = w.sent.filter((m) => m.type === 'run').at(-1);
    w.say({ type: 'result', id, result: {}, evaluation: null, samples: new Float64Array(0), ms: 1, preview: null, tracking: null });
    return id;
  };
  const asked = () => w.sent.filter((m) => m.type === 'way').map((m) => [m.id, m.burn]);
  c.requestWay(1); // nothing flown yet
  expect(asked()).toEqual([]);
  const a = fly(1);
  c.requestWay(1);
  c.requestWay(1);
  expect(asked()).toEqual([[a, 1]]);
  const b = fly(2);
  w.say({ type: 'way', id: a, burn: 1, coast: new Float64Array(8) });
  c.requestWay(1);
  w.say({ type: 'way', id: b, burn: 1, coast: new Float64Array(16) });
  w.say({ type: 'way', id: b, burn: 2, coast: null });
  expect(asked()).toEqual([[a, 1], [b, 1]]);
  expect(got).toEqual([[2, 1, 16]]);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  FakeWorker.all = [];
});
