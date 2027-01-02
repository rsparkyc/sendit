/**
 * The frame interval (`sendit.metrics.frameIntervalMs`, and the fps of the Performance section) on a page that draws
 * slower than five frames a second, as software WebGL does on a small CI runner. It once counted only gaps under
 * 200 ms, so there it stayed 0 ("Infinity fps") for good, and every spec that waits for the first measured frame ran
 * out of time (#283).
 */
import { expect, test } from './test';

const BASE = 'http://localhost:4173';
/** The least time (ms) from asking for a frame to getting it. */
const SLOW = 300;

test.skip(({ browserName }) => browserName === 'firefox', 'Firefox: CI Linux Firefox has no WebGL');

test.use({ windows: ['settings'], drawing: 'full' }); // the Performance section is in it

test('frames slower than 200 ms are measured, and the still page keeps their rate', async ({ page }) => {
  await page.addInitScript((ms) => {
    const raf = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (f) => window.setTimeout(() => raf(f), ms);
  }, SLOW);
  await page.goto(`${BASE}/#t=0&frame=in:earth&focus=earth&dist=4e7`);
  await page.waitForFunction(() => (window as any).sendit?.store.get().loadingTarget === null, null, { timeout: 60_000 });
  const interval = () => page.evaluate(() => (window as any).sendit.metrics.frameIntervalMs as number);
  await expect.poll(interval).toBeGreaterThanOrEqual(SLOW);
  const fps = async () => Number(/(\S+) fps/.exec((await page.locator('.perf').textContent()) ?? '')?.[1]);
  await expect.poll(fps).toBeGreaterThan(0);
  // Standing still, a frame is drawn once a second: that wait is not a frame's time.
  await page.waitForTimeout(4000);
  expect(await fps()).toBeLessThanOrEqual(1000 / SLOW + 0.5);
});
