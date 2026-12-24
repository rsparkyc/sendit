/**
 * What zooming the planner's plots does to what is on them (Chromium; the gestures are in planner-plots.e2e.ts): the dates under the pointer stay there, the range on screen
 * is computed again and is what the Dates line says, the chosen transfer is kept, zooming out goes past the first
 * range and stops at its limits, and neither the window nor the map moves. The Flyby chain's plots do the same.
 * Screenshots go to test-results/planner-zoom/.
 */
import { expect, test, type Locator, type Page } from './test';
import { canvasOf, plotState } from './plots';
import { frames, settleCamera } from './view';
import { toolButton } from './windows';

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
  await toolButton(page, 'planner').click();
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
  return { x: Math.round(b.x + 82 + u * (b.width - 92)), y: Math.round(b.y + 8 + v * (b.height - 44)) };
}

/** The Transfer plot: dates under a point of the page, dates on its axes, what a px is worth, and what is chosen. */
const plot = (page: Page, at: { x: number; y: number }) => page.evaluate(({ x, y }) => {
  const p = (window as any).sendit.planner;
  const c = p.chart;
  const r = c.canvas.getBoundingClientRect();
  const G = c.geom();
  const { x: [d0, d1], y: [a0, a1] } = c.view;
  const { depTimes: d, arrTimes: a } = p.grid;
  return {
    dep: G.vx(x - r.left), arr: G.vy(y - r.top),
    range: [d0, d1, a0, a1] as number[],
    px: [(d1 - d0) / G.w, (a1 - a0) / G.h],
    grid: [d[0], d.at(-1), a[0], a.at(-1)] as number[],
    canvas: [r.x, r.y, r.width, r.height],
  };
}, at);

/** The picture has come to rest, computed for just what is on the axes. */
const drawn = (page: Page) => page.waitForFunction(() => {
  const p = (window as any).sendit.planner;
  return !p.chart.gliding && p.computed === p.chart.goal && p.zoomJob === null;
}, null, { timeout: 60_000 });

const inputs = (pl: Locator) => pl.locator('.pl-transfer input[type="date"]').evaluateAll((es) => es.map((e) => (e as HTMLInputElement).value));
const iso = (t: number) => new Date((t + 946728000) * 1000).toISOString().slice(0, 10);

async function turn(page: Page, notches: number, key: 'Control' | 'Meta' | null = 'Control'): Promise<void> {
  if (key) await page.keyboard.down(key);
  for (let i = 0; i < Math.abs(notches); i++) await page.mouse.wheel(0, 100 * Math.sign(notches));
  if (key) await page.keyboard.up(key);
}
/** Longer than the wheel needs to come to rest (plot-zoom.ts REST_MS), and than Chromium keeps one scroll going. */
const rest = (page: Page) => page.waitForTimeout(700);

