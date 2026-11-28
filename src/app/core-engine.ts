/**
 * The Rust core (core/, built to WebAssembly) as a replay engine: the same
 * call as mission-layer.ts replayWithSamples with replay-options.ts
 * replayOptions, computed bit for bit the same way (core/README.md has the
 * proof and the rules that keep it). No DOM: runs in a worker, a page or Node.
 *
 * Not used by the game unless the feature flag (core-flag.ts) is on; the
 * module is fetched only then, once per page (core-module.ts), and the
 * compiled WebAssembly.Module is posted to each worker. The wasm file is
 * built by core/scripts/build-web.sh into public/core/ (not checked in) and
 * emitted content-hashed by the build (vite.config.ts).
 *
 * Memory protocol (core/src/wasm.rs): alloc, copy bytes in, call with
 * (pointer, length), read results from exported buffers, dealloc.
 */
import { encodePlan, type Evaluation, type MissionDefinition, type MissionPlan, type Objective, type ReplayResult } from './mission-layer';

export interface CoreReplay {
  outcome: string;
  digest: string;
  steps: number;
  finalT: number;
  finalState: number[];
  reason: string;
  /** REPLAY_SAMPLE_STRIDE numbers per sample, as replayWithSamples. */
  samples: Float64Array;
}

interface Exports {
  memory: WebAssembly.Memory;
  alloc(n: number): number;
  dealloc(p: number, n: number): void;
  add_file(np: number, nl: number, p: number, l: number): void;
  report_ptr(): number;
  report_len(): number;
  engine_new(): number;
  engine_add_chunk(k: number, p: number, l: number): void;
  engine_has_chunk(k: number): number;
  engine_replay(p: number, l: number): number;
  engine_samples_ptr(): number;
  engine_samples_len(): number;
  engine_replay_full(p: number, l: number): number;
  engine_ensure_chunk(k: number): void;
  engine_chunk_ptr(k: number): number;
  engine_chunk_len(k: number): number;
  engine_evict(k: number): number;
  engine_propagate(y0: number, t0: number, t1: number, rtol: number, dry: number, burns: number, nb: number, record: number, denseFrom: number, denseAt: number, nAt: number): number;
  engine_result_ptr(): number;
}

/** A burn for CoreEngine.propagate (physics/spacecraft.ts Burn). */
export interface CoreBurn {
  tStart: number;
  duration: number;
  thrust: number;
  isp: number;
  direction: readonly [number, number, number];
  frame: { kind: 'inertial' } | { kind: 'orbital'; body: number };
}

/** Floats per step record of CoreEngine.propagate: t, tPrev, y[7], yOld[7], dense (0/1), h, F[7 * 7]. */
export const STEP_RECORD = 67;

/** CoreEngine.propagate's outcome: the result, or the core's propagation error (error non-null). */
export interface CorePropagation {
  error: string | null;
  t: number;
  y: Float64Array;
  accepted: number;
  rejected: number;
  /** STEP_RECORD floats per accepted step (empty unless steps were asked for). */
  steps: Float64Array;
}

/** The core's full replay: the same values as replayWithSamples + evaluateMission. */
export interface CoreFullReplay {
  result: ReplayResult;
  evaluation: Evaluation | null;
  samples: Float64Array;
}

/**
 * Decode engine_replay_full's JSON (core/src/mission/wire.rs) into the app's
 * types. Non-finite numbers arrive as "\u0000NaN" etc.; an objective result
 * names its goal by index into the mission's goals (the objectives other than
 * max-delta-v / max-time, in order) or carries the limit it applied.
 */
export function decodeCoreJson(json: string, def: MissionDefinition | null): { result: ReplayResult; evaluation: Evaluation | null } {
  const o = JSON.parse(json, (_k, v: unknown) => (typeof v === 'string' && v.charCodeAt(0) === 0 ? Number(v.slice(1)) : v)) as {
    result: ReplayResult;
    evaluation: (Omit<Evaluation, 'objectives'> & { objectives: { objective: { goal: number } | Objective; ok: boolean; at?: number; detail: string }[] }) | null;
  };
  let evaluation: Evaluation | null = null;
  if (o.evaluation) {
    const goals = (def?.objectives ?? []).filter((x) => x.kind !== 'max-delta-v' && x.kind !== 'max-time');
    const objectives = o.evaluation.objectives.map((r) => {
      const objective = 'goal' in r.objective ? goals[r.objective.goal] : r.objective;
      if (!objective) throw new Error(`core engine: objective ${JSON.stringify(r.objective)} not in the mission`);
      return { ...r, objective, at: r.at };
    });
    evaluation = { ...o.evaluation, objectives };
  }
  return { result: o.result, evaluation };
}

