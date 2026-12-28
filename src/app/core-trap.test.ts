/**
 * The Rust core stopping (core-trap.ts, #331): the burn that did it is an ordinary error now, and an instance that does
 * trap costs its worker one job. The workers here are the real ones (replay-worker.ts, planner-worker.ts, worker.ts,
 * ascent-worker.ts) on the real module, with a page made up of `self` and `fetch`; the traps are real panics.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CoreTrap } from './core-trap';
import { compileCore, CoreEngine, type CoreBurn } from './core-engine';
import { loadTestCore, testCoreUrl } from './core-test-module';
import { decodePlan, REPLAY_SAMPLE_STRIDE, WORLD_FINGERPRINT, type MissionPlan } from './mission-layer';
import { initialPlan, missionById } from './missions';

const engine = await loadTestCore();
const FS = 'node:fs';
const { readFileSync } = (await import(/* @vite-ignore */ FS)) as { readFileSync: (u: URL) => Uint8Array<ArrayBuffer> };
const module = engine ? await compileCore(readFileSync(testCoreUrl())) : null!;

/** A real panic: the core asserts the size of a chunk. */
const panic = (e: CoreEngine) => e.addChunk(4000, new Float64Array(3));
const SIZE = /chunk size does not match layout/;

/** core/tests/stall.rs: a capture burn at Mars, late and mostly radial. */
const Y0 = [16736022318.436508, -195967261017.3175, -90325248242.35571, 21694.17092803004, 3615.5412642974206, 430.13765577431496, 2000];
const T0 = 937823467.5905648;
const burn = (late: number, up: number, duration: number): CoreBurn => ({ tStart: 937831499.8 + late - duration / 2, duration, thrust: 400, isp: 320, direction: [-1, 0, up], frame: { kind: 'orbital', body: 5 } });
const fly = (b: CoreBurn) => engine!.propagate(Y0, T0, b.tStart + b.duration + 1, [b], 1e-11, 900, { denseFrom: -Infinity, denseAt: [] });
const STALLED = 'UwEGAOpiqHahl8t1BvPLQQAAAAAAGPVAlWR54X_9pT0ABG1hcnMA8F2fZkR7QQAABl_iIF9BAMBrQIhqVkFwOL2RMFSqwDBhZpv3N2vAogokJxJghMAAAAAAAECfQAAAAAAAIIxAAQAAAAAAAHlAAAAAAAAAdEABAAAAip01trlAAAAAAABMvUAAAAAAAAAA8L8AAAAAAAAAAAAAAAAAAAhAAQRtYXJz';

describe.skipIf(!engine)('a flight that stalls', () => {
  it('ends in an error, soon, and the core flies on', () => {
    const before = fly(burn(0, 0, 8032));
    const t = performance.now();
    const r = fly(burn(2300, 3, 7500));
    expect(r.error).toMatch(/^the flight stalls at t=\d+/);
    expect(performance.now() - t).toBeLessThan(10_000); // (0.3 s; it was 20 s, then a panic)
    expect(engine!.trapped).toBeNull();
    const after = fly(burn(0, 0, 8032));
    expect(after.error).toBeNull();
    expect(after).toEqual(before);
  });

  it('as a plan it is replayed to the step limit, and drawn from at most 2,000,000 samples', () => {
    const r = engine!.replayFull(decodePlan(STALLED), 'sandbox', null, 12);
    expect(r.result.outcome).toBe('step-limit');
    expect(r.samples.length / REPLAY_SAMPLE_STRIDE).toBeLessThan(2_000_100);
  }, 300_000);
});

describe.skipIf(!engine)('an engine that traps', () => {
  it('says why, refuses every call, and is as before once recovered', async () => {
    const e = (await loadTestCore())!;
    const plan = initialPlan(missionById('sandbox')!, WORLD_FINGERPRINT);
    e.setExact(true);
    const before = e.replayFull(plan, 'sandbox', null, 2);
    expect(() => panic(e)).toThrow(SIZE);
    expect(e.trapped).toBeInstanceOf(CoreTrap);
    expect(() => e.replayFull(plan, 'sandbox', null, 2)).toThrow(CoreTrap);
    await Promise.all([e.recover(), e.recover()]);
    expect(e.trapped).toBeNull();
    const after = e.replayFull(plan, 'sandbox', null, 2);
    expect(after.result.digest).toBe(before.result.digest);
    expect(after.samples).toEqual(before.samples);
  });
});

type Msg = { type: string; id?: number; k?: number; message?: string; recovered?: boolean };

