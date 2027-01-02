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
test.use({ orbitGlow: true, drawing: 'full' });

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

/** After `act` the glow moves again, which nothing but a wake makes it do (the safety net draws full frames only). */
async function wakes(page: Page, act: () => Promise<unknown>): Promise<void> {
  await rest(page);
  const a = await counts(page);
  await act();
  await page.waitForFunction((n) => (window as any).sendit.glow.frames() > n, a.glow, { timeout: 30_000 });
}

// (Two tests: the map takes 10 s to come to rest before each sign of use, and all in one took over a minute on CI, #463.)
test('left alone, the page stops drawing with the orbits animated, and the pointer and the wheel wake it', async ({ page }) => {
  await open(page);
  await rest(page);
  await still(page, 12_000); // (one of the safety net's frames in it: that must not wake the map)
  await wakes(page, () => page.mouse.move(600, 400)); // the pointer
  await wakes(page, () => page.mouse.wheel(0, 120)); // the wheel
});

test('at rest, a key, a change of the state and a new size wake the map', async ({ page }) => {
  await open(page);
  await wakes(page, () => page.keyboard.press('Shift')); // a key
  await wakes(page, () => page.evaluate(() => { const { store, bodies } = (window as any).sendit; store.set({ focus: bodies.indexOf('moon') }); })); // a change of the state
  await wakes(page, () => page.setViewportSize({ width: 1100, height: 700 })); // a new size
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

test('open windows do not keep the map awake: Settings with its performance text, the planner', async ({ page }) => {
  await open(page);
  for (const id of ['map', 'settings'] as const) {
    await (await openWindow(page, id)).evaluate((e) => { for (const d of e.querySelectorAll('details')) d.open = true; });
  }
  await expect(page.locator('.perf')).toContainText('fps');
  const pl = await openWindow(page, 'planner');
  await pl.getByRole('tab', { name: 'Flyby chain' }).click();
  await pl.getByRole('tab', { name: 'Tisserand Graph', exact: true }).click();
  await expect(pl.locator('.pl-legplots')).toHaveAttribute('data-state', 'ready', { timeout: 60_000 });
  await pl.getByRole('button', { name: 'Explore', exact: true }).click();
  await page.mouse.move(2, 2);
  await rest(page);
  await still(page, 12_000);
});
