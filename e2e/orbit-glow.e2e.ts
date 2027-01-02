/**
 * "Animate orbits" (src/app/orbit-glow.ts): the glow traveling along the orbit lines is drawn by cheap frames that only
 * move it, none while every line pauses or with the toggle off, and the choice and the reduced-motion default hold.
 * The glow's clock is held at given times (sendit.glow.hold), so nothing here depends on wall time passing.
 */
import { expect, test, type JSHandle, type Page } from './test';
import { settled } from './flight';
import { openWindow, unfold } from './windows';

const BASE = 'http://localhost:4173';

test.skip(({ browserName }) => browserName !== 'chromium', 'rendering checks run in Chromium');
test.use({ orbitGlow: true, drawing: 'full' }); // (the lines' pixels are read)

async function open(page: Page): Promise<void> {
  await page.goto(`${BASE}/`);
  await page.waitForFunction(() => {
    const s = (window as any).sendit?.store.get();
    return s && s.replay && s.replay.plan === s.plan && s.replayStatus === 'idle' && s.replay.preview === null && s.loadingTarget === null;
  }, null, { timeout: 120_000 });
  await page.evaluate(() => (window as any).sendit.store.set({ paused: true }));
  await page.waitForFunction(() => (window as any).sendit.camera.settled(), null, { timeout: 30_000 });
}
const glowOn = (page: Page): Promise<boolean> => page.evaluate(() => (window as any).sendit.glow.on());
async function showMapFolds(page: Page): Promise<void> {
  const win = await openWindow(page, 'map');
  await unfold(win, 'Orbit lines');
  await unfold(win, 'Axes and planes');
}
const toggle = (page: Page) => page.locator('#animate-orbits');

/** Hold the glow at wall time `s`, let the loop draw it, and read the canvas (r + g + b per pixel). It stays in the page: to get a million numbers out took 5 s on a CI runner. */
async function heldAt(page: Page, s: number): Promise<{ frames: number; data: JSHandle<Uint16Array> }> {
  const h = await page.evaluateHandle(async (at) => {
    const w = (window as any).sendit;
    w.glow.hold(at);
    for (let i = 0; i < 4; i++) await new Promise((r) => requestAnimationFrame(r));
    w.scene.redraw(); // the drawing buffer is only readable right after a draw
    const gl = w.scene.renderer.domElement as HTMLCanvasElement;
    const c = document.createElement('canvas');
    c.width = gl.width; c.height = gl.height;
    const g = c.getContext('2d')!;
    g.drawImage(gl, 0, 0);
    const px = g.getImageData(0, 0, c.width, c.height).data;
    const data = new Uint16Array(px.length / 4);
    for (let i = 0; i < data.length; i++) data[i] = px[4 * i] + px[4 * i + 1] + px[4 * i + 2];
    return { frames: w.glow.frames() as number, data };
  }, s);
  return { frames: await h.evaluate((x) => x.frames), data: await h.evaluateHandle((x) => x.data) };
}
/**
 * Whether a frame that only moves the glow draws it at wall time `s`. A full frame draws the glow too and is not counted
 * (#209): one is due when a second has passed since the last, which a slow runner easily takes between two calls, or when
 * something has loaded. So the glow is moved right after a full frame, and a hair further if another full one comes first.
 */
async function glowFrameAt(page: Page, s: number): Promise<boolean> {
  return page.evaluate(async (at) => {
    const w = (window as any).sendit;
    const frame = () => new Promise((r) => requestAnimationFrame(r));
    for (let i = 0; i < 20; i++) {
      const before = w.renders();
      while (w.renders() === before) await frame();
      const full = w.renders(), glow = w.glow.frames();
      w.glow.hold(at + i * 1e-6);
      while (w.renders() === full && w.glow.frames() === glow) await frame();
      if (w.glow.frames() > glow) return true;
    }
    return false;
  }, s);
}
const changed = (a: JSHandle<Uint16Array>, b: JSHandle<Uint16Array>) => a.evaluate((a, b) => a.reduce((n, v, i) => n + (Math.abs(v - b[i]) > 12 ? 1 : 0), 0), b);

