/**
 * The analytic ascent model in the Rust core (core/src/mission/ascent.rs, the
 * scored ascent): the wasm export `ascent` (core/src/wasm.rs) alone, for the
 * editor's ascent preview (mission-layer planAscent / ascentFor), the launch
 * charts (ascent-worker.ts) and tests. Pure: no engine, world or ephemeris, so
 * an instance is cheap and synchronous to call once made.
 *
 * One instance per thread, made from the module the page compiles once
 * (core-module.ts) and installed here (installAscentCore). Until then
 * ascentCore() is null and the callers show no ascent (the preview appears
 * when the core arrives: onAscentCore).
 *
 * Input: float64s (bits as given, no decimal round trip). Output: JSON as
 * core/src/mission/wire.rs writes it (shortest round-trip numbers, non-finite
 * ones as "\u0000NaN" strings), parsed back bit for bit.
 */
import type { AscentBody, AscentGeometry, AscentResult, AscentTarget, DirectAscentResult, DirectTarget } from '../mission/ascent';
import type { Stage } from '../mission/plan';

interface Exports {
  memory: WebAssembly.Memory;
  alloc(n: number): number;
  dealloc(p: number, n: number): void;
  report_ptr(): number;
  report_len(): number;
  ascent(p: number, n: number): number;
}

const flag = (b: boolean | undefined): number => (b === undefined ? 0 : b ? 2 : 1);

export class CoreAscent {
  private constructor(private readonly x: Exports) {}

  static async create(module: WebAssembly.Module): Promise<CoreAscent> {
    // env.on_step is only used by the core's benchmark.
    const instance = await WebAssembly.instantiate(module, { env: { on_step: () => 1 } });
    return new CoreAscent(instance.exports as unknown as Exports);
  }

  private call(mode: number, stages: readonly Stage[], gm: number, radius: number, x1: number, x2: number, geom: AscentGeometry, body: AscentBody): unknown {
    const v: number[] = [mode, body.id === 'moon' ? 1 : 0, gm, radius, x1, x2, geom.alongTrack, geom.crossTrack, stages.length];
    for (const s of stages) {
      v.push(s.wetMass, s.dryMass, s.engines.length);
      for (const e of s.engines) v.push(e.thrust, e.isp, flag(e.restartable), flag(e.throttleable));
    }
    const bytes = v.length * 8;
    const p = this.x.alloc(bytes);
    new Float64Array(this.x.memory.buffer, p, v.length).set(v);
    const code = this.x.ascent(p, v.length);
    this.x.dealloc(p, bytes);
    const text = new TextDecoder().decode(new Uint8Array(this.x.memory.buffer, this.x.report_ptr(), this.x.report_len()));
    if (code !== 0) throw new Error(text);
    return JSON.parse(text, (_k, val: unknown) => (typeof val === 'string' && val.charCodeAt(0) === 0 ? Number(val.slice(1)) : val));
  }

  /** computeAscent: the ascent to a circular parking orbit (throws what the model throws). */
  parking(stages: readonly Stage[], target: AscentTarget, geom: AscentGeometry, body: AscentBody): AscentResult {
    return this.call(0, stages, target.gm, target.radius, target.altitudeM, 0, geom, body) as AscentResult;
  }

  /** computeDirectAscent: direct injection to a C3 at an altitude. */
  direct(stages: readonly Stage[], target: DirectTarget, geom: AscentGeometry, body: AscentBody): DirectAscentResult {
    return this.call(1, stages, target.gm, target.radius, target.c3, target.injectionAltitudeM, geom, body) as DirectAscentResult;
  }
}

let installed: CoreAscent | null = null;
let pending: Promise<CoreAscent> | null = null;
const listeners: (() => void)[] = [];

/** This thread's ascent core, or null until installAscentCore has finished. */
export function ascentCore(): CoreAscent | null {
  return installed;
}

/** Make this thread's ascent core from the compiled module (once; later calls return the first). */
export function installAscentCore(module: WebAssembly.Module): Promise<CoreAscent> {
  pending ??= CoreAscent.create(module).then((c) => {
    installed = c;
    for (const f of listeners.splice(0)) f();
    return c;
  });
  return pending;
}

/** Call `f` once the ascent core is installed (now if it already is). */
export function onAscentCore(f: () => void): void {
  if (installed) f();
  else listeners.push(f);
}

function need(): CoreAscent {
  if (!installed) throw new Error('the ascent core is not installed (installAscentCore)');
  return installed;
}

/** The core's computeAscent (throws without an installed core). */
export function computeAscent(stages: readonly Stage[], target: AscentTarget, geom: AscentGeometry, body: AscentBody): AscentResult {
  return need().parking(stages, target, geom, body);
}

/** The core's computeDirectAscent (throws without an installed core). */
export function computeDirectAscent(stages: readonly Stage[], target: DirectTarget, geom: AscentGeometry, body: AscentBody): DirectAscentResult {
  return need().direct(stages, target, geom, body);
}
