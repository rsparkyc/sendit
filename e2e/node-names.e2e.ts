/**
 * Burn names (#77): rename a burn in the nodes panel, one undo step per typing
 * burst, shown in the list and on the map label, kept across a reload and in
 * the share link, rendered as text (never markup), and the replay digest
 * unchanged by a name. Desktop and a 360 px phone (touch).
 */
import { devices, expect, test, type Page } from './test';
import { openWindow } from './windows';

const BASE = process.env.SENDIT_BASE ?? 'http://localhost:4173';

async function settled(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const s = (window as any).sendit?.store.get();
    return s && s.replay && s.replay.plan === s.plan && s.replayStatus === 'idle' && s.replay.preview === null;
  }, null, { timeout: 120_000 });
}

/** A fresh sandbox with one burn, selected (its editor open). */
async function withBurn(page: Page): Promise<void> {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => { if (!sessionStorage.getItem('kept')) localStorage.clear(); sessionStorage.setItem('kept', '1'); });
  await page.goto(`${BASE}/`);
  await settled(page);
  await page.evaluate(() => {
    const w = (window as any).sendit;
    const p = w.store.get().plan;
    w.editor.addNode(Math.round(p.duration / 4), { kind: 'orbital', body: 'earth' }, [20, 0, 0]);
  });
  await settled(page);
  await openWindow(page, 'burn');
  expect(errors).toEqual([]);
}

const digest = (page: Page) => page.evaluate(() => (window as any).sendit.store.get().replay.result.digest as string);
const hashP = (page: Page) => page.evaluate(() => new URLSearchParams(location.hash.slice(1)).get('p'));

type TypeName = (text: string) => Promise<void>;
/** Its name is under Details. */
async function details(page: Page) {
  const input = page.locator('input.node-name');
  await page.locator('.node-detail > .ui-fold > summary').click();
  await expect(input).toBeVisible();
  await expect(input).toHaveAttribute('placeholder', 'Burn 1');
  return input;
}

async function renameFlow(page: Page, typeName: TypeName): Promise<void> {
  await withBurn(page);
  const d0 = await digest(page);
  const p0 = await page.waitForFunction(() => new URLSearchParams(location.hash.slice(1)).get('p')).then((h) => h.jsonValue());
  const input = await details(page);
  await typeName('<b>TLI</b>');
  // List row and map label show the name as text.
  const row = page.locator('.node-row[data-index="0"] .nname');
  await expect(row).toHaveText('<b>TLI</b>');
  expect(await page.locator('.node-row[data-index="0"] b').count()).toBe(0);
  await expect.poll(() => page.evaluate(() => [...document.querySelectorAll('#labels *')].some((e) => e.textContent === '<b>TLI</b>' && e.children.length === 0))).toBe(true);
  // Cosmetic: same plan object, same digest, same plan in the link (names travel in n=).
  expect(await digest(page)).toBe(d0);
  await expect.poll(() => page.evaluate(() => new URLSearchParams(location.hash.slice(1)).get('n'))).toBe('["<b>TLI</b>"]');
  expect(await hashP(page)).toBe(p0);
  // One undo step for the whole typing burst.
  await page.locator('input.node-name').blur();
  await page.locator('.topbar').getByRole('button', { name: /^Undo/ }).click();
  await expect.poll(() => page.evaluate(() => (window as any).sendit.store.get().nodeNames)).toEqual([]);
  await expect(input).toHaveValue('');
  await page.locator('.topbar').getByRole('button', { name: /^Redo/ }).click();
  await expect(input).toHaveValue('<b>TLI</b>');
}

async function keptFlow(page: Page, typeName: TypeName): Promise<void> {
  await withBurn(page);
  const d0 = await digest(page);
  await details(page);
  await typeName('<b>TLI</b>');
  // Reload: kept (local storage and the link).
  await expect.poll(() => page.evaluate(() => localStorage.getItem('sendit.editor.v1') ?? '')).toContain('TLI');
  await page.reload();
  await settled(page);
  expect(await page.evaluate(() => (window as any).sendit.store.get().nodeNames)).toEqual(['<b>TLI</b>']);
  await expect(page.locator('.node-row[data-index="0"] .nname')).toHaveText('<b>TLI</b>');
  expect(await digest(page)).toBe(d0);
}

test.describe('desktop', () => {
  const typeName = (page: Page): TypeName => async (text) => {
    await page.locator('input.node-name').click();
    await page.keyboard.type(text, { delay: 20 });
  };
  test('rename, undo, link', async ({ page }) => { await renameFlow(page, typeName(page)); });
  test('a name is kept over a reload', async ({ page }) => { await keptFlow(page, typeName(page)); });
});

test.describe.skip('phone', () => { // mobile support dropped
  test.skip(({ browserName }) => browserName === 'firefox', 'Playwright Firefox cannot emulate a phone');
  test.use({ viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2, userAgent: devices['iPhone 13'].userAgent, screen: { width: 360, height: 740 } });

  test('rename by touch at 360 px: 44 px field, no page scroll', async ({ page }) => {
    await renameFlow(page, async (text) => {
      const input = page.locator('input.node-name');
      await input.scrollIntoViewIfNeeded();
      const box = (await input.boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(43.5);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(360);
      await input.tap();
      await page.keyboard.type(text, { delay: 20 });
    });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
});
