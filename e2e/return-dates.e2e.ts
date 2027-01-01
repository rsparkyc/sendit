/**
 * #453: dates typed in the Flyby chain tab while planet positions still load. A resonant return is placed by whole periods until its
 * planet's positions are there, 12 hours off for the Earth's 2:1; the date typed for the stop after it then moved by that much, to the
 * day before, and what the chain costs and what a ship is offered for it with it: on a slow computer only.
 */
import { holdPositions, installPositionsHold, releasePositions } from './hold-results';
import { expect, test, type Page } from './test';
import { toolButton } from './windows';

const BASE = 'http://localhost:4173';
const STOPS = [['earth', '2027-12-05'], ['venus', '2028-06-12'], ['earth', '2029-02-20'], ['earth', ''], ['mars', '2031-05-22'], ['jupiter', '2033-08-27']] as const;

test.skip(({ browserName }) => browserName === 'firefox', 'Firefox: the planner is tested in Chromium and WebKit');

const settled = (page: Page) => page.waitForFunction(() => {
  const s = (window as any).sendit?.store.get();
  return s && s.replay && s.replay.plan === s.plan && s.replayStatus === 'idle' && s.replay.preview === null;
}, null, { timeout: 120_000 });

/** The chain with its dates typed in order, and the positions there from the start, or only after `late` of the dates. */
async function typed(page: Page, late: number | null): Promise<{ shown: string[]; times: number[] }> {
  await page.goto(`${BASE}/`);
  await settled(page);
  // (Anew each time: the planner would be open already.)
  await page.evaluate(() => localStorage.clear());
  await page.goto(`${BASE}/`);
  await settled(page);
  await holdPositions(page);
  await toolButton(page, 'planner').click();
  const pl = page.locator('.planner');
  await pl.getByRole('tab', { name: 'Flyby chain' }).click();
  for (const planet of ['Earth', 'Mars', 'Jupiter']) await pl.getByRole('button', { name: `Add ${planet} to the end of the chain` }).click();
  await expect(pl.locator('.pl-stop')).toHaveCount(STOPS.length);
  for (const [i, [body]] of STOPS.entries()) await pl.locator(`select[title="Stop ${i + 1} body"]`).selectOption(body);
  await pl.locator('select[title="Leg 3 way round"]').selectOption('resonant');
  await pl.locator('select[title="Leg 3 resonance"]').selectOption('2:1');
  const ready = () => expect(pl.locator('.pl-legplots')).toHaveAttribute('data-state', 'ready', { timeout: 60_000 });
  if (late === null) {
    await releasePositions(page);
    await ready();
  }
  let n = 0;
  for (const [i, [, day]] of STOPS.entries()) {
    if (day) {
      const field = pl.locator(`input[aria-label="Stop ${i + 1} date"]`);
      await field.fill(day);
      await field.press('Enter');
      await expect(field).toHaveValue(day);
    }
    if (++n === late) {
      await releasePositions(page);
      await ready();
    }
  }
  await ready();
  return {
    shown: await Promise.all(STOPS.map((_, i) => pl.locator(`input[aria-label="Stop ${i + 1} date"]`).inputValue())),
    times: await page.evaluate(() => (window as any).sendit.planner.chainUi.stops.map((s: { t: number }) => s.t)),
  };
}

test('flyby chain: dates typed while planet positions load are the dates it flies on', async ({ page }) => {
  test.setTimeout(180_000);
  await installPositionsHold(page);
  const usual = await typed(page, null);
  for (const [i, [, day]] of STOPS.entries()) if (day) expect(usual.shown[i]).toBe(day);
  // All typed before any positions came, or all but the last.
  for (const late of [6, 5]) {
    const slow = await typed(page, late);
    expect(slow.shown, `positions after ${late} stops`).toEqual(usual.shown);
    for (const [i, t] of slow.times.entries()) expect(Math.abs(t - usual.times[i]), `stop ${i + 1}, positions after ${late} stops`).toBeLessThan(1);
  }
});
