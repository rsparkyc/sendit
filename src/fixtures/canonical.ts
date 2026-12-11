/**
 * A bit-exact, key-order-free text of a value (shared by core/ts/frozen.ts and the
 * check page's core worker): numbers as their float64 bit pattern (so -0, NaN and
 * every last bit count), Float64Arrays element by element, object keys sorted,
 * undefined fields dropped. Hashed with SHA-256 to pin a replay's full result.
 */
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

/** SHA-256 (hex) of canonical(v), with WebCrypto (browsers, workers, Node 20+). */
export async function canonicalDigest(v: unknown): Promise<string> {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical(v)));
  return Array.from(new Uint8Array(h), (b) => b.toString(16).padStart(2, '0')).join('');
}
