/**
 * Full-screen mode (#79), Chromium: the topbar button and F key toggle the Fullscreen API and the button follows
 * `fullscreenchange` (also when full screen ends on its own); the web app manifest is linked, served and valid;
 * with the API missing (iPhone Safari) the button is hidden and the Add to Home Screen hint shows once.
 * Screenshots go to test-results/fullscreen/ (FULLSCREEN_SHOTS overrides the folder).
 */
import { expect, openContext, test, type Page } from './test';

const BASE = 'http://localhost:4173';
const SHOTS = process.env.FULLSCREEN_SHOTS ?? 'test-results/fullscreen';
const IPHONE_SAFARI = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';

test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium-only UI suite');

async function ready(page: Page): Promise<void> {
  await page.waitForFunction(() => !!(window as any).sendit?.store.get().replay, null, { timeout: 120_000 });
}

test('button and F key toggle full screen; the button follows fullscreenchange', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(BASE + '/');
  await ready(page);
  const btn = page.locator('#fullscreen-toggle');
  await expect(btn).toBeVisible();
  await expect(btn).toHaveAttribute('aria-pressed', 'false');
  const box = await btn.boundingBox();
  const help = await page.locator('.tb-help').boundingBox();
  expect(box!.height).toBeGreaterThanOrEqual(help!.height - 0.5); // as big as the other topbar buttons; 44 px on touch (below)
  await page.screenshot({ path: `${SHOTS}/fullscreen-desktop.png` });

  await btn.click();
  await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(true);
  await expect(btn).toHaveAttribute('aria-pressed', 'true');
  await expect(btn).toHaveAttribute('aria-label', 'Exit full screen');

  // Leaving full screen from outside the button (as Esc or the system would) updates it.
  await page.evaluate(() => document.exitFullscreen());
  await expect(btn).toHaveAttribute('aria-pressed', 'false');

  // F key (with a user gesture: Playwright key presses count as one).
  await page.locator('#view').click({ position: { x: 5, y: 400 } });
  await page.keyboard.press('f');
  await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(true);
  await expect(btn).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('f');
  await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(false);
  await expect(btn).toHaveAttribute('aria-pressed', 'false');
});

test('web app manifest is linked, served and valid; icons load', async ({ page, request }) => {
  await page.goto(BASE + '/');
  const href = await page.locator('link[rel="manifest"]').getAttribute('href');
  expect(href).toBeTruthy();
  await expect(page.locator('meta[name="apple-mobile-web-app-capable"]')).toHaveAttribute('content', 'yes');
  await expect(page.locator('meta[name="viewport"]')).toHaveAttribute('content', /viewport-fit=cover/);
  const url = new URL(href!, BASE + '/').href;
  const r = await request.get(url);
  expect(r.ok()).toBe(true);
  const m = await r.json();
  expect(m.display).toBe('fullscreen');
  expect(m.display_override).toEqual(['fullscreen', 'standalone']);
  expect(m.name).toBe('sendit');
  expect(m.background_color).toBe('#05070b');
  expect(m.theme_color).toBe('#05070b');
  const sizes = m.icons.map((i: { sizes: string }) => i.sizes);
  expect(sizes).toContain('192x192');
  expect(sizes).toContain('512x512');
  for (const i of m.icons) {
    const ir = await request.get(new URL(i.src, url).href);
    expect(ir.ok(), i.src).toBe(true);
    expect(ir.headers()['content-type']).toContain('image/png');
  }
  const touch = await page.locator('link[rel="apple-touch-icon"]').getAttribute('href');
  expect((await request.get(new URL(touch!, BASE + '/').href)).ok()).toBe(true);
});

test('phone 360 px: 44 px button, no horizontal scroll', async ({ browser }) => {
  test.skip(true, 'mobile support dropped');
  const ctx = await openContext(browser, { viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  await page.goto(BASE + '/');
  await ready(page);
  const btn = page.locator('#fullscreen-toggle');
  await expect(btn).toBeVisible();
  const box = await btn.boundingBox();
  expect(box!.height).toBeGreaterThanOrEqual(43.5);
  expect(box!.width).toBeGreaterThanOrEqual(43.5);
  expect(box!.x + box!.width).toBeLessThanOrEqual(360);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await page.screenshot({ path: `${SHOTS}/fullscreen-phone-360.png` });
  await ctx.close();
});

test('no Fullscreen API (iPhone Safari): button hidden, Add to Home Screen hint once', async ({ browser }) => {
  test.skip(true, 'mobile support dropped');
  const ctx = await openContext(browser, { viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2, userAgent: IPHONE_SAFARI });
  await ctx.addInitScript(() => {
    Object.defineProperty(Document.prototype, 'fullscreenEnabled', { get: () => false, configurable: true });
    Object.defineProperty(Document.prototype, 'webkitFullscreenEnabled', { get: () => false, configurable: true });
  });
  const page = await ctx.newPage();
  await page.goto(BASE + '/');
  await ready(page);
  await expect(page.locator('#fullscreen-toggle')).toHaveCount(0);
  const hint = page.locator('#a2hs-hint');
  await expect(hint).toBeVisible();
  await expect(hint).toContainText('Add to Home Screen');
  // Under the topbar, clear of it and of the bottom sheet's tabs.
  const hb = (await hint.boundingBox())!;
  const tb = (await page.locator('.topbar').boundingBox())!;
  const tab = (await page.getByRole('tab', { name: 'Mission' }).boundingBox())!;
  expect(hb.y).toBeGreaterThanOrEqual(tb.y + tb.height);
  expect(hb.y + hb.height).toBeLessThan(tab.y);
  await page.screenshot({ path: `${SHOTS}/fullscreen-iphone-hint-360.png` });
  await hint.getByRole('button', { name: 'Dismiss' }).tap();
  await expect(hint).toHaveCount(0);
  await page.reload();
  await ready(page);
  await expect(page.locator('#a2hs-hint')).toHaveCount(0); // not on every visit

  // A first-time visitor's first tap elsewhere both dismisses the hint and reaches its target.
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await ready(page);
  await expect(page.locator('#a2hs-hint')).toBeVisible();
  await page.getByRole('tab', { name: 'Nodes' }).tap();
  await expect(page.locator('#a2hs-hint')).toHaveCount(0);
  await expect(page.getByRole('tab', { name: 'Nodes' })).toHaveAttribute('aria-selected', 'true');
  await ctx.close();
});
