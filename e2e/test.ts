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
 * errors" checks. WebKit reports it as a JavaScript-source error, so Playwright delivers it as a 'pageerror'
 * (its message cut to "ttp://localhost:4173/<uuid> due to access control checks." by the name: message split),
 * and sometimes as a 'console' error: both are filtered. Matched narrowly: a same-origin, bare-UUID path ending
 * in exactly this wording.
 */
const WEBKIT_BLOB_NOISE = /localhost:\d+\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12} due to access control checks\.$/;

/**
 * Hide WebKit's blob noise from every 'console' and 'pageerror' listener on every page of this worker, the
 * `page` fixture's and pages a spec opens itself (browser.newContext().newPage()): patched once on the shared
 * Page prototype, so listeners registered anywhere (module-level arrays included) see the same filtered stream.
 */
function filterWebkitBlobNoise(proto: any): void {
  if (proto.__senditBlobFilter) return;
  proto.__senditBlobFilter = true;
  const wrapped = { console: new WeakMap<object, (...a: never[]) => unknown>(), pageerror: new WeakMap<object, (...a: never[]) => unknown>() };
  const wrap = (event: string, fn: (...a: any[]) => unknown) => {
    if (event !== 'console' && event !== 'pageerror') return fn;
    let g = wrapped[event].get(fn);
    if (!g) {
      g = event === 'console'
        ? (m: ConsoleMessage) => (m.type() === 'error' && WEBKIT_BLOB_NOISE.test(m.text()) ? undefined : fn(m))
        : (e: Error) => (WEBKIT_BLOB_NOISE.test(e?.message ?? '') ? undefined : fn(e));
      wrapped[event].set(fn, g);
    }
    return g;
  };
  for (const name of ['on', 'addListener', 'once', 'prependListener', 'off', 'removeListener'] as const) {
    const orig = proto[name];
    if (typeof orig !== 'function') continue;
    proto[name] = function (this: unknown, event: string, fn: (...a: any[]) => unknown) {
      return orig.call(this, event, typeof fn === 'function' ? wrap(event, fn) : fn);
    };
  }
}

export const test = base.extend<{ coreHealthy: void; storedMissions: void }, { webkitBlobFilter: void }>({
  // The app asks for stored missions at startup (src/app/stored-missions.ts); the preview server has no API, so
  // answer an empty list (a 404 would log a console error). A test's own route for the API is registered later
  // and wins (e2e/leaderboard.e2e.ts serves the real handler).
  storedMissions: [
    async ({ page }, use) => {
      await page.route('**/api/leaderboard/stored-missions', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{"physics":{"model":0,"data":""},"missions":[]}' }));
      await use();
    },
    { auto: true },
  ],
  webkitBlobFilter: [
    async ({ browser, browserName }, use) => {
      if (browserName === 'webkit') {
        const ctx = await browser.newContext();
        filterWebkitBlobNoise(Object.getPrototypeOf(await ctx.newPage()));
        await ctx.close();
      }
      await use();
    },
    { scope: 'worker', auto: true },
  ],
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
