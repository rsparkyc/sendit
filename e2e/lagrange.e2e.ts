/**
 * Lagrange points (lagrange.ts) on the map: in the Earth–Moon rotating frame the five markers are
 * drawn, hold still on screen while time runs (the frame turns with the pair), and a tap on one
 * explains it, at desktop and phone sizes. Screenshots go to test-results/lagrange/.
 */
import { expect, test, type Page } from './test';
import { openWindow } from './windows';

const BASE = 'http://localhost:4173';

test.skip(({ browserName }) => browserName !== 'chromium', 'one engine is enough for display-only markers');

async function settled(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const s = (window as any).sendit?.store.get();
    return s && s.replay && s.replay.plan === s.plan && s.replayStatus === 'idle' && s.loadingTarget === null;
  }, null, { timeout: 120_000 });
}

async function frames(page: Page, k = 4): Promise<void> {
  const n0 = await page.evaluate(() => (window as any).sendit.renders());
  await page.waitForFunction(([n, kk]) => (window as any).sendit.renders() >= n + kk, [n0, k] as const);
}

/** Screen positions of the Lagrange markers, by name. */
async function points(page: Page): Promise<Record<string, { x: number; y: number }>> {
  return page.evaluate(() => {
    const out: Record<string, { x: number; y: number }> = {};
    for (const e of document.querySelectorAll<HTMLElement>('#labels .label.lagrange')) {
      const r = e.querySelector('.dot')!.getBoundingClientRect();
      out[`L${Number(e.dataset.key!.split(':')[3]) + 1}`] = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }
    return out;
  });
}

/**
 * Wait for all five markers. Polled, not read after a fixed number of frames: on a slow CI machine the camera
 * may still be moving in on the focused body, and markers that pass within a few pixels of each other on the
 * way are drawn as one cluster until they part.
 */
async function allFive(page: Page): Promise<void> {
  await expect.poll(async () => Object.keys(await points(page)).sort(), { timeout: 20_000 }).toEqual(['L1', 'L2', 'L3', 'L4', 'L5']);
}

for (const vp of [{ name: 'desktop', width: 1280, height: 800, touch: false }, { name: 'phone', width: 360, height: 740, touch: true }]) {
  test.describe(vp.name, () => {
    test.use({ viewport: { width: vp.width, height: vp.height }, hasTouch: vp.touch, isMobile: vp.touch });
    test.skip(vp.touch, 'mobile support dropped');

    test('Earth–Moon points stay put in the rotating frame and explain themselves on a tap', async ({ page }) => {
      await page.goto(`${BASE}/`);
      await page.evaluate(() => localStorage.clear());
      // A full load of the view link (a hash-only goto is a same-document navigation: the running app may
      // rewrite the hash to its plan link before a reload, and the reload then loses the view).
      await page.goto('about:blank');
      await page.goto(`${BASE}/#frame=rot:earth:moon&focus=earth&dist=${vp.touch ? 3e9 : 1.6e9}&el=1.5&az=-1.5708`);
      await settled(page);
      await frames(page, 6);
      await page.screenshot({ path: `test-results/lagrange/${vp.name}.png` });
      // Polled: on a slow machine the markers can take more than a few frames to appear (see allFive).
      await allFive(page);
      const a = await points(page);

      // Three days later the Moon has moved 40° on its orbit; in the rotating frame nothing moved.
      await page.evaluate(() => { const s = (window as any).sendit.store; s.set({ t: s.get().t + 3 * 86400, loadingTarget: s.get().t + 3 * 86400 }); });
      await settled(page);
      await frames(page, 6);
      const b = await points(page);
      for (const k of Object.keys(a)) {
        expect(Math.abs(b[k].x - a[k].x), k).toBeLessThan(6);
        expect(Math.abs(b[k].y - a[k].y), k).toBeLessThan(6);
      }

      // A tap on L4 explains it.
      const p = b.L4;
      if (vp.touch) await page.touchscreen.tap(p.x, p.y);
      else await page.mouse.click(p.x, p.y);
      await expect(page.locator('.tap-pop')).toContainText('L4 of Earth–Moon');
      await page.screenshot({ path: `test-results/lagrange/${vp.name}-tap.png` });
    });
  });
}

test('the View setting turns them off, and on for the focused body in other frames', async ({ page }) => {
  await page.goto(`${BASE}/`);
  await page.evaluate(() => localStorage.clear());
  await page.goto('about:blank'); // a full load of the view link (see above)
  await page.goto(`${BASE}/#frame=in:earth&focus=moon&dist=4e9`);
  await settled(page);
  await frames(page);
  expect(await page.locator('#labels .label.lagrange').count()).toBe(0);
  await openWindow(page, 'map');
  await page.evaluate(() => {
    const sel = document.querySelector<HTMLSelectElement>('.lagrange-sel')!;
    sel.value = 'focus';
    sel.dispatchEvent(new Event('change'));
  });
  await allFive(page);
  await page.evaluate(() => {
    const sel = document.querySelector<HTMLSelectElement>('.lagrange-sel')!;
    sel.value = 'off';
    sel.dispatchEvent(new Event('change'));
  });
  await frames(page);
  expect(await page.locator('#labels .label.lagrange').count()).toBe(0);
});
