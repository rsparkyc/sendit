/**
 * The toolbar and its windows (Chromium): what a first visit shows; a button
 * opens, brings forward and closes its window; windows open clear of the body
 * in focus and of each other, drag, resize, fold, fade, and come back after a
 * reload; "Tidy up" puts them back; selecting a burn opens nothing,
 * double-clicking one opens Burns; My readouts shows what the player picked;
 * pointer and wheel input over a window never reaches the map; layouts saved
 * by the version with tabs are ignored. Screenshots go to test-results/windows/.
 */
import { expect, test, type Page } from './test';
import { clickableTrajectoryPoint, frames, settleCamera } from './view';
import { openWindow, toolButton, unfold, windowOf, type WindowId } from './windows';

const BASE = 'http://localhost:4173';
const SHOTS = 'test-results/windows';
const ALL: readonly WindowId[] = ['mission', 'launch', 'vehicle', 'burn', 'planner', 'readouts', 'orbit', 'target', 'results', 'map'];

test.skip(({ browserName }) => browserName !== 'chromium', 'layout checks run in Chromium');
test.use({ viewport: { width: 1440, height: 900 } });

const errors: string[] = [];
test.beforeEach(({ page }) => {
  errors.length = 0;
  page.on('console', (m) => { if (m.type() === 'error' && !/GL Driver Message|GPU stall/.test(m.text())) errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(e.message));
});
test.afterEach(() => expect(errors).toEqual([]));

async function settled(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const s = (window as any).sendit?.store.get();
    return s && s.replay && s.replay.plan === s.plan && s.replayStatus === 'idle' && s.replay.preview === null && s.loadingTarget === null;
  }, null, { timeout: 120_000 });
}
/** A first visit, or one with this in the browser's storage. */
async function visit(page: Page, stored: Record<string, unknown> = {}): Promise<void> {
  await page.goto(`${BASE}/`);
  await page.evaluate((o) => { localStorage.clear(); for (const [k, v] of Object.entries(o)) localStorage.setItem(k, JSON.stringify(v)); }, stored);
  await page.goto(`${BASE}/`);
  await settled(page);
}
const box = async (page: Page, id: WindowId) => (await windowOf(page, id).boundingBox())!;
const open = async (page: Page) => (await page.locator('.float-win').evaluateAll((all) => all.map((w) => (w as HTMLElement).dataset.panel!))).sort();
const apart = (a: { x: number; y: number; width: number; height: number }, b: typeof a) => a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;

