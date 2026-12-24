/**
 * Zooming the planner's plots with the wheel (Chromium): the dates under the pointer stay there, the range on screen
 * is computed again and is what the Dates line says, the chosen transfer is kept, zooming out goes past the first
 * range and stops at its limits, and neither the window nor the map moves. The Flyby chain's plots do the same.
 * Screenshots go to test-results/planner-zoom/.
 */
import { expect, test, type Locator, type Page } from './test';
import { frames, settleCamera } from './view';

const BASE = 'http://localhost:4173';
const SHOTS = 'test-results/planner-zoom';
const DAY = 86400;

test.skip(({ browserName }) => browserName !== 'chromium', 'UI checks run in Chromium');
test.use({ viewport: { width: 1600, height: 1000 } });

const errors: string[] = [];
test.beforeEach(({ page }) => {
  errors.length = 0;
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/GL Driver Message|GPU stall/.test(m.text())) errors.push(m.text()); });
});
test.afterEach(() => { expect(errors).toEqual([]); });

async function open(page: Page): Promise<Locator> {
  await page.goto(`${BASE}/`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`${BASE}/`);
  await page.waitForFunction(() => {
    const s = (window as any).sendit?.store.get();
    return s && s.replay && s.replay.plan === s.plan && s.replayStatus === 'idle' && s.replay.preview === null && s.loadingTarget === null;
  }, null, { timeout: 120_000 });
  await page.getByRole('button', { name: 'Transfer planner…' }).click();
  const pl = page.locator('.planner');
  await expect(pl).toBeVisible();
  return pl;
}

async function compute(pl: Locator): Promise<void> {
  await pl.getByRole('button', { name: 'Compute porkchop' }).click();
  await expect(pl.locator('.pl-status')).toContainText('transfers in', { timeout: 60_000 });
}

/** Whole CSS px (a wheel event says no more), at a fraction of the plot. */
async function spot(cv: Locator, u: number, v: number): Promise<{ x: number; y: number }> {
  const b = (await cv.boundingBox())!;
  return { x: Math.round(b.x + 76 + u * (b.width - 84)), y: Math.round(b.y + 6 + v * (b.height - 44)) };
}

/** The Transfer plot: dates under a point of the page, dates on its axes, what a px is worth, and what is chosen. */
const plot = (page: Page, at: { x: number; y: number }) => page.evaluate(({ x, y }) => {
  const p = (window as any).sendit.planner;
  const c = p.chart;
  const r = c.canvas.getBoundingClientRect();
  const G = c.geom();
  return {
    dep: G.tx(x - r.left), arr: G.ty(y - r.top),
    range: [...c.view] as number[],
    px: [(c.view[1] - c.view[0]) / G.w, (c.view[3] - c.view[2]) / G.h],
    grid: [c.data.depTimes[0], c.data.depTimes.at(-1), c.data.arrTimes[0], c.data.arrTimes.at(-1)] as number[],
    canvas: [r.x, r.y, r.width, r.height],
  };
}, at);

/** The picture has come to rest, computed for just what is on the axes. */
const drawn = (page: Page) => page.waitForFunction(() => {
  const p = (window as any).sendit.planner;
  return p.chart.view === p.chart.goal && p.computed === p.current && p.zoomJob === null;
}, null, { timeout: 60_000 });

const inputs = (pl: Locator) => pl.locator('.pl-transfer input[type="date"]').evaluateAll((es) => es.map((e) => (e as HTMLInputElement).value));
const iso = (t: number) => new Date((t + 946728000) * 1000).toISOString().slice(0, 10);

async function turn(page: Page, notches: number): Promise<void> {
  for (let i = 0; i < Math.abs(notches); i++) await page.mouse.wheel(0, 100 * Math.sign(notches));
}

