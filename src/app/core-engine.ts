/**
 * The Rust core (core/, built to WebAssembly): the game's only physics
 * engine. The scoring replay with trajectory samples and the mission's
 * evaluation, the planner's propagations and the ephemeris chunks, bit for bit
 * what the retired TypeScript physics computed (core/README.md has the proof
 * and the rules that keep it). No DOM: runs in a worker, a page or Node.
 *
 * The page fetches and compiles the module once (core-module.ts) and posts the
 * compiled WebAssembly.Module to each worker. The wasm file is
 * built by core/scripts/build-web.sh into public/core/ (not checked in) and
 * emitted content-hashed by the build (vite.config.ts).
 *
 * Memory protocol (core/src/wasm.rs): alloc, copy bytes in, call with
 * (pointer, length), read results from exported buffers, dealloc.
 */
import { guardTraps, type CoreTrap } from './core-trap';
import type { RoughPreview } from './rough-preview';
import { TRACKING } from './tracking';
import { encodePlan, type Evaluation, type MissionDefinition, type MissionPlan, type Objective, type ReplayResult } from './mission-layer';

export interface CoreReplay {
  outcome: string;
  digest: string;
  steps: number;
  finalT: number;
  finalState: number[];
  reason: string;
  /** REPLAY_SAMPLE_STRIDE numbers per sample (t, position, velocity, mass). */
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
  engine_add_checkpoints(ptr: number, len: number): number;
  engine_propagate(y0: number, t0: number, t1: number, rtol: number, dry: number, burns: number, nb: number, record: number, denseFrom: number, denseAt: number, nAt: number): number;
  engine_result_ptr(): number;
  engine_preview_begin(p: number, l: number): number;
  engine_preview_step(maxSteps: number): number;
  engine_preview_swap(): void;
  engine_set_exact(from: number): void;
  engine_set_rough(degree: number, rtol: number): void;
  engine_set_tracking(p: number, n: number): void;
  engine_marks_ptr(): number;
  engine_marks_len(): number;
  engine_relative(body: number, t0: number, t1: number, max: number): number;
  engine_relative_ptr(): number;
  engine_ahead(p: number, n: number): number;
  determinism(): number;
  determinism_ptr(): number;
}

/** A burn for CoreEngine.propagate (physics/types.ts Burn). */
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

