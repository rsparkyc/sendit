/** A flight opened from a link is plotted on the Flyby chain tab, pass by pass, and a chain of the player's own is left alone. */
import { expect, test } from './test';
import { TOUR_LINK } from '../src/app/tour-fixture';
import { settled } from './flight';
import { measure } from './orbit-map';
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

test('the legs on the Tisserand Graph are joined in order, and those off the map are at its edge', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => {
    const ask = window.requestAnimationFrame.bind(window);
    (window as any).framesAsked = 0;
    window.requestAnimationFrame = (f) => { (window as any).framesAsked++; return ask(f); };
  });
  await page.goto(`${BASE}/${TOUR_LINK}`);
  await settled(page);
  const win = await openWindow(page, 'planner');
  await win.getByRole('tab', { name: 'Flyby chain' }).click();
  await expect(win.locator('.pl-chain-map .pl-leg')).toHaveCount(4);
  await win.getByRole('tab', { name: 'Tisserand Graph' }).click();
  const where = win.locator('.pl-where'), text = where.locator('.pl-where-text'), light = where.locator('.pl-run path');
  await expect(where.locator('.pl-map-leg')).toHaveCount(4);
  await expect(where.locator('.pl-way')).toHaveCount(3);
  // A light runs along the three passes, once; then nothing moves, and the page comes to rest.
  await expect(light).toHaveCount(3);
  await expect(light).toHaveCount(0);
  await page.waitForFunction(() => (window as any).sendit.atRest(), null, { timeout: 60_000, polling: 200 });
  const asked = () => page.evaluate(() => (window as any).framesAsked as number);
  const was = await asked();
  await page.waitForTimeout(3000);
  expect(await asked(), 'animation frames asked for').toBe(was);
  expect(await page.evaluate(() => document.querySelector('.pl-where')!.getAnimations({ subtree: true }).length)).toBe(0);

  // The same chain with a leg 1 that comes close to the Sun, and legs 3 and 4 that escape it at nearly one distance.
  await page.evaluate(() => {
    const { where } = (window as any).sendit.planner.chainUi, { ids, result } = where.chain, real = where.update.bind(where);
    // (The tab works its chain out anew now and then: with these legs each time.)
    where.update = (ids: string[], r: any, why: string, answer: string) => real(ids, r && {
      ...r,
      legs: r.legs.map((l: any, i: number) => {
        const k = [0.3, 1, 1.5, 1.5][i], v = (r.states[i] as number[]).slice(3, 6);
        return k === 1 ? l : { ...l, arc: undefined, v1: v.map((x) => x * k) };
      }),
    }, why, answer);
    where.update(ids, result, '', 'now');
  });
  await expect(where.locator('.pl-map-leg')).toHaveCount(4);
  await expect(where.locator('.pl-map-leg[data-off]')).toHaveCount(3);
  for (const large of [false, true]) {
    if (large) await where.getByRole('button', { name: 'Enlarge' }).click();
    for (const [leg, off, says] of [[1, 'left', 'Off the map: closer to the Sun than it goes'], [3, 'up', 'Off the map: it leaves the Sun’s pull'], [4, 'up', 'no farthest point']] as const) {
      const [m] = await measure(where, [`.pl-map-leg[data-leg="${leg}"] circle`]);
      await expect(where.locator(`.pl-map-leg[data-leg="${leg}"]`)).toHaveAttribute('data-off', off);
      await page.mouse.move(...m.at);
      await expect(text).toContainText(`Leg ${leg}, as flown`);
      await expect(text).toContainText(says);
      // (The pass that leads to it, once; from leg 1 the one that leaves it.)
      await expect(light).toHaveCount(1);
      await expect(light).toHaveCount(0);
    }
  }
  // A click does nothing on a path that escapes, and chooses the orbit of the other.
  const plan = where.getByRole('button', { name: 'Plan this leg' });
  const [out, low] = await measure(where, ['.pl-map-leg[data-leg="3"] circle', '.pl-map-leg[data-leg="1"] circle']);
  await page.mouse.click(...out.at);
  await expect(where.locator('.pl-chosen')).toHaveCount(0);
  await expect(plan).toBeDisabled();
  await page.mouse.click(...low.at);
  await expect(where.locator('.pl-chosen')).toHaveCount(1);
  await expect(plan).toBeEnabled();

  // Without motion, for who asked for that.
  await expect(light).toHaveCount(0);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.mouse.move(...out.at);
  await expect(text).toContainText('Leg 3, as flown');
  await expect(light).toHaveCount(0);
  expect(errors).toEqual([]);
});
