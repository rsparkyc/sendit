/**
 * Frozen references (core/fixtures/frozen/*.json): what the retired TypeScript
 * physics gave on the end-to-end checks (engine-full, planner, lambda-parity),
 * written once while it existed (FREEZE=1) and checked in, so the core stays
 * pinned to it without the TypeScript.
 *
 * `canonical` is a bit-exact, key-order-free text of a value: numbers as their
 * float64 bit pattern (so -0, NaN and every last bit count), Float64Arrays
 * element by element, object keys sorted, undefined fields dropped.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const ENV = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
/** FREEZE=1: (re)write the frozen files instead of checking against them. Only meaningful from a trusted engine. */
export const FREEZE = ENV.FREEZE === '1';

const view = new DataView(new ArrayBuffer(8));
function bits(x: number): string {
  view.setFloat64(0, x);
  return view.getBigUint64(0).toString(16).padStart(16, '0');
}

export function canonical(v: unknown): string {
  if (v === null) return 'null';
  if (typeof v === 'number') return `#${bits(v)}`;
  if (typeof v === 'string') return JSON.stringify(v);
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (v instanceof Float64Array) return `f[${Array.from(v, bits).join(',')}]`;
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v instanceof Map) return canonical(Object.fromEntries(v));
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(',')}}`;
  }
  throw new Error(`canonical: unsupported ${typeof v}`);
}

export function digest(v: unknown): string {
  return createHash('sha256').update(canonical(v)).digest('hex');
}

const DIR = new URL('../fixtures/frozen/', import.meta.url);

/** The frozen file `name` (core/fixtures/frozen/<name>.json). */
export function readFrozen<T>(name: string): T {
  const p = new URL(`${name}.json`, DIR);
  if (!existsSync(p)) throw new Error(`no frozen reference core/fixtures/frozen/${name}.json`);
  return JSON.parse(readFileSync(p, 'utf8')) as T;
}

export function writeFrozen(name: string, value: unknown): void {
  writeFileSync(new URL(`${name}.json`, DIR), `${JSON.stringify(value, null, 1)}\n`);
}
