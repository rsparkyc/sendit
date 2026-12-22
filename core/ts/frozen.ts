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
import { canonical } from '../../src/fixtures/canonical';
import { addOnly } from '../../src/fixtures/frozen-add';

export { canonical };

const ENV = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
/** FREEZE=1: (re)write the frozen files instead of checking against them. Only meaningful from a trusted engine. */
export const FREEZE = ENV.FREEZE === '1';
/** FREEZE=add (scripts/add-frozen.sh): write the answers of new missions after the frozen ones, which must all come out as they are. */
export const ADD = ENV.FREEZE === 'add';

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

/** Add the answers of `made` that belong to new missions to the frozen file, or throw and write nothing (src/fixtures/frozen-add.ts). Returns the names added. */
export function addFrozen<T>(name: string, frozen: ReadonlyMap<string, T>, made: ReadonlyMap<string, T>, toFile: (all: ReadonlyMap<string, T>) => unknown): string[] {
  const all = addOnly(`${name}.json`, frozen, made);
  if (all.size > frozen.size) writeFrozen(name, toFile(all));
  return [...all.keys()].slice(frozen.size);
}
