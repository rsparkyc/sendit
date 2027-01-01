/** A flight opened from a link is plotted on the Flyby chain tab, pass by pass, and a chain of the player's own is left alone. */
import { expect, test } from './test';
import { TOUR_LINK } from '../src/app/tour-fixture';
import { settled } from './flight';
import { openWindow } from './windows';

const BASE = 'http://localhost:4173';

test.skip(({ browserName }) => browserName !== 'chromium', 'UI checks run in Chromium');
test.use({ viewport: { width: 1440, height: 900 } });

test('a flight from a link shows as the chain it flew', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${BASE}/${TOUR_LINK}`);
  await settled(page);
  const win = await openWindow(page, 'planner');
  await win.getByRole('tab', { name: 'Flyby chain' }).click();

  const bodies = () => win.locator('.pl-stop select[title$="body"]').evaluateAll((all) => all.map((s) => (s as HTMLSelectElement).value));
  const flown = ['earth', 'venus', 'earth', 'venus', 'venus'];
  await expect.poll(bodies).toEqual(flown);
  await expect(win.locator('.pl-chain-map .pl-leg')).toHaveCount(4);
  await expect(win.locator('.pl-chain-map .pl-leg[data-leg="4"]')).toHaveAttribute('data-kind', 'resonant');
  await expect(win.locator('.pl-chain-sum')).toContainText('Your flight');
  await expect(win.locator('.pl-chain-status')).toContainText('Changing it here does not change the flight');
  // (It is the flight already.)
  const use = win.getByRole('button', { name: /^Use this chain/ });
  await expect(use).toBeDisabled();

  // Its legs are points on the Tisserand Graph.
  await win.getByRole('tab', { name: 'Tisserand Graph' }).click();
  await expect(win.locator('.pl-map-leg')).toHaveCount(4);
  await win.getByRole('tab', { name: 'Chain', exact: true }).click();

  // Changed, it is the player's: the flight stays as it is, and is offered again.
  const plan = () => page.evaluate(() => JSON.stringify((window as any).sendit.store.get().plan));
  const was = await plan();
  await win.getByRole('button', { name: 'Remove stop 5' }).click();
  await expect.poll(bodies).toEqual(flown.slice(0, 4));
  await expect(win.locator('.pl-chain-sum')).toContainText('Whole chain');
  const offer = win.locator('.pl-tour-offer');
  await expect(offer).toContainText('Your flight passes planets 4 times');
  // Its departure is past: no chain can leave then.
  await expect(use).toBeEnabled();
  await use.click();
  await expect(win.locator('.pl-apply-out')).toContainText('your flight is past that');
  expect(await plan()).toBe(was);
  await offer.getByRole('button', { name: /^Show your flight/ }).click();
  await expect.poll(bodies).toEqual(flown);
  await expect(win.locator('.pl-chain-sum')).toContainText('Your flight');
  await expect(offer).toBeHidden();
  await win.getByRole('button', { name: 'Undo the last change to the chain' }).click();
  await expect.poll(bodies).toEqual(flown.slice(0, 4));
  expect(errors).toEqual([]);
});
