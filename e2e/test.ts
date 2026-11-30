/**
 * Playwright's `test` with one automatic check: every spec runs the production build, whose Rust core flag
 * defaults to 'on' (src/app/core-flag.ts), so after each test the page must show no core error or fallback
 * (and, in a spec that opts into ?core=shadow, no mismatch) (a test that breaks the core on purpose adds the annotation
 * 'core-errors-expected'). Specs import from here instead of '@playwright/test'.
 */
import { test as base, expect } from '@playwright/test';

export * from '@playwright/test';

export const test = base.extend<{ coreParity: void }>({
  coreParity: [
    async ({ page }, use, info) => {
      // Diagnostics: which resources failed (a console "Failed to load resource" names none in WebKit).
      page.on('response', (r) => { if (r.status() >= 400) console.log(`[${info.title}] HTTP ${r.status()} ${r.request().method()} ${r.url()}`); });
      await use();
      if (info.annotations.some((a) => a.type === 'core-errors-expected')) return;
      if (page.isClosed()) return;
      type Stats = { mode: string; compared: number; mismatches: number; errors: number; fallbacks: number; last: string | null };
      let c: Stats | null = null;
      try {
        c = await page.evaluate(() => {
          const s = (window as { sendit?: { coreStats?: Stats } }).sendit?.coreStats;
          return s ? { mode: s.mode, compared: s.compared, mismatches: s.mismatches, errors: s.errors, fallbacks: s.fallbacks, last: s.last } : null;
        });
      } catch {
        return; // the page navigated away or crashed; the test itself reports that
      }
      if (c?.mode === 'on') {
        expect({ errors: c.errors, fallbacks: c.fallbacks }, `Rust core (on): ${c.last ?? ''}`).toEqual({ errors: 0, fallbacks: 0 });
        return;
      }
      if (c?.mode !== 'shadow') return;
      expect({ mismatches: c.mismatches, errors: c.errors }, `Rust core shadow comparison (${c.compared} compared): ${c.last ?? ''}`).toEqual({ mismatches: 0, errors: 0 });
    },
    { auto: true },
  ],
});