test('the wheel zooms the porkchop about the pointer, in and out past the first range; the choice, the window and the map stay', async ({ page }) => {
  const pl = await open(page);
  await compute(pl);
  await settleCamera(page);
  await pl.getByRole('button', { name: 'Select minimum' }).click();
  await expect(pl.getByRole('button', { name: 'Insert departure burn' })).toBeEnabled();
  const chosen = await pl.locator('.pl-readout').textContent();
  const note = await pl.locator('.ui-fold', { hasText: 'Depart from' }).locator('summary').textContent();
  const set = await inputs(pl);
  const scroll = () => pl.locator('.pl-transfer .pl-scroll').evaluate((e) => e.scrollTop);
  const map = () => page.evaluate(() => { const c = (window as any).sendit.camera; return [c.targetDistance, c.azimuth]; });
  const was = { map: await map(), scroll: await scroll(), box: await pl.boundingBox() };
  const at = await spot(pl.locator('.pl-canvas'), 0.6, 0.4);
  const s0 = await plot(page, at);
  await page.mouse.move(at.x, at.y);

  const same = async (what: string) => {
    const s = await plot(page, at);
    expect(Math.abs(s.dep - s0.dep) / Math.max(s.px[0], s0.px[0]), `${what}: departure under the pointer, px`).toBeLessThan(1);
    expect(Math.abs(s.arr - s0.arr) / Math.max(s.px[1], s0.px[1]), `${what}: arrival under the pointer, px`).toBeLessThan(1);
    expect(s.canvas, `${what}: the plot has not moved`).toEqual(s0.canvas);
    return s;
  };
  await turn(page, -6);
  await drawn(page);
  const s1 = await same('in');
  expect(s1.range[1] - s1.range[0]).toBeLessThan(0.5 * (s0.range[1] - s0.range[0]));
  expect(s1.range[3] - s1.range[2]).toBeLessThan(0.5 * (s0.range[3] - s0.range[2]));
  expect(s1.grid).toEqual(s1.range);
  expect(await inputs(pl)).toEqual(s1.range.map(iso));
  expect(await pl.locator('.ui-fold', { hasText: 'Depart from' }).locator('summary').textContent()).not.toBe(note);
  await expect(pl.locator('.pl-status')).toContainText(/Cells [\d.]+ h apart/);
  await expect(pl.locator('.pl-probe')).toContainText(iso(s0.dep).slice(0, 7));
  await page.screenshot({ path: `${SHOTS}/in.png` });
  // A pinch: the same, and the page itself is not zoomed.
  await page.keyboard.down('Control');
  for (let i = 0; i < 5; i++) await page.mouse.wheel(0, -4);
  await page.keyboard.up('Control');
  await drawn(page);
  const s2 = await same('pinch');
  expect(s2.range[1] - s2.range[0]).toBeLessThan(0.95 * (s1.range[1] - s1.range[0]));
  expect(await page.evaluate(() => visualViewport!.scale)).toBe(1);
  // However many turns, one step back.
  await pl.getByRole('button', { name: 'Zoom out' }).click();
  await drawn(page);
  expect((await plot(page, at)).range).toEqual(s0.range);
  await expect(pl.getByRole('button', { name: 'Reset zoom' })).toBeHidden();

  // Out, past where it began. There is nothing wider to go back out to, only the reset.
  await page.mouse.move(at.x, at.y);
  await turn(page, 5);
  await drawn(page);
  const s3 = await plot(page, at);
  expect(s3.range[0]).toBeLessThan(s0.range[0]);
  expect(s3.range[1]).toBeGreaterThan(s0.range[1]);
  expect(s3.range[2]).toBeLessThan(s0.range[2]);
  expect(s3.range[3]).toBeGreaterThan(s0.range[3]);
  expect(s3.grid).toEqual(s3.range);
  await expect(pl.getByRole('button', { name: 'Zoom out' })).toBeHidden();
  await page.screenshot({ path: `${SHOTS}/out.png` });
  // On to the limits: not before liftoff, and no wider than six years. There it stops.
  await turn(page, 40);
  await drawn(page);
  const s4 = await plot(page, at);
  const epoch = await page.evaluate(() => (window as any).sendit.store.get().plan.epoch);
  expect(Math.min(s4.range[0], s4.range[2])).toBeGreaterThanOrEqual(epoch);
  expect((s4.range[1] - s4.range[0]) / DAY).toBeLessThanOrEqual(6 * 365.25 + 1e-6);
  await turn(page, 3);
  await frames(page, 5);
  expect((await plot(page, at)).range).toEqual(s4.range);

  expect(await pl.locator('.pl-readout').textContent()).toBe(chosen);
  await expect(pl.getByRole('button', { name: 'Insert departure burn' })).toBeEnabled();
  expect({ map: await map(), scroll: await scroll(), box: await pl.boundingBox() }).toEqual(was);
  await pl.getByRole('button', { name: 'Reset zoom' }).click();
  await drawn(page);
  expect((await plot(page, at)).range).toEqual(s0.range);
  expect(await inputs(pl)).toEqual(set);
  expect(await pl.locator('.pl-readout').textContent()).toBe(chosen);
});