/** The core's full replay: the result, the mission's evaluation and the samples. */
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
  // The reviver takes several times longer than the parsing, and a flight rarely has a number it is for.
  const revive = (_k: string, v: unknown) => (typeof v === 'string' && v.charCodeAt(0) === 0 ? Number(v.slice(1)) : v);
  const o = JSON.parse(json, json.includes('"\\u0000') ? revive : undefined) as {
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

/**
 * Which points of a flight are kept to draw it (core/src/mission/sampling.rs): so many per integrator step, or one wherever the pull on
 * the craft has turned by `turn` (rad) and no farther apart than the cubic between them holds; past `cap` samples the turn is doubled.
 */
export type Sampling = number | { readonly turn: number; readonly cap: number };
/**
 * How the drawn flights are sampled. The page's interpolation needs no more in a low orbit (trajectory.ts stateAt); this many a revolution
 * keep the line round where it is not smoothed (smooth-path.ts).
 */
export const DRAWN_SAMPLING: Sampling = { turn: 0.06, cap: 15_000 };
const samplingText = (x: Sampling): string => (typeof x === 'number' ? `${x}` : `turn ${x.turn} ${x.cap}`);
/** Steps between two of `stepMarks` (engine.rs MARK). */
export const STEP_MARK = 16;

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
  private x!: Exports;
  private trap: CoreTrap | null = null;
  private recovering: Promise<void> | null = null;
  /** The later checkpoints, once given (addCheckpoints). */
  private later: Uint8Array | null = null;
  /** What a new instance is told again (recover). */
  private settings = { exactFrom: null as number | null, rough: null as RoughPreview | null, tracking: null as readonly number[] | null };

  private constructor(private readonly module: WebAssembly.Module, private readonly checkpoints: Uint8Array | null, private readonly missionData: string | null) {}

  /** The trap that ended this engine's instance (core-trap.ts); every call throws it until `recover`. */
  get trapped(): CoreTrap | null {
    return this.trap;
  }

  /**
   * After a trap: a new instance, with the settings of the old one. Its chunks (rebuilt when needed, bit for bit), the
   * snapshots and samples of its latest flight and its drag preview are gone. Nothing to do without a trap.
   */
  recover(): Promise<void> {
    if (!this.trap) return Promise.resolve();
    this.recovering ??= this.start().then(() => {
      this.trap = null;
      this.setExactFrom(this.settings.exactFrom);
      this.setRough(this.settings.rough);
      this.setTracking(this.settings.tracking);
    }).finally(() => { this.recovering = null; });
    return this.recovering;
  }

  private async start(): Promise<void> {
    // env.on_step is only used by the core's benchmark; the engine never calls it.
    const instance = await WebAssembly.instantiate(this.module, { env: { on_step: () => 1 } });
    const x = guardTraps(instance.exports as unknown as Exports, (e) => {
      this.trap = e;
      // The instance goes, with its memory (up to 4 GB): what is called before there is a new one gets the same trap.
      this.x = new Proxy({} as Exports, { get: () => () => { throw e; } });
    });
    this.x = x;
    if (this.checkpoints) this.addFile('checkpoints-1950-2100.bin', this.checkpoints);
    if (this.missionData !== null) this.addFile('mission-data.json', new TextEncoder().encode(this.missionData));
    if (this.x.engine_new() !== 0) throw new Error(`core engine: ${this.report()}`);
    if (this.later) this.giveLater(this.later);
  }

  private giveLater(b: Uint8Array): void {
    const p = this.put(b);
    const code = this.x.engine_add_checkpoints(p, b.length);
    this.x.dealloc(p, b.length);
    if (code !== 0) throw new Error(`core engine: ${this.report()}`);
  }

  /** Whether it has the checkpoints from 2100 on. */
  get hasLater(): boolean {
    return this.later !== null;
  }

  /** The bytes of the later checkpoint asset: chunks from 2100 on are then built from the nearest of its checkpoints too. */
  addCheckpoints(b: Uint8Array): void {
    this.giveLater(b);
    this.later = b;
  }

  /** The canonical determinism scenario (src/fixtures/determinism.ts) flown in the core: the final [x, y, z, vx, vy, vz, mass]. */
  determinism(): Float64Array {
    if (this.x.determinism() !== 0) throw new Error(`core determinism: ${this.report()}`);
    return new Float64Array(this.x.memory.buffer, this.x.determinism_ptr() >>> 0, 7).slice();
  }

  /**
   * An engine instance over the core's built-in world. `checkpoints`: the
   * checkpoint asset's bytes (chunks are then built from the nearest
   * checkpoint); chunks can also be handed in. `missionData`: another release's
   * core/data/mission-data.json, for the checks against its frozen answers.
   */
  static async create(module: WebAssembly.Module, checkpoints: Uint8Array | null, missionData: string | null = null): Promise<CoreEngine> {
    const e = new CoreEngine(module, checkpoints, missionData);
    await e.start();
    return e;
  }

  /** (`>>> 0` here and below: an address in the upper half of 4 GB, which a flight of centuries reaches, comes out of the core negative.) */
  private put(b: Uint8Array): number {
    const p = this.x.alloc(b.length) >>> 0;
    new Uint8Array(this.x.memory.buffer, p, b.length).set(b);
    return p;
  }

  private report(): string {
    return new TextDecoder().decode(new Uint8Array(this.x.memory.buffer, this.x.report_ptr() >>> 0, this.x.report_len()));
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

  /** Install chunk k (coefficients another core instance built; bit-identical). */
  addChunk(k: number, coeffs: Float64Array): void {
    if (this.has(k)) return;
    const b = new Uint8Array(coeffs.buffer, coeffs.byteOffset, coeffs.byteLength);
    const p = this.put(b);
    this.x.engine_add_chunk(k, p, b.length);
    this.x.dealloc(p, b.length);
  }

  /**
   * The full replay: the scoring replay of `plan` with the options of mission
   * `missionId` (a campaign mission's; the sandbox's spheres for any other id;
   * none for "-"), the samples `sampling` keeps, and the mission's
   * evaluation. `def` must be missionById(missionId)?.def ?? null (its
   * objectives name the goals).
   */
  replayFull(plan: MissionPlan, missionId: string, def: MissionDefinition | null, sampling: Sampling = 12): CoreFullReplay {
    const input = new TextEncoder().encode(`${missionId}\n${samplingText(sampling)}\n${encodePlan(plan)}`);
    const p = this.put(input);
    const code = this.x.engine_replay_full(p, input.length);
    this.x.dealloc(p, input.length);
    const rep = this.report();
    if (code !== 0) throw new Error(`core engine: plan did not decode: ${rep}`);
    const samples = new Float64Array(this.x.memory.buffer, this.x.engine_samples_ptr() >>> 0, this.x.engine_samples_len()).slice();
    return { ...decodeCoreJson(rep, def), samples };
  }

  /** When every STEP_MARK-th integrator step of the latest replayFull ended (absolute s). */
  stepMarks(): Float64Array {
    return new Float64Array(this.x.memory.buffer, this.x.engine_marks_ptr() >>> 0, this.x.engine_marks_len()).slice();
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
    return n ? new Float64Array(this.x.memory.buffer, this.x.engine_chunk_ptr(k) >>> 0, n).slice() : null;
  }

  /** Drop chunk k (it rebuilds bit-identically from its checkpoint). */
  evict(k: number): boolean {
    return this.x.engine_evict(k) !== 0;
  }

  /**
   * A spacecraft propagation (core/src/spacecraft.rs propagate) from y0 at t0 to t1 with `burns`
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
    const r = new Float64Array(this.x.memory.buffer, this.x.engine_result_ptr() >>> 0, 10);
    const out = { error: null, t: r[0], y: r.slice(1, 8), accepted: r[8], rejected: r[9], steps: new Float64Array(0) };
    if (steps) out.steps = new Float64Array(this.x.memory.buffer, this.x.engine_samples_ptr() >>> 0, this.x.engine_samples_len()).slice();
    return out;
  }

  /**
   * Start a drag preview of `plan` (an edit of burn `burn`): the flight resumed from the last state the
   * latest replayFull passed through while coasting before that burn's start (in its plan and in this one),
   * so only valid when everything else before the burn is what that replay flew. Returns the time it resumes
   * from (absolute s), or null when there is no such state (the caller replays in full instead).
   */
  previewBegin(plan: MissionPlan, burn: number, sampling: Sampling = 12): number | null {
    const input = new TextEncoder().encode(`${samplingText(sampling)}\n${burn}\n${encodePlan(plan)}`);
    const p = this.put(input);
    const code = this.x.engine_preview_begin(p, input.length);
    this.x.dealloc(p, input.length);
    if (code !== 0) return null;
    return new Float64Array(this.x.memory.buffer, this.x.engine_result_ptr() >>> 0, 1)[0];
  }

  /** Later drag previews of plans of physics model 6 fly this much of the Moon's field and tolerance (rough-preview.ts; the page's default is degree 20). Null: as the replay flies, which an engine starts with. */
  setRough(r: RoughPreview | null): void {
    this.settings.rough = r;
    this.x.engine_set_rough(r?.degree ?? 0, r?.rtol ?? 0);
  }

  /**
   * Fly the preview up to `maxSteps` integrator steps. The new samples (REPLAY_SAMPLE_STRIDE numbers each,
   * after the previous ones), the time reached and whether the flight's end is reached; null when there is
   * no preview. Throws on a propagation error. Slices take exactly the steps of one run (core/tests/resume.rs).
   */
  previewStep(maxSteps: number): { samples: Float64Array; t: number; done: boolean } | null {
    const code = this.x.engine_preview_step(maxSteps);
    if (code === 2) return null;
    if (code === 3) throw new Error(`core engine: preview: ${this.report()}`);
    const samples = new Float64Array(this.x.memory.buffer, this.x.engine_samples_ptr() >>> 0, this.x.engine_samples_len()).slice();
    const t = new Float64Array(this.x.memory.buffer, this.x.engine_result_ptr() >>> 0, 1)[0];
    return { samples, t, done: code === 1 };
  }

  /** Set the preview in progress aside, and go on with the one set aside before, if any. Each flies as it does alone. */
  previewSwap(): void {
    this.x.engine_preview_swap();
  }

  /**
   * Reference tooling and tests only (test/helpers/dispersion-repair.ts): true makes replay and replayFull fly every
   * burn exactly as commanded, without its execution error (core/src/mission/dispersion.rs). What the game scores
   * is what the verifier flies: always with the errors.
   */
  setExact(on: boolean): void {
    this.setExactFrom(on ? 0 : null);
  }

  /**
   * Reference tooling and tests only: replays and drag previews fly the burns from index `k` on exactly as commanded,
   * the ones before with their execution errors; null: every burn as its plan says. (The game needs none of this: a
   * burn that has not fired has no seed, and flies as commanded.)
   */
  setExactFrom(k: number | null): void {
    this.settings.exactFrom = k;
    this.x.engine_set_exact(k ?? -1);
  }

  /**
   * Display and planning aids only (issue #206): later replays, drag previews and cone flights fly the burns already
   * flown with the errors tracking makes out at `levels` (tracking.ts; by burn index, KNOWN: the actual one) instead of
   * their actual ones. Null (the default): the actual errors, as the scoring replay and the verifier always fly.
   */
  setTracking(levels: readonly number[] | null): void {
    this.settings.tracking = levels;
    const input = new TextEncoder().encode(levels ? `${TRACKING.step}\n${levels.join(',')}` : '');
    const p = this.put(input);
    this.x.engine_set_tracking(p, input.length);
    this.x.dealloc(p, input.length);
  }

  /** The latest flight's samples in [t0, t1] relative to body `body` (display only), at most `max`: t, position, velocity each. */
  relative(body: number, t0: number, t1: number, max: number): Float64Array {
    const n = this.x.engine_relative(body, t0, t1, max);
    return new Float64Array(this.x.memory.buffer, this.x.engine_relative_ptr() >>> 0, 7 * n).slice();
  }

  /**
   * One flight of what is ahead of now (display only): `plan` (the plan of the latest replayFull)
   * flown from that replay's last coasting state before burn `from`, up to `tStop` (absolute s) or `maxSteps`
   * steps. Burns before `from` keep their errors (setTracking); `from` and every later burn take theirs from run `run` of
   * the error band's `runs`-run design (core/src/mission/dispersion.rs sample_draws; run >= runs: no errors), a flown one
   * around its estimate and only as wide as tracking leaves it.
   * Samples (REPLAY_SAMPLE_STRIDE numbers each), or null when it cannot be flown. With 8 runs and tStop at the next
   * burn's start it is burn `from`'s own error box (its 8 corners, then its center).
   */
  cone(plan: MissionPlan, from: number, run: number, tStop: number, maxSteps: number, perStep = 1, runs = 8): Float64Array | null {
    const input = new TextEncoder().encode(`${perStep}\n${from}\n${run}\n${runs}\n${tStop}\n${maxSteps}\n${encodePlan(plan)}`);
    const p = this.put(input);
    const code = this.x.engine_ahead(p, input.length);
    this.x.dealloc(p, input.length);
    if (code !== 0) return null;
    return new Float64Array(this.x.memory.buffer, this.x.engine_samples_ptr() >>> 0, this.x.engine_samples_len()).slice();
  }

  /** The flight with no burn from `from` on (cone's other arguments): where the craft goes if nothing more is done. */
  coast(plan: MissionPlan, from: number, tStop: number, maxSteps: number, perStep = 1): Float64Array | null {
    return this.cone(plan, from, 0, tStop, maxSteps, perStep, 0);
  }

  /** The scoring replay with samples, as replayFull without the evaluation. */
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
    const samples = new Float64Array(this.x.memory.buffer, this.x.engine_samples_ptr() >>> 0, n).slice();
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
