/**
 * The flight as planned beside the one expected now (#351), on a flight under way to Jupiter that misses Venus: worked out from an
 * older link, shown at Venus, switched off and on, handed to Correct course, kept through the correction and a reload.
 */
import { CHAIN_LINK, EARLY_LINK } from '../src/app/owner-chain-fixture';
import { expect, test, type Page } from './test';
import { openWindow, unfold } from './windows';

test.skip(({ browserName }) => browserName === 'firefox', 'runs in Chromium and WebKit');
test.use({ viewport: { width: 1600, height: 1000 } });

const VIEW = '&v=1~venus~in:venus~884092232.252~6~1~1.1837~1.1891~27.2568~0~';
const S = (page: Page) => page.evaluate(() => {
  const w = (window as any).sendit, s = w.store.get();
  return { state: s.plannedState, burns: s.plan.burns.length, profile: JSON.stringify(s.profile), pairs: w.pairs().map((p: any) => ({ body: p.planned.body, altitude: p.planned.altitude, now: p.now?.altitude ?? null, onPlan: !!p.off?.onPlan })) };
});
const ready = async (page: Page) => {
  await page.waitForFunction(() => {
    const w = (window as any).sendit, s = w?.store.get();
    return s && s.plannedState === 'ready' && s.replay?.plan === s.plan && s.replay.preview === null && s.replayStatus === 'idle';
  }, null, { timeout: 120_000 });
};

test('a flight that misses Venus shows where it was planned to pass, and corrects toward it', async ({ page }) => {
  test.setTimeout(420_000);
  await page.goto(`http://localhost:4173/${CHAIN_LINK}${VIEW}`);
  await ready(page);
  const was = await S(page);
  expect(was.pairs.map((p: any) => p.body)).toEqual(['venus', 'earth', 'earth', 'mars', 'jupiter']);
  expect(was.pairs[0].onPlan).toBe(false);

  // Both passes at Venus, in words on the map. (The link's view is of the whole flight, where the two are one point.)
  await page.evaluate(() => (window as any).sendit.camera.setDistance(1.6e9, true));
  const ring = page.locator('.label.planned-pass .text').filter({ hasText: 'Planned Venus' });
  await expect(ring).toHaveText(/^Planned Venus pass: 12,6\d\d km alt, /);
  await expect(page.locator('.label .text', { hasText: /^Venus pass now: 52\d,\d{3} km alt.* km off plan$/ })).toBeVisible();

  // One switch.
  const show = async (on: boolean) => {
    const map = await openWindow(page, 'map');
    await unfold(map, 'Flight path');
    const box = map.locator('#show-profile');
    await expect(box).toBeChecked({ checked: !on });
    await box.setChecked(on);
    await map.locator('.fw-close').click(); // it covers the pass
  };
  await show(false);
  await expect(ring).toBeHidden();
  await expect(page.locator('.label .text', { hasText: /^Periapsis 52\d,\d{3} km alt/ })).toBeVisible();
  await show(true);
  await expect(ring).toBeVisible();

  // From the mark, the numbers and Correct course with that pass chosen.
  await ring.click();
  const pop = page.locator('.tap-pop');
  await expect(pop.locator('.pass-now')).toContainText('12,6');
  await pop.getByRole('button', { name: 'Correct course for this pass…' }).click();
  const pl = page.locator('.planner');
  await expect(pl.locator('select[title="The pass to aim for"] option:checked')).toContainText('Venus');
  await expect(pl.locator('.pl-pass')).toContainText('off plan');
  await unfold(pl, 'The flight as planned');
  await expect(pl.locator('.pl-planlist tbody tr')).toHaveCount(5);

  // The correction brings the pass back; what was planned stays what it was.
  await pl.getByRole('button', { name: 'Work out a correction' }).click();
  await pl.getByRole('button', { name: /^Add (this correction|it anyway)$/ }).click({ timeout: 180_000 });
  await ready(page);
  const after = await S(page);
  expect(after.burns).toBe(was.burns + 1);
  expect(after.profile).toBe(was.profile);
  expect(after.pairs[0].onPlan).toBe(true);
  await expect(pl.locator('.pl-pass')).toContainText('On plan');

  // Also from the address bar alone.
  await page.waitForFunction(() => /&r=/.test(location.hash));
  const link = page.url();
  await page.evaluate(() => localStorage.clear());
  await page.goto('about:blank');
  await page.goto(link);
  await ready(page);
  expect((await S(page)).profile).toBe(was.profile);

  // Taken away it stays away.
  await page.locator('.cb-course').click();
  await unfold(pl, 'The flight as planned');
  await pl.getByRole('button', { name: 'Forget it' }).click();
  await expect(ring).toBeHidden();
  expect((await S(page)).state).toBe('none');
});

test('a pass at the planned height that comes early and leaves for elsewhere is not on plan', async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto(`http://localhost:4173/${EARLY_LINK}&v=1~venus~in:venus~885395714.365~4~1~1.1237~0.7662~26.5038~5~`);
  await ready(page);
  expect((await S(page)).pairs[0].onPlan).toBe(false);
  await page.evaluate(() => (window as any).sendit.camera.setDistance(2e8, true));
  await expect(page.locator('.label .text', { hasText: /^Venus pass now: 12,869 km alt.* · 9 h early, leaves 2\d0 m\/s off plan$/ })).toBeVisible();
  await page.locator('.cb-course').click();
  const pl = page.locator('.planner');
  await expect(pl.locator('.pl-pass')).toContainText('9 h early, leaves');
  await unfold(pl, 'The flight as planned');
  await expect(pl.locator('.pl-planlist tbody tr').first()).toContainText('9 h early, leaves');
  await expect(pl.locator('.pl-rest')).toContainText('Correct for Venus again');
});
