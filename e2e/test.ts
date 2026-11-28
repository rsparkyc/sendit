/**
 * Playwright's `test` with one automatic check: every spec runs the production build, whose Rust core flag
 * defaults to 'shadow' (src/app/core-flag.ts), so after each test the page's core comparisons must show no
 * mismatch and no core error (a test that breaks the core on purpose adds the annotation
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
      let c: { mode: string; compared: number; mismatches: number; errors: number; last: string | null } | null = null;
      try {
        c = await page.evaluate(() => {
          const s = (window as { sendit?: { coreStats?: { mode: string; compared: number; mismatches: number; errors: number; last: string | null } } }).sendit?.coreStats;
          return s ? { mode: s.mode, compared: s.compared, mismatches: s.mismatches, errors: s.errors, last: s.last } : null;
        });
      } catch {
        return; // the page navigated away or crashed; the test itself reports that
      }
      if (c?.mode !== 'shadow') return;
      expect({ mismatches: c.mismatches, errors: c.errors }, `Rust core shadow comparison (${c.compared} compared): ${c.last ?? ''}`).toEqual({ mismatches: 0, errors: 0 });
    },
    { auto: true },
  ],
});
