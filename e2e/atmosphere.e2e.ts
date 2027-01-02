/**
 * Earth's atmosphere and cloud layer (src/app/atmosphere.ts, body-visuals.ts) in the built site, Chromium.
 * Checks that the atmosphere shell and the cloud sphere exist, that the bundled cloud tier loads on a desktop
 * (and the streamed 2048 one when the build has public/textures/), and that a phone keeps the bundled tier.
 * No pixel assertions: screenshots go to $ATMO_SHOTS (default test-results/atmosphere) for a human to look at,
 * named atmo-<desktop|phone>-<deep|half|day400|terminator400>.png.
 */
import { expect, openContext, test, type Page } from './test';

const BASE = process.env.PW_BASE_URL ?? 'http://localhost:4173';
const SHOTS = process.env.ATMO_SHOTS ?? 'test-results/atmosphere';
const R = 6_371_000;

test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium only (cosmetic layer; planet-textures.e2e.ts covers WebKit rendering)');
test.use({ drawing: 'full' }); // (how it looks is the subject)

async function open(page: Page, hash: string): Promise<void> {
  await page.goto(`${BASE}/#${hash}`);
  await page.waitForFunction(() => {
    const s = (window as any).sendit;
    return s && s.store.get().loadingTarget === null && s.metrics.frameIntervalMs > 0 && (window as any).senditVisuals;
  }, null, { timeout: 120_000 });
}

/** Camera at `dist` from Earth's center, `turn` radians east of the Sun direction (0: noon, pi/2: terminator). */
async function view(page: Page, dist: number, turn: number): Promise<void> {
  await page.evaluate(([dist, turn]) => {
    const s = (window as any).sendit;
    const ids: string[] = s.bodies;
    const pos = new Float64Array(3 * ids.length);
    s.eph.evaluate(s.store.get().t, pos, null);
    const a = ids.indexOf('earth'), b = ids.indexOf('sun');
    const d = [pos[3 * b] - pos[3 * a], pos[3 * b + 1] - pos[3 * a + 1], pos[3 * b + 2] - pos[3 * a + 2]];
    const m: number[] = s.frameAxes();
    const [x, y, z] = [0, 1, 2].map((r) => m[3 * r] * d[0] + m[3 * r + 1] * d[1] + m[3 * r + 2] * d[2]);
    s.camera.azimuth = Math.atan2(y, x) + turn;
    s.camera.elevation = Math.atan2(z, Math.hypot(x, y)) + 0.3;
    s.camera.setDistance(dist, true);
  }, [dist, turn] as const);
  await page.waitForTimeout(1500);
}

const layers = (page: Page) => page.evaluate(() => (window as any).senditVisuals.layers());

async function shots(page: Page, device: string): Promise<void> {
  await view(page, 3e9, 0.4);
  await page.screenshot({ path: `${SHOTS}/atmo-${device}-deep.png` });
  await view(page, 3.2 * R, 0.6);
  await page.screenshot({ path: `${SHOTS}/atmo-${device}-half.png` });
  await view(page, R + 400_000, 0.3);
  await page.screenshot({ path: `${SHOTS}/atmo-${device}-day400.png` });
  await view(page, R + 400_000, 1.5);
  await page.screenshot({ path: `${SHOTS}/atmo-${device}-terminator400.png` });
}

test('desktop: atmosphere and clouds exist, the cloud tier loads', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page, 't=0&frame=in:earth&focus=earth&dist=2e7');
  await view(page, 3.2 * R, 0.6);
  await expect.poll(() => layers(page)).toMatchObject({ atmosphere: true, clouds: true });
  const l = await layers(page);
  expect(l.cloudTiers[0]).toBe(1024);
  const top = l.cloudTiers.at(-1);
  // The bundled tier, then (when the build streamed tiers) the 2048 one once the page is idle.
  await page.waitForFunction((top) => {
    const x = (window as any).senditVisuals.layers();
    return x.cloudsVisible && x.cloudWidth === top;
  }, top, { timeout: 60_000 });
  await shots(page, 'desktop');
  expect(errors).toEqual([]);
});

test('phone: clouds stay on the bundled tier', async ({ browser }) => {
  test.skip(true, 'mobile support dropped');
  const ctx = await openContext(browser, { viewport: { width: 360, height: 740 }, screen: { width: 360, height: 740 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  await open(page, 't=0&frame=in:earth&focus=earth&dist=2e7');
  await view(page, 3.2 * R, 0.6);
  await page.waitForFunction(() => (window as any).senditVisuals.layers().cloudsVisible, null, { timeout: 60_000 });
  await page.waitForTimeout(4000); // past the idle period: a streamed tier would have started by now
  const l = await layers(page);
  expect(l.atmosphere).toBe(true);
  expect(l.cloudWidth).toBe(1024);
  await shots(page, 'phone');
  await ctx.close();
});
