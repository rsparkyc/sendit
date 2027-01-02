/**
 * The Sun's light (src/app/sun-fx.ts) in the built site, Chromium: the glare is on with a far Sun in view, gone with
 * the Sun behind Earth, and gives way to the corona and prominences as the disc grows; what moves is redrawn at a low
 * rate, and only up close. Screenshots go to $SUN_SHOTS (default test-results/sun-fx) for a human to look at:
 * sun-desktop-<beside|eclipse|deep>.png and sun-disc-<radius in px>.png.
 */
import { expect, test, type JSHandle, type Page } from './test';
import { frames } from './view';

const BASE = process.env.PW_BASE_URL ?? 'http://localhost:4173';
const SHOTS = process.env.SUN_SHOTS ?? 'test-results/sun-fx';
const R = 6_371_000;

test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium only (cosmetic layer)');
test.use({ drawing: 'full' }); // (the Sun's pixels are read)

async function open(page: Page): Promise<void> {
  page.on("pageerror", (e) => console.log("PAGEERR", e.message));
  page.on("console", (m) => m.type() === "error" && console.log("CONSOLE", m.text()));
  await page.goto(`${BASE}/#t=0&frame=in:earth&focus=earth&dist=2e7`);
  await page.waitForFunction(() => {
    const s = (window as any).sendit;
    return s && s.store.get().loadingTarget === null && s.metrics.frameIntervalMs > 0 && (window as any).senditSunFx;
  }, null, { timeout: 120_000 });
}

/** Camera at `dist` from Earth on the far side from the Sun, looking at Earth; `tilt` (rad) lifts it off the Sun line. */
async function view(page: Page, dist: number, tilt: number): Promise<void> {
  await page.evaluate(([dist, tilt]) => {
    const s = (window as any).sendit;
    const ids: string[] = s.bodies;
    const pos = new Float64Array(3 * ids.length);
    s.eph.evaluate(s.store.get().t, pos, null);
    const a = ids.indexOf('earth'), b = ids.indexOf('sun');
    const d = [pos[3 * b] - pos[3 * a], pos[3 * b + 1] - pos[3 * a + 1], pos[3 * b + 2] - pos[3 * a + 2]];
    const m: number[] = s.frameAxes();
    const [x, y, z] = [0, 1, 2].map((r) => m[3 * r] * d[0] + m[3 * r + 1] * d[1] + m[3 * r + 2] * d[2]);
    s.camera.azimuth = Math.atan2(y, x) + Math.PI;
    s.camera.elevation = -Math.atan2(z, Math.hypot(x, y)) + tilt;
    s.camera.setDistance(dist, true);
  }, [dist, tilt] as const);
  await page.waitForTimeout(1500);
  await frames(page, 1);
}

const state = (page: Page) => page.evaluate(() => ({ ...(window as any).senditSunFx.state }));

async function check(page: Page, device: string): Promise<void> {
  await view(page, 3.2 * R, 0.33);
  const beside = await state(page);
  await page.screenshot({ path: `${SHOTS}/sun-${device}-beside.png` });
  expect(beside.visible).toBeGreaterThan(0.99);
  expect(beside.flare).toBeGreaterThan(0.3);
  await view(page, 3.2 * R, 0);
  const eclipse = await state(page);
  await page.screenshot({ path: `${SHOTS}/sun-${device}-eclipse.png` });
  expect(eclipse.visible).toBe(0);
  expect(eclipse.flare).toBe(0);
  await view(page, 3e9, 0.05);
  await page.screenshot({ path: `${SHOTS}/sun-${device}-deep.png` });
}

test('desktop: flare with the Sun in view, none behind Earth', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page);
  await check(page, 'desktop');
  expect(errors).toEqual([]);
});

