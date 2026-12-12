/**
 * Current vs planned trajectory (#144): a new node is previewed dashed against the applied path (solid) until
 * Apply; Undo back to the applied plan ends the comparison. Desktop and a 360 px phone (touch, 44 px Apply).
 */
import { devices, expect, test, type Page } from './test';

const BASE = process.env.SENDIT_BASE ?? 'http://localhost:4173';

async function settled(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const s = (window as any).sendit?.store.get();
    return s && s.replay && s.replay.plan === s.plan && s.replayStatus === 'idle' && s.replay.preview === null;
  }, null, { timeout: 120_000 });
}

async function flow(page: Page, tap: boolean): Promise<void> {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => localStorage.clear());
  await page.goto(`${BASE}/`);
  await settled(page);
  // The first full replay of a freshly loaded plan is the applied one: nothing to compare.
  await expect.poll(() => page.evaluate(() => { const s = (window as any).sendit.store.get(); return s.applied === s.plan; })).toBe(true);
  expect(await page.evaluate(() => (window as any).sendit.scene.comparisonShown)).toBe(false);
  await expect(page.locator('.apply-bar')).toBeHidden();
  // A new node: compared (solid applied path, dashed edited one), Apply offered.
  await page.evaluate(() => {
    const w = (window as any).sendit;
    const p = w.store.get().plan;
    w.editor.addNode(Math.round(p.duration / 4), { kind: 'orbital', body: 'earth' }, [50, 0, 0]);
  });
  await settled(page);
  await expect.poll(() => page.evaluate(() => (window as any).sendit.scene.comparisonShown)).toBe(true);
  const apply = page.locator('.apply-bar .apply-btn');
  await apply.scrollIntoViewIfNeeded();
  await expect(apply).toBeVisible();
  if (tap) {
    const box = (await apply.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(43.5);
    expect(box.x + box.width).toBeLessThanOrEqual(360);
    await apply.tap();
  } else await apply.click();
  await expect.poll(() => page.evaluate(() => { const s = (window as any).sendit.store.get(); return s.applied === s.plan; })).toBe(true);
  await expect.poll(() => page.evaluate(() => (window as any).sendit.scene.comparisonShown)).toBe(false);
  await expect(page.locator('.apply-bar')).toBeHidden();
  // Another edit compares against the path with the applied node; undo back to it ends the comparison.
  await page.evaluate(() => (window as any).sendit.editor.updateNode(0, { dv: [80, 0, 0] }));
  await settled(page);
  await expect.poll(() => page.evaluate(() => (window as any).sendit.scene.comparisonShown)).toBe(true);
  await page.getByRole('button', { name: /^Undo/ }).click();
  await settled(page);
  await expect.poll(() => page.evaluate(() => (window as any).sendit.scene.comparisonShown)).toBe(false);
  expect(errors).toEqual([]);
}

test('desktop: new node dashed against the applied path; Apply; undo', async ({ page }) => {
  await flow(page, false);
});

test.describe('phone', () => {
  test.skip(({ browserName }) => browserName === 'firefox', 'Playwright Firefox cannot emulate a phone');
  test.use({ viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2, userAgent: devices['iPhone 13'].userAgent, screen: { width: 360, height: 740 } });
  test('360 px: Apply by touch, 44 px, no page scroll', async ({ page }) => {
    await flow(page, true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
});
