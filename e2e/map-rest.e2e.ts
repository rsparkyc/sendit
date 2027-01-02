/**
 * An open page that nobody uses draws nothing (src/app/map-loop.ts), also with "Animate orbits" on: some seconds after the last sign of use
 * the map comes to rest, and every kind of change wakes it. What is counted are the frames drawn and the animation frames the page asks for,
 * not CPU time.
 */
import { expect, test, type Page } from './test';
import { settled } from './flight';
import { openWindow } from './windows';

const BASE = 'http://localhost:4173';

test.skip(({ browserName }) => browserName !== 'chromium', 'rendering checks run in Chromium');
test.use({ orbitGlow: true });

interface Counts { full: number; glow: number; asked: number; s: number }
const counts = (page: Page): Promise<Counts> => page.evaluate(() => {
  const w = (window as any).sendit;
  return { full: w.renders(), glow: w.glow.frames(), asked: (window as any).framesAsked, s: performance.now() / 1000 };
});
/** Wait until the map rests: it does by itself, however long loading took. */
const rest = (page: Page) => page.waitForFunction(() => (window as any).sendit.atRest(), null, { timeout: 90_000, polling: 200 });

async function open(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const ask = window.requestAnimationFrame.bind(window);
    (window as any).framesAsked = 0;
    window.requestAnimationFrame = (f) => { (window as any).framesAsked++; return ask(f); };
  });
  await page.goto(`${BASE}/`);
  await settled(page);
  await page.evaluate(() => (window as any).sendit.store.set({ paused: true }));
}
/** The map's own size in pixels. */
const buffer = (page: Page) => page.evaluate(() => (window as any).sendit.scene.renderer.domElement.width as number);
/** What is drawn while the page is left alone at rest: nothing but, every 10 s, the safety net's one frame. */
async function still(page: Page, ms: number): Promise<void> {
  const a = await counts(page);
  await page.waitForTimeout(ms);
  const b = await counts(page);
  expect(await page.evaluate(() => (window as any).sendit.atRest()), 'still at rest').toBe(true);
  expect(b.glow - a.glow, 'frames of the glow').toBe(0);
  expect(b.asked - a.asked, 'animation frames asked for').toBe(0);
  expect(b.full - a.full, 'full frames').toBeLessThanOrEqual(Math.ceil((b.s - a.s) / 10));
}

test('left alone, the page stops drawing with the orbits animated, and every sign of use wakes it', async ({ page }) => {
  await open(page);
  await rest(page);
  await still(page, 12_000); // (one of the safety net's frames in it: that must not wake the map)

  /** After `act` the glow moves again, which nothing but a wake makes it do (the safety net draws full frames only). */
  const wakes = async (act: () => Promise<unknown>) => {
    await rest(page);
    const a = await counts(page);
    await act();
    await page.waitForFunction((n) => (window as any).sendit.glow.frames() > n, a.glow, { timeout: 30_000 });
  };
  await wakes(() => page.mouse.move(600, 400)); // the pointer
  await wakes(() => page.mouse.wheel(0, 120)); // the wheel
  await wakes(() => page.keyboard.press('Shift')); // a key
  await wakes(() => page.evaluate(() => { const { store, bodies } = (window as any).sendit; store.set({ focus: bodies.indexOf('moon') }); })); // a change of the state
  await wakes(() => page.setViewportSize({ width: 1100, height: 700 })); // a new size
});

test('at rest, a change that wakes nothing by itself is drawn all the same, and the glow goes on from where it stopped', async ({ page }) => {
  await open(page);
  await rest(page);
  const at = () => page.evaluate(() => { const w = (window as any).sendit; return { clock: w.scene.clock as number, level: w.scene.glowLevel.value as number }; });
  const before = await at();
  expect(before.level).toBe(0);
  // The camera alone: no input, no change of the store.
  const n = (await counts(page)).full;
  await page.evaluate(() => { (window as any).sendit.camera.azimuth += 0.3; });
  await page.waitForFunction((k) => (window as any).sendit.renders() > k, n, { timeout: 5000 });
  // The animations' clock stood still all the while, and goes on by no more than the time since.
  const t0 = await page.evaluate(() => performance.now());
  await page.waitForFunction((c) => (window as any).sendit.scene.clock > c, before.clock);
  const after = await page.evaluate(() => ({ clock: (window as any).sendit.scene.clock as number, now: performance.now() }));
  expect(after.clock - before.clock).toBeLessThan((after.now - t0) / 1000 + 5);
});

test('at rest, a screen with other pixels gives the map as many', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 640 });
  await open(page);
  const cdp = await page.context().newCDPSession(page);
  const screen = (deviceScaleFactor: number) => cdp.send('Emulation.setDeviceMetricsOverride', { width: 1000, height: 640, deviceScaleFactor, mobile: false });
  for (const ratio of [2, 1]) {
    await rest(page);
    const n = (await counts(page)).full;
    await screen(ratio);
    await expect.poll(() => buffer(page)).toBe(1000 * ratio);
    await page.waitForFunction((k) => (window as any).sendit.renders() > k, n);
  }
});