test('the glow moves along the lines, pauses, and stops with the toggle', async ({ page }) => {
  await open(page);
  expect(await glowOn(page)).toBe(true);
  // Only the trajectory, so all that is lit belongs to one cycle; nothing may be pending once its paths are drawn.
  await page.evaluate(() => { const w = (window as any).sendit; for (const b of w.bodies) w.viewSettings.pathModes[b] = 'hide'; w.store.set({ focus: w.bodies.indexOf('earth') }); });
  // 5 days in low orbit: 81 revolutions, of which Auto draws the first few bright and the rest faint.
  await page.evaluate(() => { const e = (window as any).sendit.editor; e.selectMission('sandbox'); e.setDuration(5 * 86400); });
  await settled(page);
  await page.evaluate(() => { const w = (window as any).sendit; w.store.set({ paused: true, focus: w.bodies.indexOf('earth') }); w.camera.setDistance(2.4e7, true); });
  await page.waitForTimeout(1500);
  // A jump of the held clock far past the last cycle starts a new one at that time. The head is on the faint revolutions, the 40th and the 50th.
  await heldAt(page, 1e6);
  expect(await glowFrameAt(page, 1e6 + 12), 'a frame per glow position').toBe(true);
  const a = await heldAt(page, 1e6 + 12);
  expect(await glowFrameAt(page, 1e6 + 15), 'a frame per glow position').toBe(true);
  const b = await heldAt(page, 1e6 + 15);
  // Held in the pause (the head runs for 24.3 s, its tail is gone 3 s later, and 3 s on the next pass begins): dark, and no more glow frames.
  const dark = await heldAt(page, 1e6 + 28.5);
  const still = await heldAt(page, 1e6 + 28.6);
  expect(still.frames).toBe(dark.frames);
  expect(await changed(dark.data, still.data)).toBe(0);
  expect(await changed(a.data, dark.data), 'lit pixels').toBeGreaterThan(500);
  expect(await changed(a.data, b.data), 'the glow has moved').toBeGreaterThan(500);
  // Toggle off: no glow frames on the real clock, and the flight's lines are at their full opacity again.
  const bright = () => page.evaluate(() => (window as any).sendit.scene.trajectory.material.opacity as number);
  expect(await bright()).toBeCloseTo(0.4, 6);
  await page.evaluate(() => (window as any).sendit.glow.hold(null));
  await showMapFolds(page);
  await toggle(page).uncheck();
  expect(await glowOn(page)).toBe(false);
  expect(await bright()).toBeCloseTo(0.9, 6);
  await page.waitForTimeout(500);
  const f0 = await page.evaluate(() => [(window as any).sendit.glow.frames(), (window as any).sendit.renders(), performance.now()]);
  await page.waitForTimeout(2000);
  const f1 = await page.evaluate(() => [(window as any).sendit.glow.frames(), (window as any).sendit.renders(), performance.now()]);
  expect(f1[0]).toBe(f0[0]);
  expect(f1[1] - f0[1], 'only the idle heartbeat, once a second').toBeLessThanOrEqual((f1[2] - f0[2]) / 1000 + 2);
  // The choice is kept.
  await page.reload();
  await open(page);
  expect(await glowOn(page)).toBe(false);
});

test('off by default under reduced motion, and an explicit choice wins', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open(page);
  expect(await glowOn(page)).toBe(false);
  await showMapFolds(page);
  await expect(toggle(page)).not.toBeChecked();
  // Saving another setting is not a choice about this one.
  await page.locator('#show-axis').check();
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await expect(toggle(page)).toBeChecked();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(toggle(page)).not.toBeChecked();
  await toggle(page).check();
  await page.reload();
  await open(page);
  expect(await glowOn(page)).toBe(true);
});