const dv = new DataView(new ArrayBuffer(8));
function fromHex(h: string): number {
  dv.setUint32(0, parseInt(h.slice(0, 8), 16));
  dv.setUint32(4, parseInt(h.slice(8, 16), 16));
  return dv.getFloat64(0);
}

/** Compile the module from a URL (streaming where the engine can) or from bytes. */
export async function compileCore(src: string | BufferSource): Promise<WebAssembly.Module> {
  if (typeof src !== 'string') return WebAssembly.compile(src);
  const res = await fetch(src);
  if (!res.ok) throw new Error(`core module: HTTP ${res.status} for ${src}`);
  if (typeof WebAssembly.compileStreaming === 'function' && res.headers.get('content-type')?.includes('application/wasm')) {
    return WebAssembly.compileStreaming(res);
  }
  return WebAssembly.compile(await res.arrayBuffer());
}

export class CoreEngine {
  private constructor(private readonly x: Exports) {}

  /**
   * An engine instance over the core's built-in world. `checkpoints`: the
   * checkpoint asset's bytes (chunks are then built from the nearest
   * checkpoint, as ReplayEphemeris does); chunks can also be handed in.
   */
  static async create(module: WebAssembly.Module, checkpoints: Uint8Array | null): Promise<CoreEngine> {
    // env.on_step is only used by the core's benchmark; the engine never calls it.
    const instance = await WebAssembly.instantiate(module, { env: { on_step: () => 1 } });
    const e = new CoreEngine(instance.exports as unknown as Exports);
    if (checkpoints) e.addFile('checkpoints-1950-2100.bin', checkpoints);
    if (e.x.engine_new() !== 0) throw new Error(`core engine: ${e.report()}`);
    return e;
  }

  private put(b: Uint8Array): number {
    const p = this.x.alloc(b.length);
    new Uint8Array(this.x.memory.buffer, p, b.length).set(b);
    return p;
  }

  private report(): string {
    return new TextDecoder().decode(new Uint8Array(this.x.memory.buffer, this.x.report_ptr(), this.x.report_len()));
  }

  private addFile(name: string, b: Uint8Array): void {
    const n = new TextEncoder().encode(name);
    const np = this.put(n);
    const p = this.put(b);
    this.x.add_file(np, n.length, p, b.length);
    this.x.dealloc(np, n.length);
    this.x.dealloc(p, b.length);
  }

  has(k: number): boolean {
    return this.x.engine_has_chunk(k) !== 0;
  }

  /** Install chunk k (coefficients built by the TypeScript or elsewhere; bit-identical). */
  addChunk(k: number, coeffs: Float64Array): void {
    if (this.has(k)) return;
    const b = new Uint8Array(coeffs.buffer, coeffs.byteOffset, coeffs.byteLength);
    const p = this.put(b);
    this.x.engine_add_chunk(k, p, b.length);
    this.x.dealloc(p, b.length);
  }

  /**
   * The full replay: replayWithSamples(plan, world, replayOptions(def), perStep)
   * and evaluateMission(def, result, world, plan.epoch, plan). `def` must be
   * missionById(missionId)?.def ?? null (its objectives name the goals).
   */
  replayFull(plan: MissionPlan, missionId: string, def: MissionDefinition | null, perStep = 12): CoreFullReplay {
    const input = new TextEncoder().encode(`${missionId}\n${perStep}\n${encodePlan(plan)}`);
    const p = this.put(input);
    const code = this.x.engine_replay_full(p, input.length);
    this.x.dealloc(p, input.length);
    const rep = this.report();
    if (code !== 0) throw new Error(`core engine: plan did not decode: ${rep}`);
    const samples = new Float64Array(this.x.memory.buffer, this.x.engine_samples_ptr(), this.x.engine_samples_len()).slice();
    return { ...decodeCoreJson(rep, def), samples };
  }

  /** Make chunk k present (building it, and any between it and the nearest checkpoint); returns the chunks present. */
  ensureChunk(k: number): number[] {
    this.x.engine_ensure_chunk(k);
    const r = this.report();
    return r ? r.split(',').map(Number) : [];
  }

