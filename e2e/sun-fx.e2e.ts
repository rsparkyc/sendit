/**
 * Sun glow and lens flare (src/app/sun-fx.ts) in the built site, Chromium. Checks the flare is on with the Sun in
 * view and gone with the Sun behind Earth, at desktop and phone sizes. Screenshots go to $SUN_SHOTS (default
 * test-results/sun-fx) for a human to look at: sun-<desktop|phone>-<beside|eclipse|deep>.png.
 */
import { expect, test, type Page } from './test';

const BASE = process.env.PW_BASE_URL ?? 'http://localhost:4173';
const SHOTS = process.env.SUN_SHOTS ?? 'test-results/sun-fx';
const R = 6_371_000;

test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium only (cosmetic layer)');

async function open(page: Page): Promise<void> {
  page.on("pageerror", (e) => console.log("PAGEERR", e.message));
  page.on("console", (m) => m.type() === "error" && console.log("CONSOLE", m.text()));
  await page.goto(`${BASE}/#t=0&frame=in:earth&focus=earth&dist=2e7`);
  await page.waitForFunction(() => {
    const s = (window as any).sendit;
    return s && s.store.get().loadingTarget === null && s.metrics.frameIntervalMs > 0 && (window as any).senditSunFx;
  }, null, { timeout: 120_000 });
}

/** Camera at `dist` from Earth on the far side from the Sun, looking at Earth; `tilt` (rad) lifts it off the Sun line. */
async function view(page: Page, dist: number, tilt: number): Promise<void> {
  await page.evaluate(([dist, tilt]) => {
    const s = (window as any).sendit;
    const ids: string[] = s.bodies;
    const pos = new Float64Array(3 * ids.length);
    s.eph.evaluate(s.store.get().t, pos, null);
    const a = ids.indexOf('earth'), b = ids.indexOf('sun');
    const d = [pos[3 * b] - pos[3 * a], pos[3 * b + 1] - pos[3 * a + 1], pos[3 * b + 2] - pos[3 * a + 2]];
    const m: number[] = s.frameAxes();
    const [x, y, z] = [0, 1, 2].map((r) => m[3 * r] * d[0] + m[3 * r + 1] * d[1] + m[3 * r + 2] * d[2]);
    s.camera.azimuth = Math.atan2(y, x) + Math.PI;
    s.camera.elevation = -Math.atan2(z, Math.hypot(x, y)) + tilt;
    s.camera.setDistance(dist, true);
  }, [dist, tilt] as const);
  await page.waitForTimeout(1500);
}

const state = (page: Page) => page.evaluate(() => ({ ...(window as any).senditSunFx.state }));

async function check(page: Page, device: string): Promise<void> {
  await view(page, 3.2 * R, 0.33);
  const beside = await state(page);
  await page.screenshot({ path: `${SHOTS}/sun-${device}-beside.png` });
  expect(beside.visible).toBeGreaterThan(0.99);
  expect(beside.flare).toBeGreaterThan(0.3);
  await view(page, 3.2 * R, 0);
  const eclipse = await state(page);
  await page.screenshot({ path: `${SHOTS}/sun-${device}-eclipse.png` });
  expect(eclipse.visible).toBe(0);
  expect(eclipse.flare).toBe(0);
  await view(page, 3e9, 0.05);
  await page.screenshot({ path: `${SHOTS}/sun-${device}-deep.png` });
}

test('desktop: flare with the Sun in view, none behind Earth', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page);
  await check(page, 'desktop');
  expect(errors).toEqual([]);
});

test('phone: flare with the Sun in view, none behind Earth', async ({ browser }) => {
  test.skip(true, 'mobile support dropped');
  const ctx = await browser.newContext({ viewport: { width: 360, height: 740 }, screen: { width: 360, height: 740 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  await open(page);
  await check(page, 'phone');
  await ctx.close();
});
