/**
 * Playwright's `test` with one automatic check: every spec runs the production build, whose physics is the
 * Rust core, so after each test the page must show no core error (no core-failure banner, no error counted
 * by the replay client) (a test that breaks the core on purpose adds the annotation 'core-errors-expected').
 * Specs import from here instead of '@playwright/test'.
 */
import { test as base, expect } from '@playwright/test';

export * from '@playwright/test';

export const test = base.extend<{ coreHealthy: void }>({
  coreHealthy: [
    async ({ page }, use, info) => {
      // Diagnostics: which resources failed (a console "Failed to load resource" names none in WebKit).
      page.on('response', (r) => { if (r.status() >= 400) console.log(`[${info.title}] HTTP ${r.status()} ${r.request().method()} ${r.url()}`); });
      await use();
      if (info.annotations.some((a) => a.type === 'core-errors-expected')) return;
      if (page.isClosed()) return;
      type Stats = { errors: number; last: string | null; failure: string | null };
      let c: Stats | null = null;
      try {
        c = await page.evaluate(() => {
          const w = (window as { sendit?: { coreStats?: { errors: number; last: string | null }; coreFailure?: () => string | null } }).sendit;
          return w?.coreStats ? { errors: w.coreStats.errors, last: w.coreStats.last, failure: w.coreFailure?.() ?? null } : null;
        });
      } catch {
        return; // the page navigated away or crashed; the test itself reports that
      }
      if (c) expect({ errors: c.errors, failure: c.failure }, `Rust core: ${c.last ?? ''}`).toEqual({ errors: 0, failure: null });
    },
    { auto: true },
  ],
});
