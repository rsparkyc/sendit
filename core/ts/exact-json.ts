/** JSON with every number in its shortest round-trip form (-0 as "-0"), for the core's data files (gen-data.vec.ts). */
export function exactJson(v: unknown, indent = ''): string {
  const next = indent + ' ';
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new Error(`non-finite number ${v} in data`);
    return Object.is(v, -0) ? '-0' : String(v);
  }
  if (typeof v === 'string' || typeof v === 'boolean' || v === null) return JSON.stringify(v);
  if (Array.isArray(v) || ArrayBuffer.isView(v)) {
    const a = Array.from(v as ArrayLike<unknown>);
    if (a.every((x) => typeof x === 'number')) return `[${a.map((x) => exactJson(x)).join(', ')}]`;
    return `[\n${a.map((x) => next + exactJson(x, next)).join(',\n')}\n${indent}]`;
  }
  if (typeof v === 'object') {
    const e = Object.entries(v as Record<string, unknown>).filter(([, x]) => x !== undefined);
    if (e.length === 0) return '{}';
    return `{\n${e.map(([k, x]) => `${next}${JSON.stringify(k)}: ${exactJson(x, next)}`).join(',\n')}\n${indent}}`;
  }
  throw new Error(`cannot encode ${typeof v}`);
}