test('the wheel with Ctrl zooms the porkchop about the pointer, in and out past the first range; the choice, the window and the map stay', async ({ page }) => {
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
  const at = await spot(canvasOf(page, 'transfer'), 0.6, 0.4);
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
  await expect(pl.locator('.pl-transfer .pl-tip')).toContainText(iso(s0.dep).slice(0, 7));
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

/** From now on planet positions arrive only once `letGo` is set on the page. */
const holdPositions = (page: Page) => page.evaluate(() => {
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

test('zooming out to dates still loading keeps the picture and says so; a new turn replaces what was asked for', async ({ page }) => {
  const pl = await open(page);
  await compute(pl);
  await holdPositions(page);
  const at = await spot(canvasOf(page, 'transfer'), 0.5, 0.5);
  const s0 = await plot(page, at);
  await page.mouse.move(at.x, at.y);
  await turn(page, 8);
  await expect(pl.locator('.pl-transfer .pl-loading')).toContainText('Loading planet positions');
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
  await expect(pl.locator('.pl-transfer .pl-loading')).toBeHidden();
});

/** The chosen transfer: its dates (s TDB), as the footer says them, and where its dot is on the page. */
async function chosenOf(page: Page) {
  const s = await plotState(page, 'transfer');
  const t = await page.evaluate(() => { const { dep, arr, c3 } = (window as any).sendit.planner.chosen; return { dep, arr, c3 } as Record<'dep' | 'arr' | 'c3', number>; });
  return { t, dates: (await page.locator('.pl-chosen b').textContent())!, dot: s.dot! };
}

test('pointing at the chosen transfer says what was chosen, also where the plot has no cells yet', async ({ page }) => {
  const pl = await open(page);
  await compute(pl);
  await pl.getByRole('button', { name: 'Select minimum' }).click();
  const was = await chosenOf(page);
  // Move along until its cells are no longer among those computed, then back while the positions for that are awaited.
  const from = await spot(canvasOf(page, 'transfer'), 0.1, 0.5);
  await page.keyboard.down('Shift');
  for (let i = 0; i < 2; i++) {
    await page.mouse.move(from.x + 280, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x, from.y, { steps: 4 });
    await page.mouse.up();
  }
  await page.keyboard.up('Shift');
  await drawn(page);
  const covers = () => page.evaluate(() => { const p = (window as any).sendit.planner; return p.grid.depTimes[0] <= p.chosen.dep; });
  expect(await covers()).toBe(false);
  await holdPositions(page);
  await pl.getByRole('button', { name: 'Reset zoom' }).click();
  await expect.poll(async () => (await plotState(page, 'transfer')).resting).toBe(true);
  expect(await covers()).toBe(false);
  const tip = pl.locator('.pl-transfer .pl-tip');
  const back = await chosenOf(page);
  await page.mouse.move(back.dot.x, back.dot.y);
  await expect(tip.locator('b')).toHaveText(was.dates);
  // Nor can it be dragged to where nothing is computed.
  await page.mouse.down();
  await page.mouse.move(back.dot.x + 20, back.dot.y - 20, { steps: 3 });
  await page.mouse.up();
  expect((await chosenOf(page)).t).toEqual(was.t);
  await page.evaluate(() => { (window as any).letGo = true; });
  await drawn(page);
  expect(await covers()).toBe(true);
});

test('on a plot with other cells the dot still stands for the transfer chosen, pointed at or clicked', async ({ page }) => {
  const pl = await open(page);
  await compute(pl);
  await pl.getByRole('button', { name: 'Select minimum' }).click();
  const at = await spot(canvasOf(page, 'transfer'), 0.5, 0.5);
  await page.mouse.move(at.x, at.y);
  await turn(page, 7);
  await drawn(page);
  const { t, dates, dot } = await chosenOf(page);
  // Its cells are days apart, and none is at the chosen dates.
  expect(await page.evaluate(({ dep, arr }) => { const g = (window as any).sendit.planner.grid; return Math.min(...g.depTimes.map((x: number) => Math.abs(x - dep))) + Math.min(...g.arrTimes.map((x: number) => Math.abs(x - arr))); }, t)).toBeGreaterThan(3600);
  await page.mouse.move(dot.x, dot.y);
  const tip = pl.locator('.pl-transfer .pl-tip');
  await expect(tip.locator('b')).toHaveText(dates);
  await expect(tip).toContainText(`C3 ${(t.c3 / 1e6).toFixed(1)} `);
  await page.mouse.click(dot.x, dot.y);
  expect((await chosenOf(page)).t).toEqual(t);
});

test('the wheel alone scrolls the planner, before there is a plot, over it and beside it; Shift+drag moves the plot along', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 620 });
  const pl = await open(page);
  const top = () => pl.locator('.pl-transfer .pl-scroll').evaluate((e) => e.scrollTop);
  const wheelAt = async (el: Locator, dy: number) => {
    const b = (await el.boundingBox())!;
    await page.mouse.move(b.x + b.width / 2, b.y + Math.min(b.height / 2, 60));
    await page.mouse.wheel(0, dy);
  };
  await wheelAt(canvasOf(page, 'transfer'), 60);
  await expect.poll(top).toBeGreaterThan(20);
  await wheelAt(canvasOf(page, 'transfer'), -200);
  await expect.poll(top).toBe(0);
  await compute(pl);
  await wheelAt(pl.locator('.pl-route'), 60);
  await expect.poll(top).toBeGreaterThan(20);
  const pane = (await pl.locator('.pl-transfer .pl-scroll').boundingBox())!;
  await page.mouse.move(pane.x + 4, pane.y + pane.height / 2);
  await page.mouse.wheel(0, -200);
  await expect.poll(top).toBe(0);
  await wheelAt(canvasOf(page, 'transfer'), 60);
  await expect.poll(top).toBeGreaterThan(20);
  await wheelAt(canvasOf(page, 'transfer'), -200);
  await expect.poll(top).toBe(0);
  const at = await spot(canvasOf(page, 'transfer'), 0.5, 0.5);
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

test('the wheel with Ctrl zooms a Flyby chain plot by itself; its dot stays put, and the plot comes back to it when it moves', async ({ page }) => {
  const pl = await open(page);
  await pl.getByRole('tab', { name: 'Flyby chain' }).click();
  const ready = () => expect(pl.locator('.pl-legplots')).toHaveAttribute('data-state', 'ready', { timeout: 60_000 });
  await ready();
  const cv = pl.locator('.pl-legplots .pl-canvas').first();
  await cv.scrollIntoViewIfNeeded();
  const b = (await cv.boundingBox())!;
  const at = { x: Math.round(b.x + 60 + 0.8 * (b.width - 70)), y: Math.round(b.y + 8 + 0.25 * (b.height - 44)) };
  const leg = (k: number) => page.evaluate(([k, x, y]) => {
    const { view: v, grid } = (window as any).sendit.planner.chainUi.panels[k].plot;
    const r = v.canvas.getBoundingClientRect();
    const g = v.geom();
    return { dep: g.vx(x - r.left), tof: g.vy(y - r.top), px: [(v.view.x[1] - v.view.x[0]) / g.w, (v.view.y[1] - v.view.y[0]) / g.h], x: [...v.view.x], y: [...v.view.y], sx: grid.win.sx, top: r.top };
  }, [k, at.x, at.y] as const);
  const dates = () => pl.locator('.pl-stop input[type="date"]').evaluateAll((es) => es.map((e) => (e as HTMLInputElement).value));
  const scroll = () => pl.locator('.pl-chain .pl-scroll').evaluate((e) => e.scrollTop);
  const [s0, other, d0, y0] = [await leg(0), await leg(1), await dates(), await scroll()];
  await page.mouse.move(at.x, at.y);
  await turn(page, -9, 'Control');
  await page.waitForFunction((n) => (window as any).sendit.planner.chainUi.panels[0].plot.grid.win.sx < n, s0.sx);
  await ready();
  const s1 = await leg(0);
  expect(s1.x[1] - s1.x[0]).toBeLessThan(0.4 * (s0.x[1] - s0.x[0]));
  expect(Math.abs(s1.dep - s0.dep) / s0.px[0]).toBeLessThan(1);
  expect(Math.abs(s1.tof - s0.tof) / s0.px[1]).toBeLessThan(1);
  // Only this plot; the chain's dates, the window and the other plot are as they were.
  expect({ ...(await leg(1)), dep: 0, tof: 0 }).toEqual({ ...other, dep: 0, tof: 0 });
  expect(await dates()).toEqual(d0);
  expect(await scroll()).toBe(y0);
  await expect(pl.locator('.pl-legplots .pl-tip').first()).toContainText(/^\d{4}-\d\d-\d\d → /);
  await page.screenshot({ path: `${SHOTS}/chain-in.png` });
  // The dot was left behind. Moved with the keys, it is in the plot again.
  const dot = pl.getByRole('slider', { name: /^Leg 1 dot/ });
  const inPlot = async () => {
    const [x, y] = (await cv.getAttribute('data-dot'))!.split(',').map(Number);
    return x >= 60 && x <= b.width - 10 && y >= 8 && y <= b.height - 36;
  };
  expect(await inPlot()).toBe(false);
  await expect(dot).toHaveCSS('opacity', '0');
  await dot.focus();
  await page.keyboard.press('ArrowRight');
  await expect.poll(inPlot).toBe(true);
  await ready();
  await expect(dot).toHaveCSS('opacity', '1');
  // Out past the widest preset, then all plots back at one.
  await cv.hover({ position: { x: 200, y: 100 } });
  await turn(page, 25, 'Control');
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

test('a long chain scrolls from the first plot to the last with the pointer on the plots; Cmd, Ctrl and a pinch zoom one', async ({ page }) => {
  const pl = await open(page);
  await settleCamera(page);
  await pl.getByRole('tab', { name: 'Flyby chain' }).click();
  for (const b of ['Mars', 'Jupiter']) await pl.getByRole('button', { name: `Add ${b} to the end of the chain` }).click();
  await expect(pl.locator('.pl-legplots .pl-canvas')).toHaveCount(4);
  const ready = () => expect(pl.locator('.pl-legplots')).toHaveAttribute('data-state', 'ready', { timeout: 60_000 });
  await ready();
  const state = () => page.evaluate(() => {
    const w = (window as any).sendit;
    const s = document.querySelector('.pl-chain .pl-scroll')!;
    return {
      top: s.scrollTop, end: s.scrollHeight - s.clientHeight,
      views: w.planner.chainUi.panels.map((p: any) => [...p.plot.view.goal.x, ...p.plot.view.goal.y]) as number[][],
      page: [visualViewport!.scale, devicePixelRatio, scrollX, scrollY], map: w.camera.targetDistance as number,
    };
  });
  const first = pl.locator('.pl-legplots .pl-canvas').first();
  const last = pl.locator('.pl-legplots .pl-canvas').last();
  await first.scrollIntoViewIfNeeded();
  await rest(page);
  const s0 = await state();
  const b = (await first.boundingBox())!;
  const at = { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) };
  await page.mouse.move(at.x, at.y);
  // Notch by notch, with rests on the way: always on a plot when one is there, and never stuck on it.
  let on = 0;
  for (let i = 0; i < 80 && (await state()).top < s0.end - 1; i++) {
    const was = (await state()).top;
    if (await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.matches('.pl-legplots .pl-canvas'), at)) on++;
    await page.mouse.wheel(0, 100);
    await expect.poll(async () => (await state()).top).toBeGreaterThan(was);
    if (i % 5 === 4) await rest(page);
  }
  expect(on).toBeGreaterThan(4);
  // At the end, more of it does nothing: not to the plots, the page or the map behind.
  await expect.poll(async () => { const s = await state(); return s.end - s.top; }).toBeLessThan(2);
  await turn(page, 5, null);
  await rest(page);
  await turn(page, 3, null);
  await frames(page, 5);
  const s1 = await state();
  expect(s1.views).toEqual(s0.views);
  expect([s1.page, s1.map]).toEqual([s0.page, s0.map]);

  await rest(page);
  await last.scrollIntoViewIfNeeded();
  await last.hover({ position: { x: 200, y: 120 } });
  await rest(page);
  let was = await state();
  const zoom = async (what: string, go: () => Promise<void>) => {
    await go();
    await frames(page, 5);
    const now = await state();
    const width = (s: typeof now) => s.views[3][1] - s.views[3][0];
    expect(width(now), `${what} zooms the plot`).toBeLessThan(0.97 * width(was));
    expect(now.views.slice(0, 3), `${what} leaves the others`).toEqual(was.views.slice(0, 3));
    expect([now.top, now.page, now.map], `${what} scrolls and zooms nothing else`).toEqual([was.top, was.page, was.map]);
    was = now;
    await rest(page);
  };
  await zoom('Ctrl', () => turn(page, -2, 'Control'));
  await zoom('Cmd', () => turn(page, -2, 'Meta'));
  await zoom('a pinch', async () => {
    await page.keyboard.down('Control');
    for (let i = 0; i < 6; i++) await page.mouse.wheel(0, -3);
    await page.keyboard.up('Control');
  });
});

test('the wheel scrolls on when the plot slides under the pointer; a zoom does not turn into a scroll', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 620 });
  const pl = await open(page);
  await compute(pl);
  const pane = pl.locator('.pl-transfer .pl-scroll');
  const top = () => pane.evaluate((e) => e.scrollTop);
  const range = () => page.evaluate(() => { const { x, y } = (window as any).sendit.planner.chart.goal; return [...x, ...y] as number[]; });
  const r0 = await range();
  // From the bottom, scrolling up with the pointer just under the top of the pane: the plot comes down onto it.
  await pane.evaluate((e) => { e.scrollTop = e.scrollHeight; });
  const p = (await pane.boundingBox())!;
  const plotNow = async () => (await canvasOf(page, 'transfer').boundingBox())!;
  const c = await plotNow();
  const y = Math.round(Math.max(p.y + 5, c.y + c.height + 5));
  expect(y).toBeLessThan(p.y + p.height);
  await page.mouse.move(Math.round(c.x + c.width / 2), y);
  const from = await top();
  for (let i = 0; i < 12; i++) await page.mouse.wheel(0, -20);
  await expect.poll(top).toBeLessThan(from - 60);
  const d = await plotNow();
  expect(y).toBeLessThan(d.y + d.height); // the pointer is on the plot now
  expect(await range()).toEqual(r0);
  // At rest there, with Ctrl the wheel zooms it; carried on without the key, or beside the plot, that zoom scrolls nothing.
  await rest(page);
  const still = await top();
  // (All in one task of the page: however slow the machine, the wheel does not come to rest in between.)
  expect(await page.evaluate(() => {
    const canvas = document.querySelector('.pl-transfer .pl-canvas')!, row = document.querySelector('.pl-transfer .pl-row')!;
    const { left, top, width, height } = canvas.getBoundingClientRect();
    const at = { clientX: left + width / 2, clientY: top + height / 2, bubbles: true, cancelable: true };
    const taken = (el: Element, init: WheelEventInit) => !el.dispatchEvent(new WheelEvent('wheel', { ...at, ...init }));
    return [taken(canvas, { deltaY: -100, ctrlKey: true }), taken(canvas, { deltaY: -10 }), taken(row, { deltaY: -10 })];
  })).toEqual([true, true, true]);
  await expect.poll(range).not.toEqual(r0);
  expect(await top()).toBe(still);
  // Cmd does the same.
  for (const key of ['Control', 'Meta'] as const) {
    await rest(page);
    const was = await range();
    await turn(page, -1, key);
    await expect.poll(range).not.toEqual(was);
    expect(await top()).toBe(still);
  }
});
