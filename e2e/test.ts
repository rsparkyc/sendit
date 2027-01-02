/**
 * Playwright's `test` with one automatic check: every spec runs the production build, whose physics is the
 * Rust core, so after each test the page must show no core error (no core-failure banner, no error counted
 * by the replay client) (a test that breaks the core on purpose adds the annotation 'core-errors-expected').
 * Specs import from here instead of '@playwright/test'.
 */
import type { WindowId } from './windows';
import { test as base, expect, type Browser, type BrowserContext, type BrowserContextOptions, type ConsoleMessage } from '@playwright/test';

export * from '@playwright/test';

/**
 * WebKit's console errors for loads it cut off itself because the page was being left (#104):
 *
 *   Fetch API cannot load http://localhost:4173/assets/<file> due to access control checks.
 *   Cannot load blob:http://localhost:4173/<uuid> due to access control checks.
 *
 * Neither is about access control. Measured in Playwright's WebKit 1.65.1 (Linux and macOS) on small test pages
 * and on the built site:
 *  - When a navigation or reload starts, WebKit fires `beforeunload`, then cancels every fetch in flight (the
 *    page's and its workers': each rejects with "Load failed"), then fires `pagehide`. For a fetch it cancels this
 *    way it can log the first message. Leaving the built site within 40 ms of its load event logged it for the
 *    workers' checkpoint fetch in nearly every one of 48 tries; a spec that leaves about a second after the page
 *    went idle can catch the Sun map's fetch (`sun-hi-*.webp`) the same way.
 *  - A Blob is read through an internal blob: URL (the bare UUID). A read that is started once the page is being
 *    left, e.g. createImageBitmap(blob) for a texture whose download had just finished, is refused and logs the
 *    second message: 16 of 16 tries when started from `pagehide`, never for a read already in flight or in a
 *    page that stays.
 * The app does what it can at the source (src/app/page-leaving.ts): from `beforeunload` on it aborts its texture
 * fetches, starts no Blob decode, and no longer takes the cut-off loads for a failure of the Rust core (it used
 * to log "the physics engine did not load: Load failed" and post a core-report from the page being left). What
 * it cannot stop is the message for a fetch inside a worker: by the time the page could tell the worker, WebKit
 * has canceled the fetch, and terminating workers at `beforeunload` would break a page that then stays (a
 * download link, a canceled prompt). So these messages are hidden from the specs' "no console errors" checks.
 *
 * Matched narrowly: only this wording, and only for a URL of the site under test (same origin as the page, where
 * an access-control failure cannot happen, so the message can only mean a canceled load). WebKit reports them
 * as JavaScript-source errors, which Playwright delivers as 'pageerror' with everything up to the first ": "
 * cut off ("Fetch API cannot load http:/" + "/localhost:4173/...", "Cannot load blob:h" + "ttp://localhost:4173/..."),
 * and sometimes as 'console' errors with the whole text: both forms are matched.
 */
const WEBKIT_UNLOAD_NOISE =
  /^(?:(?:Fetch API cannot load|Cannot load) (?:blob:)?http:\/\/localhost:\d+\/\S*|\/localhost:\d+\/\S*|ttp:\/\/localhost:\d+\/\S*) due to access control checks\.$/;

/**
 * Hide WebKit's unload noise from every 'console' and 'pageerror' listener on every page of this worker, the
 * `page` fixture's and pages a spec opens itself (browser.newContext().newPage()): patched once on the shared
 * Page prototype, so listeners registered anywhere (module-level arrays included) see the same filtered stream.
 */
