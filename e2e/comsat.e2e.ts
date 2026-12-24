/**
 * The first variant the game ships, geo-from-leo.comsat (#228): picked on the mission's panel, its reference (burns of
 * most of an hour at several apogees, scored on delta-v alone) flown to completion, kept through a reload and a link, and accepted by the
 * leaderboard on its own board. Once flown, and not before, the score can be submitted from the Mission panel's banner
 * and from the status bar, with the Results panel out of view.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { planHash } from '../src/app/share';
import { CAMPAIGN } from '../src/mission/campaign';
import { WORLD_FINGERPRINT } from '../src/mission/world';
import { defaultSite, solutionPlan } from '../test/helpers/campaign-solutions';
import { flight, flyReference, settled } from './flight';
import { buildHarness, serve } from './leaderboard-build';
import { expect, test } from './test';

const BASE = 'http://localhost:4173';
const SHOTS = 'test-results/comsat';
const ID = 'geo-from-leo.comsat';
test.skip(({ browserName }) => browserName !== 'chromium', 'runs in Chromium');
test.use({ windows: ['results', 'mission'] });
test.use({ viewport: { width: 1440, height: 900 } });

test('the comsat variant: picked, flown on its reference, reloaded, shared and submitted', async ({ page, browser }) => {
  test.setTimeout(300_000);
  page.on('dialog', (d) => void d.accept());
  const harness = await buildHarness('leaderboard-comsat');
  await serve(page, harness.makeLeaderboard(new Uint8Array(readFileSync(resolve(import.meta.dirname, '../src/data/checkpoints-1950-2100.bin')))));

  await page.goto(`${BASE}/`);
  await settled(page);
  await page.locator('select.mission-select').selectOption('geo-from-leo');
  await settled(page);
  const picker = page.getByRole('combobox', { name: 'Variant' });
  await expect(picker.locator('option')).toHaveText(['Heavy satellite · Ariane 5 ECA · 10,000 kg · 10 kN', 'Realistic comsat · Soyuz-2.1b · 3,100 kg · 425 N']);
  await picker.selectOption(ID);
  await settled(page);
  await expect(page.locator('.panel.mission .blurb')).toContainText('425 N engine');
  // The score is delta-v alone, and the panel says so.
  await expect(page.locator('.panel.mission')).toContainText('Time does not count in this score, only against its limit.');
  await page.screenshot({ path: `${SHOTS}/1-picked.png` });

  const m = CAMPAIGN.find((x) => x.id === ID)!;
  const reference = { ...solutionPlan(m, defaultSite(m), WORLD_FINGERPRINT), model: 4 };
  await page.goto('about:blank'); // so that the link is a new load, not a change of the hash
  await page.goto(`${BASE}/${planHash(ID, reference, [])}`);
  await settled(page);
  await expect(picker).toHaveValue(ID);
  await expect(page.locator('.score')).toContainText('Projected');
  const inPanel = page.locator('.panel.mission').getByRole('button', { name: 'Submit score' });
  const inBar = page.locator('.topbar').getByRole('button', { name: 'Submit score' });
  await expect(inPanel).toHaveCount(0);
  await expect(inBar).toHaveCount(0);
  await page.screenshot({ path: `${SHOTS}/2-planned.png` });
  await flyReference(page);
  await expect(page.locator('.chip').first()).toContainText('Mission complete');
  await expect(page.locator('.score')).toContainText('MISSION COMPLETE');
  await expect(inPanel).toBeEnabled();
  await expect(inBar).toBeEnabled();
  await page.screenshot({ path: `${SHOTS}/3-flown.png` });

  // In the bar: right after the chip, on its line, and no taller a bar than without it.
  for (const [width, height] of [[1280, 800], [1920, 1080], [1440, 900]]) {
    await page.setViewportSize({ width, height });
    await inPanel.scrollIntoViewIfNeeded();
    const m = await page.evaluate(() => {
      const box = (q: string) => document.querySelector(q)!.getBoundingClientRect();
      const b = document.querySelector('.tb-submit') as HTMLElement;
      const [chip, btn, status, credits, bar] = ['.chip', '.tb-submit', '.tb-status', '.tb-credits', '.topbar'].map(box);
      b.hidden = true;
      const without = box('.topbar').height;
      b.hidden = false;
      return { gap: btn.left - chip.right, sameLine: btn.top < chip.bottom && chip.top < btn.bottom, inside: btn.right <= status.right + 0.5 && btn.right <= credits.left, height: bar.height, without };
    });
    expect(m, `at ${width} px`).toMatchObject({ sameLine: true, inside: true, height: m.without });
    expect(m.gap).toBeGreaterThanOrEqual(0);
    expect(m.gap).toBeLessThan(16);
    const [banner, button] = [(await page.locator('.score').boundingBox())!, (await inPanel.boundingBox())!];
    expect(button.y - (banner.y + banner.height)).toBeGreaterThanOrEqual(0);
    expect(button.y - (banner.y + banner.height)).toBeLessThan(20);
    await page.screenshot({ path: `${SHOTS}/3-flown-${width}.png` });
  }

  // While a replay is pending they stay in place but cannot be used.
  await page.evaluate(() => (window as any).sendit.store.set({ replayStatus: 'running' }));
  for (const b of [inPanel, inBar]) await expect(b).toBeDisabled();
  await page.evaluate(() => (window as any).sendit.store.set({ replayStatus: 'idle' }));

  // Both open the submit dialog, by mouse or keyboard.
  const submitDialog = page.locator('dialog.lb');
  await inPanel.click();
  await expect(submitDialog.getByRole('button', { name: 'Submit flight' })).toBeVisible();
  await submitDialog.getByRole('button', { name: 'Close leaderboard' }).click();
  await inBar.focus();
  await page.keyboard.press('Enter');
  await expect(submitDialog.locator('.lb-title')).toHaveText('Submit · 2. Geostationary: Realistic comsat');
  await expect(submitDialog.getByRole('button', { name: 'Submit flight' })).toBeVisible();
  await submitDialog.getByRole('button', { name: 'Close leaderboard' }).click();
  const digest = () => page.evaluate(() => (window as any).sendit.store.get().replay.result.digest as string);
  const flown = { ...(await flight(page)), digest: await digest() };

  // A reload and a link are the same flight.
  await page.reload();
  await settled(page);
  expect({ ...(await flight(page)), digest: await digest() }).toEqual({ ...flown, cursor: expect.any(Number) });
  const link = await page.evaluate(() => (window as any).sendit.shareUrl() as string);
  expect(link).toContain(`#m=${ID}&`);
  const other = await browser.newContext();
  const guest = await other.newPage();
  await guest.goto(link);
  await settled(guest);
  await expect(guest.getByRole('combobox', { name: 'Variant' })).toHaveValue(ID);
  await expect(guest.locator('.chip').first()).toContainText('Mission complete');
  expect(await guest.evaluate(() => (window as any).sendit.store.get().replay.result.digest)).toBe(flown.digest);
  await other.close();

  await page.getByRole('button', { name: 'Submit to leaderboard' }).click();
  const dialog = page.locator('dialog.lb');
  await dialog.locator('#lb-name').fill('Ada');
  await dialog.getByRole('button', { name: 'Submit flight' }).click();
  await expect(dialog.locator('.lb-result')).toContainText('matches your flight bit for bit', { timeout: 120_000 });
  await dialog.getByRole('button', { name: 'View leaderboard' }).click();
  await expect(dialog.locator('.lb-title')).toHaveText('Leaderboard · 2. Geostationary: Realistic comsat');
  await expect(dialog.locator('.lb-table')).toContainText('10,000'); // the reference is par
  await page.screenshot({ path: `${SHOTS}/4-board.png` });
});
