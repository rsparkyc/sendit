/**
 * The Settings window (src/app/settings-ui.ts): each preference takes effect in the app and is there after a reload,
 * ones saved while they were in the Map window (now View) are kept, and neither window undoes what the other saves.
 * The leaderboard's identity key (identity-key.ts) is hidden and not even made until asked for, and is switched only after a
 * question; the way there from the leaderboard is in leaderboard.e2e.ts. Screenshots go to test-results/settings/.
 */
import { answer } from './ask';
import { expect, test, type Page } from './test';
import { settled } from './flight';
import { closeWindow, openWindow, unfold, windowOf } from './windows';

const BASE = 'http://localhost:4173';
const SHOTS = 'test-results/settings';

test.skip(({ browserName }) => browserName !== 'chromium', 'one browser will do');
test.use({ viewport: { width: 1440, height: 900 }, orbitGlow: true });

const distances = (page: Page) => windowOf(page, 'settings').getByLabel('Distances');
const times = (page: Page) => windowOf(page, 'settings').getByLabel('Times');
const animate = (page: Page) => windowOf(page, 'settings').getByLabel('Animate orbits');
const glowOn = (page: Page) => page.evaluate(() => (window as any).sendit.glow.on() as boolean);
const saved = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem('sendit.view.v1') ?? '{}'));
const strip = (page: Page) => page.locator('.orbit-strip');
const clock = (page: Page) => page.locator('.scrub-met');

async function visit(page: Page, view?: Record<string, unknown>): Promise<void> {
  await page.goto(`${BASE}/`);
  await page.evaluate((v) => { localStorage.clear(); if (v) localStorage.setItem('sendit.view.v1', JSON.stringify(v)); }, view);
  await page.goto(`${BASE}/`);
  await settled(page);
}

test('each setting takes effect and is kept', async ({ page }) => {
  await visit(page);
  await openWindow(page, 'settings');
  await expect(animate(page)).toBeChecked();
  expect(await glowOn(page)).toBe(true);
  await expect(strip(page)).toContainText('km alt');
  await expect(clock(page)).toContainText('T+');
  await page.screenshot({ path: `${SHOTS}/settings.png` });

  await animate(page).uncheck();
  expect(await glowOn(page)).toBe(false);
  await distances(page).selectOption('radius');
  await expect(strip(page)).toContainText('km radius');
  await times(page).selectOption('tdb');
  await expect(clock(page)).toContainText('TDB');

  await page.reload();
  await settled(page);
  await expect(windowOf(page, 'settings')).toBeVisible();
  await expect(animate(page)).not.toBeChecked();
  expect(await glowOn(page)).toBe(false);
  await expect(distances(page)).toHaveValue('radius');
  await expect(strip(page)).toContainText('km radius');
  await expect(times(page)).toHaveValue('tdb');
  await expect(clock(page)).toContainText('TDB');

  // A click on a time switches the clock too: the window follows, and that is kept as well.
  await clock(page).click();
  await expect(times(page)).toHaveValue('met');
  expect((await saved(page)).timeMode).toBe('met');
});

test('settings from before the window are honored, and View and Settings do not undo each other', async ({ page }) => {
  await visit(page, { animateOrbits: 'off', distances: 'radius', timeMode: 'utc', showAxis: true, spanDays: 3 });
  expect(await glowOn(page)).toBe(false);
  await expect(strip(page)).toContainText('km radius');
  await expect(clock(page)).toContainText('UTC');
  const view = await openWindow(page, 'map');
  await openWindow(page, 'settings');
  await expect(animate(page)).not.toBeChecked();
  await expect(distances(page)).toHaveValue('radius');
  await expect(times(page)).toHaveValue('utc');
  // They are in this window alone, and so is the Performance fold.
  for (const s of ['#animate-orbits', '.dist-sel', '.time-sel', '.perf']) {
    await expect(page.locator(s)).toHaveCount(1);
    await expect(view.locator(s)).toHaveCount(0);
  }
  await expect(view).toHaveAccessibleName('View');

  await unfold(view, 'Axes and planes');
  await view.locator('#show-equator').check();
  await page.screenshot({ path: `${SHOTS}/view.png` });
  await distances(page).selectOption('alt');
  await view.locator('#show-axis').uncheck();
  expect(await saved(page)).toMatchObject({ animateOrbits: 'off', distances: 'alt', timeMode: 'utc', showAxis: false, showEquator: true, spanDays: 3 });
});

test('the identity key: nothing is loaded or made until it is asked for; an import asks first', async ({ page }) => {
  await visit(page);
  const w = await openWindow(page, 'settings');
  const shown = w.locator('.lb-secret'), kept = () => page.evaluate(() => localStorage.getItem('sendit.leaderboard.secret.v1'));
  await expect(w).toContainText('Losing it means losing ownership of your entries');
  await expect(shown).toHaveValue('');
  expect(await kept()).toBeNull();
  expect(await page.evaluate(() => performance.getEntriesByType('resource').some((r) => /\/client-[\w-]+\.js$/.test(r.name)))).toBe(false);

  await w.getByRole('button', { name: 'Show key' }).click();
  await expect(shown).toHaveValue(/^[A-Za-z0-9_-]{43,64}$/);
  const mine = await shown.inputValue();
  expect(await kept()).toBe(mine);
  // Closed and opened again, it is hidden.
  await closeWindow(page, 'settings');
  await openWindow(page, 'settings');
  await expect(shown).toHaveValue('');

  const other = 'x'.repeat(43), use = w.getByRole('button', { name: 'Use this key' });
  await w.locator('.lb-import').fill(other);
  await use.click();
  expect(await answer(page, false)).toBe('Switch to this key?');
  expect(await kept()).toBe(mine);
  await w.locator('.lb-import').fill('too short');
  await use.click();
  await answer(page, true);
  await expect(w).toContainText('not a valid key');
  expect(await kept()).toBe(mine);
  await w.locator('.lb-import').fill(other);
  await use.click();
  await answer(page, true);
  await expect(w).toContainText('Key imported');
  expect(await kept()).toBe(other);
  await w.getByRole('button', { name: 'Show key' }).click();
  await expect(shown).toHaveValue(other);
});