describe.skipIf(!engine)('a worker whose core traps', () => {
  let sent: Msg[] = [];
  let scope: { postMessage: (m: Msg) => void; onmessage: ((ev: { data: unknown }) => unknown) | null };
  const send = (data: unknown) => { void scope.onmessage!({ data }); };
  const until = (f: (m: Msg) => boolean) => vi.waitFor(() => {
    const m = sent.find(f);
    if (!m) throw new Error(`not yet; so far: ${sent.map((x) => `${x.type} ${x.message ?? ''}`).join(', ')}`);
    return m;
  }, { timeout: 20_000, interval: 10 });
  const errors = () => sent.filter((m) => m.type === 'core-error').map((m) => m.recovered);

  beforeEach(() => {
    sent = [];
    scope = { postMessage: (m) => { sent.push(m); }, onmessage: null };
    vi.stubGlobal('self', scope);
    vi.stubGlobal('fetch', async () => new Response(readFileSync(new URL('../data/checkpoints-1950-2100.bin', import.meta.url))));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.resetModules();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  /** The first call of the worker's own CoreEngine.`name` panics. */
  const trapIn = async (name: 'replayFull' | 'ensureChunk', times = 1) => {
    const { CoreEngine: E } = await import('./core-engine');
    const spy = vi.spyOn(E.prototype, name);
    for (let i = 0; i < times; i++) spy.mockImplementationOnce(function (this: CoreEngine) { panic(this); return undefined as never; });
  };
  const plan: MissionPlan = initialPlan(missionById('sandbox')!, WORLD_FINGERPRINT);

  it('the replay worker fails that run and flies the next', async () => {
    await import('./replay-worker');
    await trapIn('replayFull');
    send({ type: 'core-module', module, error: null });
    const run = (id: number) => send({ type: 'run', id, plan, missionId: 'sandbox', now: null, update: false });
    run(1);
    expect((await until((m) => m.type === 'error')).message).toMatch(SIZE);
    run(2);
    const r = (await until((m) => m.type === 'result' && m.id === 2)) as Msg & { result: { digest: string } };
    expect(r.result.digest).toBe(engine!.replayFull(plan, 'sandbox', null, 2).result.digest);
    expect(errors()).toEqual([true]);
  });

  it('the planner worker fails that job, with the next already waiting, and does that', async () => {
    await import('./planner-worker');
    await trapIn('replayFull');
    send({ type: 'core-module', module, error: null });
    const job = (id: number) => send({ type: 'departure', id, plan, departure: 'earth', vInf: [3000, 0, 0], tDep: plan.epoch + 86400, tArr: plan.epoch + 200 * 86400 });
    job(1);
    job(2);
    expect((await until((m) => m.type === 'error' && m.id === 1)).message).toMatch(SIZE);
    await until((m) => m.type === 'departure' && m.id === 2);
    expect(errors()).toEqual([true]);
  });

  it('a chunk worker builds that chunk in the new instance, and gives up when it stops twice', async () => {
    await import('./worker');
    await trapIn('ensureChunk');
    send({ type: 'core-module', module, error: null });
    send({ type: 'build', k: 60 });
    await until((m) => m.type === 'done' && m.k === 60);
    expect(sent.filter((m) => m.type === 'chunk').map((m) => m.k)).toContain(60);
    expect(errors()).toEqual([true]);
    await trapIn('ensureChunk', 2);
    send({ type: 'build', k: 61 });
    await until((m) => m.type === 'error' && m.k === 61);
    expect(errors()).toEqual([true, undefined]);
  });

  it('the ascent core is made anew', async () => {
    const a = await import('./core-ascent');
    const real = WebAssembly.instantiate;
    vi.spyOn(WebAssembly, 'instantiate').mockImplementationOnce((async (m: WebAssembly.Module, i: WebAssembly.Imports) => {
      const { exports } = await (real as (m: WebAssembly.Module, i: WebAssembly.Imports) => Promise<WebAssembly.Instance>)(m, i);
      const x = exports as unknown as { engine_has_chunk(k: number): number };
      return { exports: { ...exports, sandbox_spheres: () => x.engine_has_chunk(0) } }; // no engine: a panic
    }) as never);
    const first = await a.installAscentCore(module);
    expect(() => first.spheres()).toThrow(/engine_new first/);
    expect(a.ascentCore()).toBeNull();
    await new Promise<void>((r) => a.onAscentCore(r));
    expect(a.sandboxSpheres()!.length).toBeGreaterThan(5);
    expect(a.ascentCore()).not.toBe(first);
  });
});