  /** A copy of chunk k's coefficients, or null. */
  chunk(k: number): Float64Array | null {
    const n = this.x.engine_chunk_len(k);
    return n ? new Float64Array(this.x.memory.buffer, this.x.engine_chunk_ptr(k), n).slice() : null;
  }

  /** Drop chunk k (it rebuilds bit-identically from its checkpoint). */
  evict(k: number): boolean {
    return this.x.engine_evict(k) !== 0;
  }

  /**
   * physics/spacecraft.ts propagate(ephem, y0, t0, t1, burns, { rtol, dryMass })
   * over the engine's world (the replay's ephemeris and force model), in one
   * call. `steps`: also return one record per accepted step, with the
   * dense-output polynomial for steps with t >= denseFrom or containing a
   * time of denseAt (core-propagate.ts runs onStep from them).
   */
  propagate(y0: ArrayLike<number>, t0: number, t1: number, burns: readonly CoreBurn[], rtol: number, dryMass: number, steps: { denseFrom: number; denseAt: readonly number[] } | null): CorePropagation {
    const nb = burns.length;
    const nAt = steps?.denseAt.length ?? 0;
    const buf = new Float64Array(7 + 9 * nb + nAt);
    for (let i = 0; i < 7; i++) buf[i] = y0[i];
    burns.forEach((b, i) => {
      const o = 7 + 9 * i;
      buf[o] = b.tStart; buf[o + 1] = b.duration; buf[o + 2] = b.thrust; buf[o + 3] = b.isp;
      buf[o + 4] = b.direction[0]; buf[o + 5] = b.direction[1]; buf[o + 6] = b.direction[2];
      buf[o + 7] = b.frame.kind === 'orbital' ? 1 : 0; buf[o + 8] = b.frame.kind === 'orbital' ? b.frame.body : 0;
    });
    for (let i = 0; i < nAt; i++) buf[7 + 9 * nb + i] = steps!.denseAt[i];
    const bytes = new Uint8Array(buf.buffer);
    // alloc returns byte-aligned memory from Rust's allocator (8-aligned for these sizes); f64 reads need it aligned.
    const p = this.put(bytes);
    if (p % 8 !== 0) {
      this.x.dealloc(p, bytes.length);
      throw new Error('core engine: unaligned buffer');
    }
    let code: number;
    try {
      code = this.x.engine_propagate(p, t0, t1, rtol, dryMass, p + 56, nb, steps ? 1 : 0, steps?.denseFrom ?? Infinity, p + 56 + 72 * nb, nAt);
    } finally {
      this.x.dealloc(p, bytes.length);
    }
    if (code !== 0) return { error: this.report(), t: NaN, y: new Float64Array(7), accepted: 0, rejected: 0, steps: new Float64Array(0) };
    const r = new Float64Array(this.x.memory.buffer, this.x.engine_result_ptr(), 10);
    const out = { error: null, t: r[0], y: r.slice(1, 8), accepted: r[8], rejected: r[9], steps: new Float64Array(0) };
    if (steps) out.steps = new Float64Array(this.x.memory.buffer, this.x.engine_samples_ptr(), this.x.engine_samples_len()).slice();
    return out;
  }

  /** replayWithSamples(plan, world, replayOptions(missionById(missionId)?.def ?? null), perStep). */
  replay(plan: MissionPlan, missionId: string, perStep = 12): CoreReplay {
    const input = new TextEncoder().encode(`${missionId}\n${perStep}\n${encodePlan(plan)}`);
    const p = this.put(input);
    const code = this.x.engine_replay(p, input.length);
    this.x.dealloc(p, input.length);
    const rep = this.report();
    if (code !== 0) throw new Error(`core engine: plan did not decode: ${rep}`);
    const [outcome, digest, steps, finalT, finalState, ...reason] = rep.split('\n');
    const n = this.x.engine_samples_len();
    // Copy out: the view is invalidated by the next call (or memory growth).
    const samples = new Float64Array(this.x.memory.buffer, this.x.engine_samples_ptr(), n).slice();
    return {
      outcome,
      digest,
      steps: Number(steps),
      finalT: fromHex(finalT),
      finalState: finalState ? finalState.split(',').map(fromHex) : [],
      reason: reason.join('\n'),
      samples,
    };
  }
}