for (const [width, height] of [[1600, 1000], [1280, 720]]) {
  test(`a first visit is calm, and everything is one press away, at ${width}x${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await visit(page);
    expect(await open(page)).toEqual(['mission', 'readouts']);
    const visible = await page.locator('button:visible, input:visible, select:visible, summary:visible, a[href]:visible').count();
    console.log(`${width}x${height}: ${visible} controls`);
    expect(visible).toBeLessThan(50); // (204 with tabs and a dock)
    expect(await page.locator('.toolbar [data-window]').evaluateAll((all) => all.map((b) => (b as HTMLElement).dataset.window))).toEqual([...ALL]);
    // The toolbar fits above the bottom bars; every button says what it is for.
    const bar = (await page.locator('.toolbar').boundingBox())!, foot = (await page.locator('.bottom').boundingBox())!;
    expect(bar.y + bar.height).toBeLessThan(foot.y);
    expect(await page.locator('.toolbar button').evaluateAll((all) => all.every((b) => !!(b as HTMLElement).title && b.scrollWidth <= b.clientWidth))).toBe(true);
    // Each window opens inside the free map, clear of the body in focus, of the two there and with nothing cut off sideways.
    const disc = await page.evaluate(() => (window as any).sendit.bodyDisc('earth'));
    const r = Math.min(disc.r, height / 5);
    const earth = { x: disc.x - r, y: disc.y - r, width: 2 * r, height: 2 * r };
    for (const id of ALL.filter((w) => w !== 'mission' && w !== 'readouts')) {
      await toolButton(page, id).click();
      await expect(toolButton(page, id)).toHaveAttribute('aria-pressed', 'true');
      const b = await box(page, id);
      expect(apart(b, earth), `${id} clear of Earth`).toBe(true);
      for (const o of ['mission', 'readouts'] as const) expect(apart(b, await box(page, o)), `${id} clear of ${o}`).toBe(true);
      expect(b.y).toBeGreaterThan(40);
      expect(b.y + b.height).toBeLessThanOrEqual(foot.y);
      expect(await windowOf(page, id).locator('.fw-body').evaluate((e) => e.scrollWidth - e.clientWidth), id).toBeLessThanOrEqual(0);
      await page.screenshot({ path: `${SHOTS}/${width}-${id}.png` });
      await toolButton(page, id).click();
      await expect(windowOf(page, id)).toHaveCount(0);
      await expect(toolButton(page, id)).toHaveAttribute('aria-pressed', 'false');
    }
  });
}

test('a covered window comes forward first, then closes; the keyboard works the toolbar', async ({ page }) => {
  await visit(page);
  await openWindow(page, 'orbit');
  await openWindow(page, 'burn');
  // Put Orbit under Burns.
  await page.evaluate(() => { const L = (window as any).sendit.layout; const a = L.windows.get('burn').state, b = L.windows.get('orbit'); Object.assign(b.state, { x: a.x + 30, y: a.y + 30 }); b.win.clamp(); });
  await toolButton(page, 'orbit').click();
  await expect(windowOf(page, 'orbit')).toBeVisible();
  const z = (id: WindowId) => windowOf(page, id).evaluate((e) => Number((e as HTMLElement).style.zIndex));
  expect(await z('orbit')).toBeGreaterThan(await z('burn'));
  await toolButton(page, 'orbit').click();
  await expect(windowOf(page, 'orbit')).toHaveCount(0);
  // Keys: arrows along the toolbar, Enter opens and gives the window the focus, Escape closes it and gives the focus back.
  const paused = () => page.evaluate(() => (window as any).sendit.store.get().paused);
  await toolButton(page, 'readouts').focus();
  await page.keyboard.press('ArrowDown');
  await expect(toolButton(page, 'orbit')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(windowOf(page, 'orbit')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(windowOf(page, 'orbit')).toHaveCount(0);
  await expect(toolButton(page, 'orbit')).toBeFocused();
  await page.keyboard.press('Space');
  await expect(windowOf(page, 'orbit')).toBeVisible();
  expect(await paused()).toBe(true); // Space on a button is the button's
});

test('drag, resize, opacity, fold up; all of it is there after a reload; Tidy up puts it back', async ({ page }) => {
  await visit(page);
  const first = { mission: await box(page, 'mission'), readouts: await box(page, 'readouts') };
  const w = await openWindow(page, 'orbit');
  await expect(w).toHaveAttribute('role', 'region');
  await expect(w).toHaveAccessibleName('Orbit');
  const b0 = await box(page, 'orbit');
  const tb = (await w.locator('.fw-title').boundingBox())!;
  await page.mouse.move(tb.x + 20, tb.y + tb.height / 2);
  await page.mouse.down();
  await page.mouse.move(tb.x + 140, tb.y + 90, { steps: 6 });
  await page.mouse.up();
  const b1 = await box(page, 'orbit');
  expect(b1.x - b0.x).toBeCloseTo(120, -1);
  expect(b1.y - b0.y).toBeCloseTo(90 - tb.height / 2, -1);
  const se = (await w.locator('.fw-rz.se').boundingBox())!;
  await page.mouse.move(se.x + se.width / 2, se.y + se.height / 2);
  await page.mouse.down();
  await page.mouse.move(se.x + 60, se.y - 40, { steps: 5 });
  await page.mouse.up();
  const b2 = await box(page, 'orbit');
  expect(b2.width - b1.width).toBeCloseTo(52, -1);
  expect(b1.height - b2.height).toBeCloseTo(48, -1);
  await w.getByRole('button', { name: 'Move the Orbit window (arrow keys)' }).press('ArrowLeft');
  expect((await box(page, 'orbit')).x).toBeCloseTo(b2.x - 10, 0);
  await w.getByRole('button', { name: 'Resize the Orbit window (arrow keys)' }).press('ArrowDown');
  expect((await box(page, 'orbit')).height).toBeCloseTo(b2.height + 10, 0);
  // Opacity: the background, not the text.
  const back = () => windowOf(page, 'orbit').evaluate((e) => getComputedStyle(e).backgroundColor);
  await w.getByRole('slider', { name: 'Orbit window background opacity' }).fill('40');
  expect(await back()).toMatch(/0\.4\)$/);
  expect(await w.locator('.fw-body').evaluate((e) => getComputedStyle(e).opacity)).toBe('1');
  // A second one, folded to its title bar; a third, closed; a fold inside a window.
  const map = await openWindow(page, 'map');
  await unfold(map, 'Orbit lines');
  await map.getByRole('button', { name: 'Collapse the Map window' }).click();
  await expect(map.locator('.fw-body')).toBeHidden();
  await windowOf(page, 'mission').locator('.fw-close').click();
  const before = await box(page, 'orbit');

  await page.reload();
  await settled(page);
  expect(await open(page)).toEqual(['map', 'orbit', 'readouts']);
  expect(await box(page, 'orbit')).toEqual(before);
  expect(await back()).toMatch(/0\.4\)$/);
  await expect(windowOf(page, 'map').locator('.fw-body')).toBeHidden();
  await toolButton(page, 'map').click(); // unfolds it, does not close it
  await expect(windowOf(page, 'map').locator('.fw-body')).toBeVisible();
  await expect(windowOf(page, 'map').locator('.path-row').first()).toBeAttached();
  expect(await windowOf(page, 'map').locator('details.path-lines').evaluate((d: HTMLDetailsElement) => d.open)).toBe(true);

  await page.getByRole('button', { name: 'Tidy up' }).click();
  expect(await open(page)).toEqual(['mission', 'readouts']);
  expect(await box(page, 'mission')).toEqual(first.mission);
  expect(await box(page, 'readouts')).toEqual(first.readouts);
  await openWindow(page, 'orbit');
  expect((await box(page, 'orbit')).x).toBeCloseTo(b0.x, 0);
  await page.reload();
  await settled(page);
  expect(await open(page)).toEqual(['mission', 'orbit', 'readouts']);
});

test('selecting a burn opens nothing; double-clicking it opens Burns, as does Details for Orbit', async ({ page }) => {
  await visit(page);
  await page.evaluate(() => (window as any).sendit.editor.addNode(180_000, { kind: 'orbital', body: 'earth' }, [100, 0, 0]));
  await settled(page);
  expect(await page.evaluate(() => (window as any).sendit.store.get().selectedNode)).toBe(0);
  expect(await open(page)).toEqual(['mission', 'readouts']);
  await page.evaluate(() => (window as any).sendit.store.set({ selectedNode: null }));
  await settleCamera(page);
  // On the timeline; interaction.e2e.ts double-clicks one on the map.
  await page.locator('.scrub-ticks .span.burn, .scrub-ticks .tick.node').first().dblclick({ force: true });
  await expect(windowOf(page, 'burn')).toBeVisible();
  await page.locator('.map-strip').getByRole('button', { name: 'Details' }).click();
  await expect(windowOf(page, 'orbit')).toBeVisible();
  await page.locator('.topbar .chip').click();
  await expect(windowOf(page, 'results')).toBeVisible();
  // Undo and redo are in the status bar.
  const n = () => page.evaluate(() => (window as any).sendit.nodesOf().length);
  await page.locator('.topbar').getByRole('button', { name: /^Undo/ }).click();
  expect(await n()).toBe(0);
  await page.locator('.topbar').getByRole('button', { name: /^Redo/ }).click();
  expect(await n()).toBe(1);
});

test('My readouts: five to start with; choose, search, remember; the numbers follow the flight', async ({ page }) => {
  await visit(page);
  const w = windowOf(page, 'readouts');
  const names = () => w.locator('.mr-list .mr-row > span').allTextContents();
  const value = (id: string) => w.locator(`.mr-list [data-readout="${id}"] > b`);
  expect(await names()).toEqual(['Apoapsis', 'Periapsis', 'Inclination', 'Period', 'Δv left at end']);
  expect(new Set(await w.locator('.mr-list .mr-row > span').evaluateAll((es) => es.map((e) => e.getClientRects().length + (e.scrollWidth > e.clientWidth && e.clientWidth ? 1 : 0)))), 'each name is on one line, whole').toEqual(new Set([1]));
  expect(new Set(await w.locator('.mr-list .mr-row').evaluateAll((es) => es.map((e) => Math.round(e.getBoundingClientRect().height)))).size, 'rows of one height').toBe(1);
  await openWindow(page, 'orbit');
  // The same number, in the same words, as in the Orbit window.
  const inOrbit = await windowOf(page, 'orbit').locator('.orbit-kv').filter({ hasText: 'Periapsis' }).first().locator('b').textContent();
  await expect(value('pe')).toHaveText(inOrbit!);
  await w.getByRole('button', { name: 'Choose' }).click();
  const find = w.getByRole('searchbox', { name: 'Find a number' });
  await expect(find).toBeFocused();
  expect(await w.locator('.mr-group legend').allTextContents()).toEqual(['Orbit', 'At the cursor', 'Target', 'Selected burn', 'Planned pass', 'Vehicle', 'Mission', 'Focused body']);
  await page.screenshot({ path: `${SHOTS}/choose.png` });
  await find.fill('burn Δv');
  await w.getByRole('checkbox', { name: /^Burn Δv/ }).check();
  await find.fill('period');
  await w.locator('input[data-readout="period"]').uncheck();
  await w.getByRole('button', { name: 'Done' }).click();
  expect(await names()).toEqual(['Apoapsis', 'Periapsis', 'Inclination', 'Δv left at end', 'Burn Δv']);
  await expect(value('bdv')).toHaveText('—');
  const dv = async () => Number((await value('dvleft').textContent())!.replace(/[^\d]/g, ''));
  const full = await dv();
  await page.evaluate(() => (window as any).sendit.editor.addNode(3000, { kind: 'orbital', body: 'earth' }, [250, 0, 0]));
  await settled(page);
  await expect(value('bdv')).toHaveText('250.0 m/s');
  await expect.poll(async () => Math.abs(full - (await dv()) - 250)).toBeLessThanOrEqual(2);
  await page.reload();
  await settled(page);
  expect(await names()).toEqual(['Apoapsis', 'Periapsis', 'Inclination', 'Δv left at end', 'Burn Δv']);
});

test('a click, drag or wheel on a window never reaches the map', async ({ page }) => {
  await visit(page);
  await page.evaluate(() => { const w = (window as any).sendit; w.camera.setDistance(4e7, true); w.store.set({ paused: true }); });
  const dur = await page.evaluate(() => (window as any).sendit.store.get().plan.duration as number);
  const p = await clickableTrajectoryPoint(page, [0.05, 0.03, 0.08, 0.12, 0.2].map((f) => dur * f));
  const w = await openWindow(page, 'launch');
  // Put the window's body over that trajectory point and make it short, so its content scrolls.
  await page.evaluate(({ x, y }) => {
    const l = (window as any).sendit.layout.windows.get('launch');
    Object.assign(l.state, { x: x - 150, y: y - 60, w: 300, h: 160, fit: false });
    l.placed = true;
    l.win.clamp();
  }, p);
  const body = (await w.locator('.fw-body').boundingBox())!;
  expect(p.x).toBeGreaterThan(body.x);
  expect(p.y).toBeGreaterThan(body.y);
  expect(p.x).toBeLessThan(body.x + body.width);
  expect(p.y).toBeLessThan(body.y + body.height);
  const nodes0 = await page.evaluate(() => (window as any).sendit.nodesOf().length);
  const cam = () => page.evaluate(() => { const c = (window as any).sendit.camera; return { az: c.azimuth, el: c.elevation, d: c.targetDistance }; });
  const cam0 = await cam();
  await page.mouse.click(body.x + 4, body.y + 60);
  await page.mouse.dblclick(body.x + 4, body.y + 60);
  await page.waitForTimeout(300);
  await expect(page.locator('.tap-pop')).toBeHidden();
  await page.mouse.move(body.x + 5, body.y + 40);
  await page.mouse.down();
  await page.mouse.move(body.x + 200, body.y + 100, { steps: 8 });
  await page.mouse.up();
  const scroll = () => w.locator('.fw-body').evaluate((e) => e.scrollTop);
  const sc0 = await scroll();
  await page.mouse.move(body.x + 5, body.y + 80);
  await page.mouse.wheel(0, 200);
  await page.waitForTimeout(400);
  expect(await scroll()).toBeGreaterThan(sc0);
  expect(await page.evaluate(() => (window as any).sendit.nodesOf().length)).toBe(nodes0);
  const cam1 = await cam();
  expect(cam1.az).toBeCloseTo(cam0.az, 6);
  expect(cam1.el).toBeCloseTo(cam0.el, 6);
  expect(cam1.d / cam0.d).toBeCloseTo(1, 6);
  // Control: the same wheel on the open map does zoom (so the check above can fail).
  await page.mouse.move(60, 450);
  await page.mouse.wheel(0, 200);
  await page.waitForTimeout(400);
  expect((await cam()).d / cam0.d).not.toBeCloseTo(1, 3);
});

/** Names on the map whose dot or text is under a window. */
const showThrough = (page: Page) => page.evaluate(() => {
  const wins = [...document.querySelectorAll('.float-win')].map((w) => w.getBoundingClientRect());
  return [...document.querySelectorAll<HTMLElement>('.label > .dot, .label > .text')].filter((e) => e.checkVisibility()).filter((e) => {
    const r = e.getBoundingClientRect();
    // (A dot may reach over a window's edge.)
    const x = r.x + r.width / 2, y = r.y + r.height / 2;
    return r.width > 0 && wins.some((w) => (e.className === 'dot' ? x > w.x && x < w.right && y > w.y && y < w.bottom : r.right > w.x + 1 && r.x < w.right - 1 && r.bottom > w.y + 1 && r.y < w.bottom - 1));
  }).map((e) => e.parentElement!.textContent);
});

test('no name on the map shows through a window, also while one is dragged over it; it is back when the window is gone', async ({ page }) => {
  await visit(page);
  await page.evaluate(() => { const w = (window as any).sendit; w.camera.setDistance(1.5e12, true); w.store.set({ paused: true }); });
  await settleCamera(page);
  const names = () => page.locator('.label > .text:visible').allTextContents();
  const w = await openWindow(page, 'orbit');
  await frames(page);
  expect(await showThrough(page)).toEqual([]);
  // Over the Sun's name, or whichever is nearest the middle.
  const at = await page.evaluate(() => {
    const all = [...document.querySelectorAll('.label > .text')].filter((e) => e.checkVisibility()).map((e) => ({ name: e.textContent!, r: e.getBoundingClientRect() }));
    const mid = (r: DOMRect) => Math.hypot(r.x - innerWidth / 2, r.y - innerHeight / 2);
    const n = all.sort((a, b) => mid(a.r) - mid(b.r))[0];
    return { name: n.name, x: n.r.x, y: n.r.y };
  });
  const tb = (await w.locator('.fw-title').boundingBox())!;
  await page.mouse.move(tb.x + 20, tb.y + 10);
  await page.mouse.down();
  await page.mouse.move(at.x, at.y - 60, { steps: 6 });
  await frames(page);
  expect(await names()).not.toContain(at.name);
  expect(await showThrough(page)).toEqual([]);
  await page.mouse.up();
  await w.locator('.fw-close').click();
  await expect.poll(names).toContain(at.name);
});

test('the Burns window fits what it holds; its list and its fields leave the wheel to the window', async ({ page }) => {
  await visit(page);
  const w = await openWindow(page, 'burn');
  const empty = (await box(page, 'burn')).height;
  expect(empty).toBeLessThan(160);
  await page.evaluate(() => { for (let i = 0; i < 12; i++) (window as any).sendit.editor.addNode(3000 + 3000 * i, { kind: 'orbital', body: 'earth' }, [5, 0, 0]); });
  await settled(page);
  const fits = await w.locator('.fw-body').evaluate((e) => e.scrollHeight - e.clientHeight);
  expect(fits).toBeLessThanOrEqual(1);
  expect((await box(page, 'burn')).height).toBeLessThan(520);
  await page.evaluate(() => {
    const l = (window as any).sendit.layout.windows.get('burn');
    Object.assign(l.state, { h: 260, fit: false });
    l.placed = true;
    l.win.clamp();
  });
  const view = () => page.evaluate(() => { const s = (window as any).sendit; return { d: s.camera.targetDistance, dv: s.nodesOf().map((n: any) => n.node.dv[0]) }; });
  const was = await view();
  const list = (await w.locator('.node-list').boundingBox())!;
  // How far it has scrolled, given 30 of the page's own frames to start: a slow runner took 5 s to answer two reads (#283).
  const scrolled = (sel: string) => w.locator(sel).evaluate(async (e) => {
    for (let i = 0; i < 30 && e.scrollTop === 0; i++) await new Promise((r) => requestAnimationFrame(r));
    return e.scrollTop;
  });
  await w.locator('.node-list').evaluate((e) => { e.scrollTop = 0; });
  await page.mouse.move(list.x + 100, list.y + 60);
  await page.mouse.wheel(0, 80);
  expect(await scrolled('.node-list')).toBeGreaterThan(0);
  // Over a field without the focus the window scrolls, and at either end nothing else does.
  await w.locator('.fw-body').evaluate((e) => { e.scrollTop = 0; });
  await w.locator('.node-list').evaluate((e) => { e.scrollTop = 1e6; });
  for (let i = 0; i < 6; i++) {
    await page.mouse.wheel(0, 300);
    await page.waitForTimeout(120);
  }
  expect(await scrolled('.fw-body')).toBeGreaterThan(0);
  expect(await view()).toEqual(was);
});

test('a window that reaches down to the bottom bar moves up when the bar grows, not when it is pressed', async ({ page }) => {
  await visit(page);
  await openWindow(page, 'map');
  await unfold(windowOf(page, 'map'), 'Orbit lines');
  await openWindow(page, 'mission');
  const foot = () => page.locator('.bottom').evaluate((e) => e.getBoundingClientRect().y);
  const was = await foot();
  await page.locator('.bottom').evaluate((e) => { e.style.minHeight = `${e.clientHeight + 40}px`; });
  expect(await foot()).toBeLessThan(was - 20);
  const map = () => box(page, 'map');
  await expect.poll(async () => { const b = await map(); return b.y + b.height; }).toBeLessThanOrEqual(await foot());
  const at = await map();
  await windowOf(page, 'map').locator('.fw-title').click();
  expect(await map()).toEqual(at);
});

test('the Mission window stays in its corner whatever the mission says', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await visit(page);
  const r = await box(page, 'readouts');
  for (const id of ['lunar-flyby', 'geo-from-leo', 'sandbox']) {
    await page.evaluate((m) => (window as any).sendit.editor.selectMission(m), id);
    await settled(page);
    const b = await box(page, 'mission');
    expect(b.x + b.width, id).toBeCloseTo(r.x + r.width, 0);
    expect(b.y, id).toBeGreaterThanOrEqual(r.y + r.height);
  }
});

test('windows stay on the screen when the browser window shrinks', async ({ page }) => {
  await visit(page);
  for (const id of ['orbit', 'map', 'burn'] as const) await openWindow(page, id);
  await page.evaluate(() => {
    const w = (window as any).sendit.layout.windows.get('orbit');
    Object.assign(w.state, { x: 1000, y: 500, w: 400, h: 380, fit: false });
    w.placed = true;
    w.win.clamp();
  });
  // The page hears of its new size with one of its next frames, on a slow runner long after setViewportSize is done (#283).
  // This listener comes after the app's own; what the app watches with a ResizeObserver follows in the same frame.
  await page.evaluate(() => {
    (window as any).resized = new Promise<void>((done) => window.addEventListener('resize', () => requestAnimationFrame(() => requestAnimationFrame(() => done())), { once: true }));
  });
  await page.setViewportSize({ width: 1240, height: 640 });
  await page.evaluate(() => (window as any).resized);
  for (const id of await open(page)) {
    const b = await box(page, id as WindowId);
    expect(b.x + b.width, id).toBeLessThanOrEqual(1240);
    expect(b.y + b.height, id).toBeLessThanOrEqual(640);
    expect(b.x, id).toBeGreaterThanOrEqual(0);
    expect(b.y, id).toBeGreaterThanOrEqual(0);
  }
});

test('a layout saved by the version with tabs is a first visit, but the planner keeps its place', async ({ page }) => {
  const place = { x: 300, y: 120, w: 500, h: 420, collapsed: false, opacity: 0.8, z: 3 };
  await visit(page, { 'sendit.layout.v1': { tab: 'orbit', widths: { left: 280, right: 460 }, rightCollapsed: true, panelFloats: { wide: { nodes: { ...place, x: 10 } } }, windows: { planner: place } } });
  expect(await open(page)).toEqual(['mission', 'readouts']);
  expect(await page.evaluate(() => localStorage.getItem('sendit.layout.v1'))).toBeNull();
  await toolButton(page, 'planner').click();
  expect(await box(page, 'planner')).toEqual({ x: 300, y: 120, width: 500, height: 420 });
  // A notice is seen even with the Mission window closed.
  await windowOf(page, 'mission').locator('.fw-close').click();
  await page.evaluate(() => (window as any).sendit.store.set({ notice: 'Something to know.' }));
  await expect(windowOf(page, 'mission').locator('.notice')).toContainText('Something to know.');
  // Nonsense in its place does no harm either.
  await visit(page, { 'sendit.windows.v1': { burn: 7, orbit: { open: true, place: { x: 'a' } } }, 'sendit.readouts.v1': { a: 1 }, 'sendit.folds.v1': 3 });
  expect(await open(page)).toEqual(['orbit']);
});