/** Look at the Sun with its disc `px` CSS px in radius on screen. */
async function atSun(page: Page, px: number): Promise<void> {
  await page.evaluate((px) => {
    const w = (window as any).sendit, sun = w.bodies.indexOf('sun');
    w.store.set({ paused: true, focus: sun, frame: { kind: 'inertial', center: sun } });
    const f = w.scene.lens().f;
    w.camera.setDistance(6.957e8 * Math.hypot(1, f / px), true);
  }, px);
  await expect.poll(async () => (await state(page)).sunPx).toBeCloseTo(px, 0);
}
/** The canvas, r + g + b per pixel, with what moves on the Sun held at `phase` s. It stays in the page: to get a million numbers out took 5 s on a CI runner. */
const pixels = (page: Page, phase: number): Promise<JSHandle<Uint16Array>> => page.evaluateHandle((phase) => {
  const w = (window as any).sendit, fx = (window as any).senditSunFx, held = fx.hold;
  fx.hold = phase;
  w.scene.redraw(); // the drawing buffer is only readable right after a draw
  fx.hold = held;
  const gl = w.scene.renderer.domElement as HTMLCanvasElement, c = document.createElement('canvas');
  c.width = gl.width; c.height = gl.height;
  const g = c.getContext('2d')!;
  g.drawImage(gl, 0, 0);
  const d = g.getImageData(0, 0, c.width, c.height).data, out = new Uint16Array(d.length / 4);
  for (let i = 0; i < out.length; i++) out[i] = d[4 * i] + d[4 * i + 1] + d[4 * i + 2];
  return out;
}, phase);
/** Frames drawn over `ms` or, as a slow runner measures it, somewhat longer (`s`, seconds): full ones, and those that only moved the Sun's prominences. */
async function framesOver(page: Page, ms: number): Promise<{ full: number; sun: number; s: number }> {
  const read = () => page.evaluate(() => [(window as any).sendit.renders(), (window as any).sendit.sunFrames(), performance.now()]);
  const a = await read();
  await page.waitForTimeout(ms);
  const b = await read();
  return { full: b[0] - a[0], sun: b[1] - a[1], s: (b[2] - a[2]) / 1000 };
}

test('from a bright star to a disc with a corona and prominences, without a jump', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page);
  let last: { flare: number; corona: number; prominences: number } | null = null;
  for (const px of [3, 7, 10, 14, 19, 26, 36, 50, 70, 100, 250]) {
    await atSun(page, px);
    const s = await state(page);
    if (px <= 7) expect([s.flare, s.corona, s.prominences]).toEqual([1, 0, 0].map((v) => expect.closeTo(v, 2)));
    if (px >= 36) expect(s.flare, `no glare or ghosts at ${px} px`).toBe(0);
    if (px >= 100) expect([s.corona, s.prominences]).toEqual([1, 1]);
    if (last) for (const k of ['flare', 'corona', 'prominences'] as const) expect(Math.abs(s[k] - last[k]), `${k} at ${px} px`).toBeLessThan(0.45);
    last = s;
    await page.screenshot({ path: `${SHOTS}/sun-disc-${px}.png` });
  }
  // The picture follows the phase alone.
  const a = await pixels(page, 20), again = await pixels(page, 20), later = await pixels(page, 60);
  const changed = (b: JSHandle<Uint16Array>) => a.evaluate((a, b) => a.reduce((n, v, i) => n + (Math.abs(v - b[i]) > 12 ? 1 : 0), 0), b);
  expect(await changed(again)).toBe(0);
  expect(await changed(later)).toBeGreaterThan(50);
});

test('an idle page draws the Sun at a low rate up close, and not at all otherwise', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page);
  await atSun(page, 5);
  await page.waitForTimeout(3000); // (textures, paths)
  expect((await framesOver(page, 2000)).sun, 'far away').toBe(0);
  await atSun(page, 200);
  await page.waitForTimeout(3000);
  const near = await framesOver(page, 3000);
  expect(near.sun, 'it moves').toBeGreaterThan(0);
  expect(near.sun, 'at 15 frames a second at most').toBeLessThanOrEqual(near.s * 15 + 5);
  expect(near.full, 'only the idle heartbeat').toBeLessThanOrEqual(near.s + 3);
  await page.evaluate(() => { (window as any).senditSunFx.hold = 20; });
  await frames(page, 1); // (the next full frame sees it)
  expect((await framesOver(page, 2000)).sun, 'held').toBe(0);
  await page.evaluate(() => { (window as any).senditSunFx.hold = null; });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await frames(page, 1);
  expect((await framesOver(page, 2000)).sun, 'reduced motion').toBe(0);
});
