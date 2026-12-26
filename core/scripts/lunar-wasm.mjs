// Issue #281: the cost of a finer lunar field in WebAssembly (V8), on a module built with --features lab:
//   node core/scripts/lunar-wasm.mjs <module.wasm> <coefficients.txt> 'today;50@1e-12,0.25'
import { readFileSync } from 'node:fs';
const [wasm, coefficients, configs] = process.argv.slice(2);
const { instance } = await WebAssembly.instantiate(readFileSync(wasm), { env: { on_step: () => 1, lab_now: () => performance.now() / 1e3 } });
const X = instance.exports;
const put = (b) => { const p = X.alloc(b.length); new Uint8Array(X.memory.buffer, p, b.length).set(b); return p; };
const add = (name, b) => { const n = new TextEncoder().encode(name); X.add_file(put(n), n.length, put(b), b.length); };
add('checkpoints-1950-2100.bin', readFileSync(new URL('../../src/data/checkpoints-1950-2100.bin', import.meta.url)));
add('coefficients', readFileSync(coefficients));
console.log('config alt_km rtol steps us/step (median of 5) ms for 1 day digest');
for (const q of configs.split(';')) for (const [alt, days] of [[30, 5], [100, 5], [200, 5], [1000, 10], [10000, 100]]) {
  const v = [];
  let n = 0;
  for (let i = 0; i < 6; i++) {
    const t = new TextEncoder().encode(`${q} ${alt} 1e-10 ${days} 100000`);
    n = X.lab_replay(put(t), t.length);
    if (i) v.push((X.lab_seconds() * 1e6) / n);
  }
  v.sort((a, b) => a - b);
  console.log(q, alt, '1e-10', n, v[2].toFixed(1), ((v[2] * n) / days / 1e3).toFixed(1), new TextDecoder().decode(new Uint8Array(X.memory.buffer, X.report_ptr(), X.report_len())));
}
