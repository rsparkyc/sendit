/**
 * The core's leaderboard verifier in-process, through its WebAssembly module's
 * existing exports (wasm.rs verifier_new / verifier_direct, the direct
 * protocol of core/src/mission/direct.rs, the same code as the native Lambda's).
 * Used by the rule parity tests (conformance-parity.vec.ts, stand-in-verifier.vec.ts, #57).
 */
import { readFileSync } from 'node:fs';

export const CHECKPOINTS = new URL('../../src/data/checkpoints-1950-2100.bin', import.meta.url).pathname;

/** One verifier (its own module instance). `missionData`: a replacement core/data/mission-data.json, or null for the built-in one. */
export async function wasmVerifier(wasm: string, missionData: string | null = null): Promise<(req: unknown) => Record<string, unknown>> {
  const { instance } = await WebAssembly.instantiate(readFileSync(wasm), { env: { on_step: () => 1 } });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const x = instance.exports as any;
  const enc = new TextEncoder();
  const put = (b: Uint8Array): [number, number] => {
    const p = x.alloc(b.length);
    new Uint8Array(x.memory.buffer, p, b.length).set(b);
    return [p, b.length];
  };
  const file = (name: string, b: Uint8Array) => {
    const [np, nl] = put(enc.encode(name));
    const [p, l] = put(b);
    x.add_file(np, nl, p, l);
    x.dealloc(np, nl);
    x.dealloc(p, l);
  };
  file('checkpoints-1950-2100.bin', readFileSync(CHECKPOINTS));
  if (missionData !== null) file('mission-data.json', enc.encode(missionData));
  x.verifier_new();
  return (req) => {
    const [p, l] = put(enc.encode(typeof req === 'string' ? req : JSON.stringify(req)));
    x.verifier_direct(p, l);
    x.dealloc(p, l);
    return JSON.parse(new TextDecoder().decode(new Uint8Array(x.memory.buffer, x.report_ptr(), x.report_len())));
  };
}