test('zooming out to dates still loading keeps the picture and says so; a new turn replaces what was asked for', async ({ page }) => {
  const pl = await open(page);
  await compute(pl);
  // Planet positions that arrive only when told to.
  await page.evaluate(() => {
    const w = window as any;
    const { pool, eph } = w.sendit.planner;
    const covers = eph.coversRange.bind(eph);
    eph.coversRange = (a: number, b: number) => !!w.letGo && covers(a, b);
    const require = pool.require.bind(pool);
    w.asked = 0;
    pool.require = (a: number, b: number, on: unknown) => {
      const r = require(a, b, on);
      w.asked++;
      return { ...r, ready: r.ready.then(() => new Promise<void>((ok) => { const t = setInterval(() => { if (w.letGo) { clearInterval(t); ok(); } }, 10); })) };
    };
  });
  const at = await spot(pl.locator('.pl-canvas'), 0.5, 0.5);
  const s0 = await plot(page, at);
  await page.mouse.move(at.x, at.y);
  await turn(page, 8);
  await expect(pl.locator('.pl-loading')).toContainText('Loading planet positions');
  const mid = await plot(page, at);
  expect(mid.range[1]).toBeGreaterThan(s0.range[1]);
  expect(mid.grid).toEqual(s0.grid);
  // The picture there was is still drawn around the pointer: not the empty plot's color.
  expect(await page.evaluate(({ x, y }) => {
    const c = (window as any).sendit.planner.chart.canvas as HTMLCanvasElement;
    const r = c.getBoundingClientRect();
    const d = c.getContext('2d')!.getImageData((x - r.left + 12) * devicePixelRatio, (y - r.top + 12) * devicePixelRatio, 1, 1).data;
    return d[0] + d[1] + d[2];
  }, at)).toBeGreaterThan(30);
  await page.screenshot({ path: `${SHOTS}/loading.png` });
  await turn(page, 2);
  await page.waitForFunction(() => (window as any).asked >= 2);
  await page.evaluate(() => { (window as any).letGo = true; });
  await drawn(page);
  const end = await plot(page, at);
  expect(end.grid).toEqual(end.range);
  expect(end.range[1]).toBeGreaterThan(mid.range[1]);
  await expect(pl.locator('.pl-loading')).toBeHidden();
});

test('beside the plot, or before there is one, the wheel scrolls the planner; Shift+drag moves the plot along', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 620 });
  const pl = await open(page);
  const top = () => pl.locator('.pl-transfer .pl-scroll').evaluate((e) => e.scrollTop);
  const wheelAt = async (el: Locator, dy: number) => {
    const b = (await el.boundingBox())!;
    await page.mouse.move(b.x + b.width / 2, b.y + Math.min(b.height / 2, 60));
    await page.mouse.wheel(0, dy);
  };
  await wheelAt(pl.locator('.pl-canvas'), 60);
  await expect.poll(top).toBeGreaterThan(20);
  await wheelAt(pl.locator('.pl-canvas'), -200);
  await expect.poll(top).toBe(0);
  await compute(pl);
  await wheelAt(pl.locator('.pl-route'), 60);
  await expect.poll(top).toBeGreaterThan(20);
  await wheelAt(pl.locator('.pl-probe'), -200);
  await expect.poll(top).toBe(0);
  const at = await spot(pl.locator('.pl-canvas'), 0.5, 0.5);
  const s0 = await plot(page, at);
  await page.keyboard.down('Shift');
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x - 60, at.y - 20, { steps: 5 });
  await page.mouse.up();
  await page.keyboard.up('Shift');
  await drawn(page);
  const s1 = await plot(page, { x: at.x - 60, y: at.y - 20 });
  expect(Math.abs(s1.dep - s0.dep) / s0.px[0]).toBeLessThan(1);
  expect(Math.abs(s1.arr - s0.arr) / s0.px[1]).toBeLessThan(1);
  expect(s1.range[1] - s1.range[0]).toBeCloseTo(s0.range[1] - s0.range[0], 0);
  expect(s1.grid).toEqual(s1.range);
  expect(await top()).toBe(0);
});

