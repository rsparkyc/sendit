import { expect, it } from 'vitest';

/** A call of the browser's confirm, alert or prompt, bare or on the window; not a method or a word that ends the same. */
const NATIVE = /(?<![\w$.])(?:(?:window|globalThis|self)\s*\??\.\s*)?(?:confirm|alert|prompt)\s*(?:\?\.\s*)?\(/;
const SOURCES = import.meta.glob(['../**/*.ts', '!../**/*.test.ts', '../../index.html', '../../check.html', '../../controls.html'], { eager: true, query: '?raw', import: 'default' }) as Record<string, string>;

it('no native dialog in the app: ask in a modal instead (ask-dialog.ts)', () => {
  expect(Object.keys(SOURCES)).toEqual(expect.arrayContaining(['./editor-ui.ts', '../../index.html']));
  const found = Object.entries(SOURCES).flatMap(([f, text]) => text.split('\n').flatMap((line, i) => (NATIVE.test(line) ? [`${f}:${i + 1}: ${line.trim()}`] : [])));
  expect(found).toEqual([]);
});

it('the check sees the calls it is there for', () => {
  for (const s of ["if (!confirm('Sure?')) return;", "window.alert('x')", "prompt('Share link', url);", 'globalThis.confirm(q)']) expect(NATIVE.test(s), s).toBe(true);
  for (const s of ['v.confirming', 'this.confirm(x)', 'askConfirm(x)', "'a canceled prompt), and'"]) expect(NATIVE.test(s), s).toBe(false);
});
