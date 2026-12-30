/**
 * The flight as planned beside the one expected now (#351), on a flight under way to Jupiter that misses Venus: worked out from an
 * older link, shown at Venus, switched off and on, handed to Correct course, kept through the correction and a reload. And the planned
 * ship at the time cursor, which shows being early or late.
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

test('at the planned time of a pass the planned ship is at the body, and in the Sun\'s frame so is the body\'s planned shadow', async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto(`http://localhost:4173/${EARLY_LINK}&v=1~venus~in:venus~884900000~4~1~1.1237~0.7662~20~~`);
  await ready(page);
  const view = () => page.evaluate(() => { const s = (window as any).sendit.store.get(); return { frame: s.frame, focus: s.focus, now: s.now, node: s.selectedNode, burns: s.plan.burns.length }; });
  const cursor = () => page.evaluate(() => { const w = (window as any).sendit; return w.store.get().t - w.pairs()[0].planned.t; });
  const was = await view();
  expect(Math.abs(await cursor())).toBeGreaterThan(86400);

  // From the pass to its planned time, and nothing else changes.
  await page.locator('.label .text', { hasText: /^Venus pass now/ }).click();
  await page.locator('.tap-pop').getByRole('button', { name: 'Look at its planned time' }).click();
  await expect(page.locator('.tap-pop')).toBeHidden();
  expect(await cursor()).toBe(0);
  expect(await view()).toEqual(was);

  // The planned ship is there, with the time the pass's own label says.
  const ship = page.locator('.label.planned-ship .text');
  await expect(ship).toHaveText(/^Planned ship · yours is [\d,]+ km (ahead|away), 9 h early at Venus$/);
  await expect(page.locator('.label .text', { hasText: /^Venus pass now: .* · 9 h early, leaves/ })).toBeVisible();
  // (Polled: the ship is placed by the next frame drawn.)
  const off = () => page.evaluate(() => {
    const w = (window as any).sendit, s = w.store.get(), n = w.bodies.length, v = w.bodies.indexOf('venus'), p = new Float64Array(3 * n), q = new Float64Array(3 * n);
    w.eph.evaluate(s.t, p, q);
    const x = w.profileMap.ship.state;
    return Math.hypot(x[0] - p[3 * v], x[1] - p[3 * v + 1], x[2] - p[3 * v + 2]) - Math.hypot(...w.pairs()[0].planned.at);
  });
  await expect.poll(async () => Math.abs(await off())).toBeLessThan(5e3); // (at its closest point, to 5 km of some 19,000)

  // In the Sun's frame Venus is on its planned shadow, and the expected one is where it was 9 h before.
  await expect(page.locator('.label.body-shadow')).toHaveCount(0);
  await page.evaluate(() => { const w = (window as any).sendit; w.store.set({ frame: { kind: 'inertial', center: w.bodies.indexOf('sun') } }); w.camera.setDistance(4e9, true); });
  await expect(page.locator('.label.body-shadow.expected .text')).toHaveText('Venus when you pass · 9 h early');
  await expect(page.locator('.label.body-shadow.planned .dot')).toBeVisible();
  const spot = (key: string) => page.locator(`.label${key}`).evaluate((e) => { const m = /translate\(([-\d.]+)px, ([-\d.]+)px\)/.exec((e as HTMLElement).style.transform)!; return [Number(m[1]), Number(m[2])]; });
  const venus = await page.evaluate(() => (window as any).sendit.bodies.indexOf('venus'));
  const apart = async (key: string) => { const [a, b] = [await spot(key), await spot(`[data-key="${venus}"]`)]; return Math.hypot(a[0] - b[0], a[1] - b[1]); };
  await expect.poll(() => apart('.body-shadow.planned')).toBeLessThan(1);
  await expect.poll(() => apart('.body-shadow.expected')).toBeGreaterThan(60);

  // From far off the two are one mark that says the same.
  await page.evaluate(() => (window as any).sendit.camera.setDistance(4e11, true));
  await expect(page.locator('.label.body-shadow')).toHaveCount(1);
  await expect(page.locator('.label.body-shadow.both .text')).toHaveText('Venus when you pass · 9 h early');

  // What is planned goes with its switch; where the pass is stays.
  await page.evaluate(() => (window as any).sendit.camera.setDistance(4e9, true));
  const map = await openWindow(page, 'map');
  await unfold(map, 'Flight path');
  await map.locator('#show-profile').setChecked(false);
  await map.locator('.fw-close').click(); // (names under a window are not drawn)
  await expect(ship).toHaveCount(0);
  await expect(page.locator('.label.body-shadow')).toHaveCount(1);
  await expect(page.locator('.label.body-shadow.expected .text')).toHaveText('Venus when you pass');
});
