/**
 * What happens when the Rust core traps (a panic, WebAssembly out of memory, its stack overflowed): the instance is of no
 * use any more, since a panic unwinds nothing (what the call had borrowed stays borrowed, and every later call panics
 * too, #331). Only that instance is lost: the module and the checkpoint asset are still there, so its owner makes a new
 * one (CoreEngine.recover, installAscentCore), the job that trapped fails with a CoreTrap, and the next one flies.
 */
export class CoreTrap extends Error {}

interface PanicExports {
  memory: WebAssembly.Memory;
  panic_ptr(): number;
  panic_len(): number;
}

/** What the core said as it panicked (core/src/wasm.rs keep_panic_message), or what the browser says of the trap. */
function reason(x: PanicExports, e: unknown): string {
  const seen = e instanceof Error ? e.message : String(e);
  try {
    const n = x.panic_len();
    if (n > 0) return new TextDecoder().decode(new Uint8Array(x.memory.buffer, x.panic_ptr() >>> 0, n)).replace(/\s+/g, ' ');
  } catch { /* the browser's words then */ }
  return seen;
}

/**
 * An instance's exports, each of whose calls reports a trap to `trapped` and throws it as a CoreTrap. Nothing else
 * comes out of a call: the core returns its own errors.
 */
export function guardTraps<T extends object>(exports: T, trapped: (e: CoreTrap) => void): T {
  (exports as unknown as PanicExports).panic_len(); // from now on it keeps what it says
  const out: Record<string, unknown> = {};
  for (const [name, f] of Object.entries(exports)) {
    out[name] = typeof f !== 'function' ? f : (...a: unknown[]): unknown => {
      try {
        return (f as (...a: unknown[]) => unknown)(...a);
      } catch (e) {
        const trap = new CoreTrap(`the physics engine (Rust core) stopped: ${reason(exports as unknown as PanicExports, e)}`);
        trapped(trap);
        throw trap;
      }
    };
  }
  return out as T;
}