/**
 * The first difference between two values (null if none): numbers by bits
 * (Object.is, so -0 and NaN count), arrays and typed arrays element by
 * element, objects key by key with undefined-valued keys treated as absent.
 */
export function firstDifference(a: unknown, b: unknown, path = ''): string | null {
  if (typeof a === 'number' || typeof b === 'number') {
    return Object.is(a, b) ? null : `${path || 'value'}: core ${String(b)}, TypeScript ${String(a)}`;
  }
  if (a === b) return null;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return `${path || 'value'}: core ${JSON.stringify(b)}, TypeScript ${JSON.stringify(a)}`;
  if (ArrayBuffer.isView(a) || ArrayBuffer.isView(b) || Array.isArray(a) || Array.isArray(b)) {
    const x = a as ArrayLike<unknown>;
    const y = b as ArrayLike<unknown>;
    if (Array.isArray(a) !== Array.isArray(b) || x.length !== y.length) return `${path}: length ${y.length}, TypeScript ${x.length}`;
    for (let i = 0; i < x.length; i++) {
      const d = firstDifference(x[i], y[i], `${path}[${i}]`);
      if (d) return d;
    }
    return null;
  }
  const ra = a as Record<string, unknown>;
  const rb = b as Record<string, unknown>;
  const keys = new Set([...Object.keys(ra), ...Object.keys(rb)]);
  for (const k of keys) {
    if (ra[k] === undefined && rb[k] === undefined) continue;
    if (!(k in rb) || rb[k] === undefined) return `${path}.${k}: missing in the core's result`;
    if (!(k in ra) || ra[k] === undefined) return `${path}.${k}: only in the core's result`;
    const d = firstDifference(ra[k], rb[k], `${path}.${k}`);
    if (d) return d;
  }
  return null;
}

/** Compare the core's full replay with the TypeScript's: ReplayResult, Evaluation, every sample's bits. */
export function compareFull(ts: { result: ReplayResult; evaluation: Evaluation | null; samples: Float64Array }, core: CoreFullReplay): string | null {
  const a = new Uint32Array(ts.samples.buffer, ts.samples.byteOffset, ts.samples.length * 2);
  const b = new Uint32Array(core.samples.buffer, core.samples.byteOffset, core.samples.length * 2);
  if (a.length !== b.length) return `${core.samples.length} sample values, TypeScript ${ts.samples.length}`;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return `sample value ${i >> 1} differs (${core.samples[i >> 1]} vs TypeScript ${ts.samples[i >> 1]})`;
  return firstDifference(ts.result, core.result, 'result') ?? firstDifference(ts.evaluation, core.evaluation, 'evaluation');
}

/**
 * Compare a core replay with the TypeScript's (digest, outcome, steps, final
 * time and state, every sample bit for bit). Returns null when identical, or
 * the first difference.
 */
export function compareReplays(
  ts: { result: { outcome: string; digest: string; steps: number; finalT: number; finalState: readonly number[] }; samples: Float64Array },
  core: CoreReplay,
): string | null {
  const r = ts.result;
  if (r.outcome !== core.outcome) return `outcome ${core.outcome}, TypeScript ${r.outcome}`;
  if (r.digest !== core.digest) return `digest ${core.digest}, TypeScript ${r.digest}`;
  if (r.steps !== core.steps) return `steps ${core.steps}, TypeScript ${r.steps}`;
  if (!Object.is(r.finalT, core.finalT)) return `final t ${core.finalT}, TypeScript ${r.finalT}`;
  if (r.finalState.length !== core.finalState.length) return `final state length ${core.finalState.length}, TypeScript ${r.finalState.length}`;
  for (let i = 0; i < r.finalState.length; i++) if (!Object.is(r.finalState[i], core.finalState[i])) return `final state [${i}] ${core.finalState[i]}, TypeScript ${r.finalState[i]}`;
  const a = new Uint32Array(ts.samples.buffer, ts.samples.byteOffset, ts.samples.length * 2);
  const b = new Uint32Array(core.samples.buffer, core.samples.byteOffset, core.samples.length * 2);
  if (a.length !== b.length) return `${core.samples.length} sample values, TypeScript ${ts.samples.length}`;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return `sample value ${i >> 1} differs (${core.samples[i >> 1]} vs TypeScript ${ts.samples[i >> 1]})`;
  return null;
}