/**
 * Whether the window has the focus, as the page sees it. Playwright's pages always have it, so the other specs are never in
 * low power; here the page is told otherwise.
 */
const focus = (page: Page, on: boolean) => page.evaluate((x) => {
  document.hasFocus = () => x;
  window.dispatchEvent(new Event(x ? 'focus' : 'blur'));
}, on);
const lowPower = (page: Page) => page.evaluate(() => (window as any).sendit.lowPower() as boolean);

test('without the focus the animations stop at once, changes do not start them, and the focus brings them back', async ({ page }) => {
  await open(page);
  await page.mouse.move(600, 400);
  await page.waitForFunction(() => (window as any).sendit.scene.glowLevel.value === 1);
  expect(await lowPower(page), 'an ordinary page').toBe(false);
  const t0 = Date.now();
  await focus(page, false);
  await rest(page);
  expect(Date.now() - t0, 'well before the 8 s after the last use').toBeLessThan(6500);
  expect(await lowPower(page)).toBe(true);
  await still(page, 3000);

  const level = () => page.evaluate(() => (window as any).sendit.scene.glowLevel.value as number);
  const n = (await counts(page)).full;
  await page.evaluate(() => { const { store, bodies } = (window as any).sendit; store.set({ focus: bodies.indexOf('moon') }); });
  await page.waitForFunction((k) => (window as any).sendit.renders() > k, n);
  expect(await level()).toBe(0);
  await rest(page);

  const clock = () => page.evaluate(() => (window as any).sendit.scene.clock as number);
  const at = await clock();
  await focus(page, true);
  await page.waitForFunction(() => (window as any).sendit.scene.glowLevel.value > 0);
  expect(await clock() - at, 'from the same phase').toBeLessThan(2);
  expect(await lowPower(page)).toBe(false);
});

test('saving power without the focus can be turned off in the Map window, at once, and stays so', async ({ page }) => {
  await open(page);
  const map = await openWindow(page, 'map');
  await map.evaluate((e) => { for (const d of e.querySelectorAll('details')) d.open = true; });
  const box = map.getByRole('checkbox', { name: 'Save power when this window is not in use' });
  await expect(box).toBeChecked();
  await focus(page, false);
  await expect.poll(() => lowPower(page)).toBe(true);
  await box.uncheck();
  await expect.poll(() => lowPower(page)).toBe(false);
  await page.waitForFunction(() => (window as any).sendit.scene.glowLevel.value === 1);
  await page.reload();
  await settled(page);
  await focus(page, false);
  await page.waitForTimeout(500);
  expect(await lowPower(page)).toBe(false);
});

test('without the focus a running clock keeps its rate, in at most 30 frames a second', async ({ page }) => {
  await open(page);
  await page.evaluate(() => (window as any).sendit.togglePlay());
  /** Frames and the flight's seconds in each real one, over some of them. */
  const pace = () => page.evaluate(async () => {
    const w = (window as any).sendit, a = [performance.now(), w.now(), w.renders()];
    await new Promise((f) => setTimeout(f, 3000));
    const s = (performance.now() - a[0]) / 1000;
    return { rate: (w.now() - a[1]) / s, frames: (w.renders() - a[2]) / s };
  });
  const before = await pace();
  await focus(page, false);
  await page.waitForTimeout(1200);
  const away = await pace();
  expect(away.rate).toBeGreaterThan(0.9 * before.rate);
  expect(away.rate).toBeLessThan(1.1 * before.rate);
  expect(away.frames).toBeLessThan(33);
  expect(await page.evaluate(() => (window as any).sendit.atRest())).toBe(false);
});

test('a running clock keeps the map awake, and pausing lets it rest', async ({ page }) => {
  await open(page);
  await rest(page);
  const t = () => page.evaluate(() => (window as any).sendit.now() as number);
  const from = await t();
  await page.evaluate(() => (window as any).sendit.togglePlay());
  await page.waitForFunction((x) => (window as any).sendit.now() > x, from, { timeout: 30_000 });
  await page.waitForTimeout(11_000); // longer than it takes to come to rest
  if (await page.evaluate(() => !(window as any).sendit.store.get().paused)) expect(await page.evaluate(() => (window as any).sendit.atRest())).toBe(false);
  await page.evaluate(() => (window as any).sendit.store.set({ paused: true }));
  await rest(page);
  await still(page, 2000);
});

test('open windows do not keep the map awake: the Map window\'s performance text, the planner', async ({ page }) => {
  await open(page);
  const map = await openWindow(page, 'map');
  await map.evaluate((e) => { for (const d of e.querySelectorAll('details')) d.open = true; });
  const pl = await openWindow(page, 'planner');
  await pl.getByRole('tab', { name: 'Flyby chain' }).click();
  await pl.getByRole('tab', { name: 'Tisserand Graph', exact: true }).click();
  await expect(pl.locator('.pl-legplots')).toHaveAttribute('data-state', 'ready', { timeout: 60_000 });
  await pl.getByRole('button', { name: 'Explore', exact: true }).click();
  await page.mouse.move(2, 2);
  await rest(page);
  await still(page, 12_000);
});
