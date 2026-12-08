/**
 * Playwright's `test` with one automatic check: every spec runs the production build, whose physics is the
 * Rust core, so after each test the page must show no core error (no core-failure banner, no error counted
 * by the replay client) (a test that breaks the core on purpose adds the annotation 'core-errors-expected').
 * Specs import from here instead of '@playwright/test'.
 */
import { test as base, expect, type ConsoleMessage } from '@playwright/test';

export * from '@playwright/test';

/**
 * WebKit sometimes logs `Cannot load blob:http://localhost:4173/<uuid> due to access control checks.` (#104).
 * The app creates no blob URL on WebKit (body-visuals.ts decodes textures with createImageBitmap(blob));
 * the UUID URL is WebKit's own internal blob URL for reading a Blob, and the message appears when such a
 * read is cut off (a texture fetch aborted, or the page navigated or closed with a decode in flight). The
 * app sees nothing (no exception, no rejection it doesn't handle), so it is noise for the specs' "no console
 * errors" checks. Matched narrowly: a same-origin, bare-UUID path ending in exactly this wording.
 */
const WEBKIT_BLOB_NOISE = /localhost:\d+\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12} due to access control checks\.$/;

export const test = base.extend<{ coreHealthy: void }>({
  // Every spec collects console errors with page.on('console', ...): hide WebKit's blob noise from those listeners.
  page: async ({ page, browserName }, use) => {
    if (browserName === 'webkit') {
      const wrapped = new WeakMap<(...a: unknown[]) => unknown, (m: ConsoleMessage) => unknown>();
      for (const name of ['on', 'addListener', 'once', 'prependListener'] as const) {
        const orig = (page as any)[name].bind(page);
        (page as any)[name] = (event: string, fn: (...a: unknown[]) => unknown) => {
          if (event !== 'console') return orig(event, fn);
          const g = (m: ConsoleMessage) => (m.type() === 'error' && WEBKIT_BLOB_NOISE.test(m.text()) ? undefined : fn(m));
          wrapped.set(fn, g);
          return orig(event, g);
        };
      }
      for (const name of ['off', 'removeListener'] as const) {
        const orig = (page as any)[name].bind(page);
        (page as any)[name] = (event: string, fn: (...a: unknown[]) => unknown) => orig(event, (event === 'console' && wrapped.get(fn)) || fn);
      }
    }
    await use(page);
  },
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