test('the wheel zooms a Flyby chain plot by itself; its dot stays put, and the plot comes back to it when it moves', async ({ page }) => {
  const pl = await open(page);
  await pl.getByRole('tab', { name: 'Flyby chain' }).click();
  const ready = () => expect(pl.locator('.pl-legplots')).toHaveAttribute('data-state', 'ready', { timeout: 60_000 });
  await ready();
  const cv = pl.locator('canvas.pl-legplot').first();
  await cv.scrollIntoViewIfNeeded();
  const b = (await cv.boundingBox())!;
  const at = { x: Math.round(b.x + 58 + 0.8 * (b.width - 68)), y: Math.round(b.y + 10 + 0.25 * (b.height - 40)) };
  const leg = (k: number) => page.evaluate(([k, x, y]) => {
    const v = (window as any).sendit.planner.chainUi.panels[k].plot.view;
    const r = v.canvas.getBoundingClientRect();
    const g = v.geom();
    return { dep: g.dx(x - r.left), tof: g.ty(y - r.top), px: [g.X / g.pw, g.Y / g.ph], x: [...v.view.x], y: [...v.view.y], sx: v.grid.win.sx, top: r.top };
  }, [k, at.x, at.y] as const);
  const dates = () => pl.locator('.pl-stop input[type="date"]').evaluateAll((es) => es.map((e) => (e as HTMLInputElement).value));
  const scroll = () => pl.locator('.pl-chain .pl-scroll').evaluate((e) => e.scrollTop);
  const [s0, other, d0, y0] = [await leg(0), await leg(1), await dates(), await scroll()];
  await page.mouse.move(at.x, at.y);
  await turn(page, -9);
  await page.waitForFunction((n) => (window as any).sendit.planner.chainUi.panels[0].plot.view.grid.win.sx < n, s0.sx);
  await ready();
  const s1 = await leg(0);
  expect(s1.x[1] - s1.x[0]).toBeLessThan(0.4 * (s0.x[1] - s0.x[0]));
  expect(Math.abs(s1.dep - s0.dep) / s0.px[0]).toBeLessThan(1);
  expect(Math.abs(s1.tof - s0.tof) / s0.px[1]).toBeLessThan(1);
  // Only this plot; the chain's dates, the window and the other plot are as they were.
  expect({ ...(await leg(1)), dep: 0, tof: 0 }).toEqual({ ...other, dep: 0, tof: 0 });
  expect(await dates()).toEqual(d0);
  expect(await scroll()).toBe(y0);
  await expect(pl.locator('.pl-leg-read').first()).toContainText(/Leave \d{4}-\d\d-\d\d/);
  await page.screenshot({ path: `${SHOTS}/chain-in.png` });
  // The dot was left behind. Moved with the keys, it is in the plot again.
  const dot = pl.getByRole('slider', { name: /^Leg 1 dot/ });
  const inPlot = async () => {
    const [x, y] = (await cv.getAttribute('data-dot'))!.split(',').map(Number);
    return x >= 58 && x <= b.width - 10 && y >= 10 && y <= b.height - 30;
  };
  expect(await inPlot()).toBe(false);
  await expect(dot).toHaveCSS('opacity', '0');
  await dot.focus();
  await page.keyboard.press('ArrowRight');
  await ready();
  expect(await inPlot()).toBe(true);
  await expect(dot).toHaveCSS('opacity', '1');
  // Out past the widest preset, then all plots back at one.
  await cv.hover({ position: { x: 200, y: 100 } });
  await turn(page, 25);
  await page.waitForFunction(() => { const v = (window as any).sendit.planner.chainUi.panels[0].plot.view; return v.view === v.goal && v.view.x[1] - v.view.x[0] > 400; });
  await ready();
  await page.screenshot({ path: `${SHOTS}/chain-out.png` });
  await pl.locator('summary:visible', { hasText: 'Budget, colors and search' }).click();
  const closer = pl.getByRole('button', { name: 'Closer', exact: true });
  await expect(closer).toHaveAttribute('aria-pressed', 'false');
  await closer.click();
  await expect(closer).toHaveAttribute('aria-pressed', 'true');
  await ready();
  const s2 = await leg(0);
  expect(s2.x[1] - s2.x[0]).toBe(s0.x[1] - s0.x[0]);
});
