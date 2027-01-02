/**
 * Phobos and Deimos on the map (issue #420): named near Mars and out of the way from afar, drawn with their real shapes, and not
 * to be orbited, which the Virtual orbit window says. Screenshots go to test-results/mars-moons/.
 */
import { expect, test, type Page } from './test';
import { openWindow, windowOf } from './windows';

const BASE = 'http://localhost:4173';
const SHOTS = process.env.MARS_MOONS_SHOTS ?? 'test-results/mars-moons';

test.skip(({ browserName }) => browserName !== 'chromium', 'screenshots in Chromium');
test.use({ drawing: 'full' }); // (how it looks is the subject)
test.describe.configure({ mode: 'serial' });

async function open(page: Page, hash: string): Promise<void> {
  await page.goto('about:blank');
  await page.goto(`${BASE}/#${hash}`);
  await page.waitForFunction(() => {
    const s = (window as any).sendit;
    return s && s.store.get().loadingTarget === null && s.metrics.frameIntervalMs > 0;
  }, null, { timeout: 120_000 });
  await page.waitForTimeout(1500);
}

/** The names of bodies that can be seen on the map. */
const names = (page: Page) => page.evaluate(() => [...document.querySelectorAll<HTMLElement>('#labels .label .text')]
  .filter((e) => e.offsetParent !== null && !e.closest('.label')!.classList.contains('occluded') && getComputedStyle(e).visibility !== 'hidden' && Number(getComputedStyle(e.closest('.label')!).opacity) > 0.05)
  .map((e) => e.textContent ?? ''));

test('named near Mars, and out of the way from afar', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page, 't=2027-01-01T12:00:00&frame=in:mars&focus=mars&dist=8e7');
  await page.screenshot({ path: `${SHOTS}/mars-near.png` });
  await expect.poll(() => names(page)).toEqual(expect.arrayContaining(['Mars', 'Phobos', 'Deimos']));
  await open(page, 't=2027-01-01T12:00:00&frame=in:sun&focus=mars&dist=5e10');
  await page.screenshot({ path: `${SHOTS}/mars-far.png` });
  await expect.poll(() => names(page)).toContain('Mars');
  const far = await names(page);
  expect(far.filter((n) => n === 'Phobos' || n === 'Deimos')).toEqual([]);
});

for (const [id, dist] of [['phobos', 6.6e4], ['deimos', 3.8e4]] as const) {
  test(`${id} is drawn as it is`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await open(page, `t=2027-01-01T12:00:00&frame=in:${id}&focus=${id}&dist=${dist}`);
    // From the side of the Sun, then a quarter round.
    for (const [k, turn] of [[0, 0.5], [1, 2.1]] as const) {
      await page.evaluate(([id, dist, turn]) => {
        const s = (window as any).sendit, n = s.bodies.length, p = new Float64Array(3 * n), b = s.bodies.indexOf(id);
        s.store.set({ paused: true });
        s.eph.evaluate(s.store.get().t, p, null);
        const d = [0, 1, 2].map((c) => p[c] - p[3 * b + c]), m = s.frameAxes(), [x, y, z] = [0, 1, 2].map((r) => m[3 * r] * d[0] + m[3 * r + 1] * d[1] + m[3 * r + 2] * d[2]);
        s.camera.azimuth = Math.atan2(y, x) + (turn as number);
        s.camera.elevation = Math.atan2(z, Math.hypot(x, y));
        s.camera.setDistance(dist as number, true);
      }, [id, dist, turn] as const);
      await expect.poll(() => page.evaluate((id) => (window as any).senditVisuals.shownWidths()[id], id), { timeout: 30_000 }).toBe(1024);
      await page.waitForTimeout(1000);
      await page.screenshot({ path: `${SHOTS}/${id}-${k}.png` });
    }
  });
}

test('a virtual orbit does not go to a moon without ordinary orbits, and says why', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page, 't=2027-01-01T12:00:00&frame=in:mars&focus=mars&dist=8e7');
  await openWindow(page, 'target');
  const win = windowOf(page, 'target'), about = win.locator('.vo-fields select'), none = win.locator('.vo-none');
  const orbit = () => page.evaluate(() => { const o = (window as any).sendit.virtual.orbit; return { body: o.body, rp: o.rp }; });
  await win.locator('.vo-new').click();
  if (!(await about.isVisible())) await win.getByText('Exact values').click();
  await about.selectOption('mars');
  const mars = await orbit();
  expect(mars.body).toBe('mars');
  await about.selectOption('phobos');
  await expect(none).toHaveText(/^No ellipse around Phobos lasts: .* even at its surface\. A craft can still keep near it as both circle Mars\.$/);
  await expect(about).toHaveValue('mars');
  expect(await orbit()).toEqual(mars);
  await page.screenshot({ path: `${SHOTS}/no-orbit.png` });
  await about.selectOption('earth');
  await expect(none).toBeHidden();
});