function filterWebkitUnloadNoise(proto: any): void {
  if (proto.__senditUnloadFilter) return;
  proto.__senditUnloadFilter = true;
  const wrapped = { console: new WeakMap<object, (...a: never[]) => unknown>(), pageerror: new WeakMap<object, (...a: never[]) => unknown>() };
  const wrap = (event: string, fn: (...a: any[]) => unknown) => {
    if (event !== 'console' && event !== 'pageerror') return fn;
    let g = wrapped[event].get(fn);
    if (!g) {
      g = event === 'console'
        ? (m: ConsoleMessage) => (m.type() === 'error' && WEBKIT_UNLOAD_NOISE.test(m.text()) ? undefined : fn(m))
        : (e: Error) => (WEBKIT_UNLOAD_NOISE.test(e?.message ?? '') ? undefined : fn(e));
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

/**
 * Turn the orbit lines' traveling glow ("Animate orbits") off, as the user's own choice in the stored view settings, so
 * screenshots and idle-render counts don't depend on wall time. Runs before the app on every load (specs clear the
 * storage); a stored "on" stays. Contexts a spec opens itself get it from `openContext`.
 */
async function stillOrbits(ctx: BrowserContext): Promise<void> {
  await ctx.addInitScript(() => {
    try {
      const v = JSON.parse(localStorage.getItem('sendit.view.v1') ?? '{}') ?? {};
      if (v.animateOrbits !== 'on') localStorage.setItem('sendit.view.v1', JSON.stringify({ ...v, animateOrbits: 'off' }));
    } catch { /* no storage on this page */ }
  });
}

/** 'off': nothing of the map is drawn and nothing is blurred (README, "Browser tests without drawing"); 'full': as players have it. */
export type Drawing = 'off' | 'full';
/** SENDIT_DRAWING=full draws in every spec, e.g. to look at their screenshots. */
const drawAll = process.env.SENDIT_DRAWING === 'full';
/** What the running test asked for (its `drawing` option), for the contexts it opens itself. */
let drawingNow: Drawing = 'off';

/**
 * From every load on, the map hands nothing to WebGL and no window blurs what is under it. In software, as on CI, that is most of what a page
 * costs, and it holds up everything else on it (#408, #463). All else goes on as ever: the loop, its frames and their count, the camera, every
 * line and mark as worked out, the names and the gizmo over the map, and all input. It is done to the page from here; the app has no such switch.
 */
async function drawNothing(ctx: BrowserContext): Promise<void> {
  await ctx.addInitScript(() => {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync('* { backdrop-filter: none !important; -webkit-backdrop-filter: none !important; }');
    document.adoptedStyleSheets = [sheet];
    // The app shows the tests `window.sendit` as it starts (main.ts), before its first frame.
    Object.defineProperty(window, 'sendit', {
      configurable: true,
      set(app) {
        Object.defineProperty(window, 'sendit', { value: app, configurable: true, writable: true, enumerable: true });
        const { renderer } = app.scene;
        renderer.render = (scene: { updateMatrixWorld(): void }) => scene.updateMatrixWorld();
        renderer.initTexture = () => {};
      },
    });
  });
}

/**
 * A browser context of the test's own (someone else opening a link, another screen), to close when done. Use it instead of
 * `browser.newContext()`, whose pages have the app's default: the glow redraws them all the time, which in software drawing
 * (CI) makes everything beside them several times slower (#443). Only a spec about that default needs a bare one.
 * Its pages are drawn as the test's own are, unless `drawing` says otherwise.
 */
export async function openContext(browser: Browser, options?: BrowserContextOptions, drawing: Drawing = drawingNow): Promise<BrowserContext> {
  const ctx = await browser.newContext(options);
  await stillOrbits(ctx);
  if (drawing === 'off') await drawNothing(ctx);
  return ctx;
}

/** Have these windows open on every load that finds no saved arrangement (specs clear the storage), each where it opens by itself. */
export async function startWithWindows(ctx: Pick<BrowserContext, 'addInitScript'>, open: readonly WindowId[]): Promise<void> {
  await ctx.addInitScript((ids) => {
    try {
      if (localStorage.getItem('sendit.windows.v1') === null) localStorage.setItem('sendit.windows.v1', JSON.stringify(Object.fromEntries(ids.map((id, i) => [id, { open: true, z: i + 1 }]))));
    } catch { /* no storage on this page */ }
  }, open);
}

export const test = base.extend<{ coreHealthy: void; noPagesLeft: void; orbitGlow: boolean; drawing: Drawing; windows: readonly WindowId[] | null }, { webkitUnloadFilter: void }>({
  /** The app's default for "Animate orbits" instead of off (the spec about it). */
  orbitGlow: [false, { option: true }],
  /** 'full' for specs about pixels, the map's look, what drawing costs, or when the map draws: they say `test.use({ drawing: 'full' })`. */
  drawing: [drawAll ? 'full' : 'off', { option: true }],
  /** The windows open at the start, for specs about what is in them; null: a first visit's. */
  windows: [null, { option: true }],
  context: async ({ context, orbitGlow, drawing, windows }, use) => {
    drawingNow = drawing;
    if (!orbitGlow) await stillOrbits(context);
    if (drawing === 'off') await drawNothing(context);
    if (windows) await startWithWindows(context, windows);
    await use(context);
  },
  webkitUnloadFilter: [
    async ({ browser, browserName }, use) => {
      if (browserName === 'webkit') {
        const ctx = await browser.newContext();
        filterWebkitUnloadNoise(Object.getPrototypeOf(await ctx.newPage()));
        await ctx.close();
      }
      await use();
    },
    { scope: 'worker', auto: true },
  ],
  /**
   * A context a test opens itself and leaves open lives on in the worker's browser: its page goes on drawing (with the
   * orbit glow, all the time) and slows every later test there, up to 2.5 times on a CI runner, which ran some into their
   * time limit (#316). So whatever is left is closed after each test, and a test that passed but left something fails.
   */
  noPagesLeft: [
    async ({ browser, context }, use, info) => {
      const before = new Set(browser.contexts());
      await use();
      const left = browser.contexts().filter((c) => c !== context && !before.has(c));
      const urls = left.map((c) => c.pages().map((p) => p.url()).join(', ') || 'no page');
      await Promise.all(left.map((c) => c.close()));
      if (info.status === info.expectedStatus) expect(urls, 'browser contexts the test opened and did not close').toEqual([]);
    },
    { auto: true },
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
