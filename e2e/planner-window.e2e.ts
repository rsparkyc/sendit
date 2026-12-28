/**
 * The planner as a window over the map (Chromium): it leaves the body in focus uncovered, the map, its gizmo, the
 * clock and the shortcuts work while it is open, it moves, resizes and is remembered, Escape closes it only when that
 * is the sensible reading, a transfer's burn is brought into view, and results of an earlier plan say so.
 * Screenshots go to test-results/planner-window/.
 */
import { expect, test, type Page } from './test';
import { toolButton } from './windows';
import { frames, settleCamera } from './view';

const BASE = 'http://localhost:4173';
const SHOTS = 'test-results/planner-window';

test.skip(({ browserName }) => browserName !== 'chromium', 'UI checks run in Chromium');
test.use({ viewport: { width: 1600, height: 1000 } });

const errors: string[] = [];
test.beforeEach(({ page }) => {
  errors.length = 0;
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/GL Driver Message|GPU stall/.test(m.text())) errors.push(m.text()); });
});
test.afterEach(() => { expect(errors).toEqual([]); });

async function settled(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const s = (window as any).sendit?.store.get();
    return s && s.replay && s.replay.plan === s.plan && s.replayStatus === 'idle' && s.replay.preview === null && s.loadingTarget === null;
  }, null, { timeout: 120_000 });
}

async function open(page: Page) {
  await page.goto(`${BASE}/`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`${BASE}/`);
  await settled(page);
  await toolButton(page, 'planner').click();
  const pl = page.locator('.planner');
  await expect(pl).toBeVisible();
  return pl;
}

const cam = (page: Page) => page.evaluate(() => { const c = (window as any).sendit.camera; return { az: c.azimuth, d: c.targetDistance }; });
const dv0 = (page: Page) => page.evaluate(() => [...(window as any).sendit.nodesOf()[0].node.dv]);

for (const [w, h] of [[1600, 1000], [1280, 720]]) {
  test(`opens beside the body in focus at ${w}x${h}, its plot and buttons in view`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    const pl = await open(page);
    const b = (await pl.boundingBox())!;
    const center = await page.evaluate(() => { const f = (window as any).sendit.layout.freeRect(); return (f.left + innerWidth - f.right) / 2; });
    expect(b.x + b.width).toBeLessThan(center - 60);
    expect(b.width * b.height).toBeLessThan(0.35 * w * h);
    // No backdrop: the map itself is what is under the pointer beside the window.
    expect(await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.id, [center + 150, h / 2 + 100])).toBe('view');
    const plot = (await pl.locator('.pl-transfer .pl-canvas').boundingBox())!;
    const insert = (await pl.getByRole('button', { name: 'Insert departure burn' }).boundingBox())!;
    expect(plot.y + plot.height).toBeLessThanOrEqual(insert.y);
    expect(insert.y + insert.height).toBeLessThanOrEqual(b.y + b.height);
  });
}

test('the map stays live: orbit, zoom, a gizmo drag, play and shortcuts with the planner open', async ({ page }) => {
  const pl = await open(page);
  await settleCamera(page);
  const c0 = await cam(page);
  await page.mouse.move(900, 720);
  await page.mouse.down();
  await page.mouse.move(980, 720, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => (await cam(page)).az).not.toBe(c0.az);
  await page.mouse.wheel(0, -300);
  await expect.poll(async () => (await cam(page)).d).toBeLessThan(c0.d);
  // Over the window, the wheel is the window's.
  await settleCamera(page);
  const c1 = await cam(page);
  await page.mouse.move(200, 400);
  await page.mouse.wheel(0, -300);
  await frames(page, 3);
  expect((await cam(page)).d).toBe(c1.d);
  // A gizmo handle.
  await page.evaluate(() => {
    const s = (window as any).sendit;
    s.editor.setDuration(4 * 3600);
    s.editor.addNode(3000, { kind: 'orbital', body: 'earth' }, [5, 0, 0]);
    const t = s.store.get().plan.epoch + 3000;
    s.store.set({ selectedNode: 0, t, paused: true, loadingTarget: t, focus: -1 });
    s.camera.setDistance(4e6);
  });
  await settled(page);
  await settleCamera(page);
  const grip = (await page.getByTestId('gizmo-time').boundingBox())!;
  const id = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('[data-testid^="gizmo-"]')].filter((e) => e.dataset.testid !== 'gizmo-time' && e.getBoundingClientRect().width > 0)
    .find((e) => { const r = e.getBoundingClientRect(); return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest('[data-testid]') === e; })?.dataset.testid);
  const handle = (await page.getByTestId(id!).boundingBox())!;
  const at = { x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 };
  const out = { x: at.x - grip.x - grip.width / 2, y: at.y - grip.y - grip.height / 2 };
  const n = Math.hypot(out.x, out.y);
  const was = await dv0(page);
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + (60 * out.x) / n, at.y + (60 * out.y) / n, { steps: 6 });
  await expect.poll(() => dv0(page)).not.toEqual(was);
  await page.mouse.up();
  await expect(pl).toBeVisible();
  await settled(page);
  // Space plays, also right after a click on a planner button; typed in a field it is only text.
  await pl.getByRole('tab', { name: 'Correct course' }).click();
  const paused = () => page.evaluate(() => (window as any).sendit.store.get().paused);
  expect(await paused()).toBe(true);
  await page.keyboard.press('Space');
  await expect.poll(paused).toBe(false);
  await expect(pl.getByRole('tab', { name: 'Correct course' })).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Space');
  await expect.poll(paused).toBe(true);
  await pl.locator('select[title="The pass to aim for"]').selectOption('other');
  const alt = pl.locator('.pl-course input[aria-label="Closest-approach altitude, km"]');
  await alt.click();
  await page.keyboard.press('Space');
  await page.keyboard.press('Delete');
  expect(await paused()).toBe(true);
  expect(await page.evaluate(() => (window as any).sendit.store.get().plan.burns.length)).toBe(1);
});

test('moves, resizes and is remembered; stays on screen when the browser window shrinks', async ({ page }) => {
  const pl = await open(page);
  const b0 = (await pl.boundingBox())!;
  const bar = (await pl.locator('.fw-title').boundingBox())!;
  await page.mouse.move(bar.x + 60, bar.y + 6);
  await page.mouse.down();
  await page.mouse.move(bar.x + 660, bar.y + 46, { steps: 6 });
  await page.mouse.up();
  const se = (await pl.locator('.fw-rz.se').boundingBox())!;
  await page.mouse.move(se.x + 8, se.y + 8);
  await page.mouse.down();
  await page.mouse.move(se.x + 68, se.y - 92, { steps: 6 });
  await page.mouse.up();
  const b1 = (await pl.boundingBox())!;
  expect(Math.abs(b1.x - b0.x - 600)).toBeLessThan(3);
  expect(Math.abs(b1.width - b0.width - 60)).toBeLessThan(3);
  expect(Math.abs(b1.height - b0.height + 100)).toBeLessThan(3);
  await page.reload();
  await settled(page);
  // It is open again, where it was.
  await expect(pl).toBeVisible();
  expect(await pl.boundingBox()).toEqual(b1);
  await page.setViewportSize({ width: 1210, height: 640 });
  await expect.poll(async () => { const b = (await pl.boundingBox())!; return b.x >= 0 && b.y >= 0 && b.x + b.width <= 1210 && b.y + b.height <= 640; }).toBe(true);
  await pl.getByRole('button', { name: 'Close planner' }).click();
  await expect(pl).toHaveCount(0);
  // Closed, it keeps its place and stays closed.
  await page.reload();
  await settled(page);
  await expect(pl).toHaveCount(0);
});

test('Escape: gives up a zoom box, leaves a field, clears a selection on the map, then closes the planner', async ({ page }) => {
  const pl = await open(page);
  await pl.getByRole('button', { name: 'Compute porkchop' }).click();
  await expect(pl.locator('.pl-status')).toContainText('transfers in', { timeout: 60_000 });
  const status = await pl.locator('.pl-status').textContent();
  const c = (await pl.locator('.pl-transfer .pl-canvas').boundingBox())!;
  await page.mouse.move(c.x + 120, c.y + 60);
  await page.mouse.down();
  await page.mouse.move(c.x + 220, c.y + 140, { steps: 5 });
  await page.keyboard.press('Escape');
  await page.mouse.move(c.x + 240, c.y + 150, { steps: 2 });
  await page.mouse.up();
  await expect(pl).toBeVisible();
  await expect(pl.getByRole('button', { name: 'Zoom out' })).toBeHidden();
  expect(await pl.locator('.pl-status').textContent()).toBe(status);
  // In a field: the field first, then the window.
  await pl.getByRole('tab', { name: 'Correct course' }).click();
  await pl.locator('select[title="The pass to aim for"]').selectOption('other');
  await pl.locator('.pl-course input[aria-label="Closest-approach altitude, km"]').click();
  await page.keyboard.press('Escape');
  await expect(pl).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(pl).toHaveCount(0);
  await expect(toolButton(page, 'planner')).toBeFocused();
  // From the map: the selected burn first.
  await toolButton(page, 'planner').click();
  await page.evaluate(() => { (window as any).sendit.editor.addNode(3000, { kind: 'orbital', body: 'earth' }, [5, 0, 0]); (document.activeElement as HTMLElement).blur(); });
  const selected = () => page.evaluate(() => (window as any).sendit.store.get().selectedNode);
  expect(await selected()).toBe(0);
  await page.keyboard.press('Escape');
  expect(await selected()).toBeNull();
  await expect(pl).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(pl).toHaveCount(0);
});

test('a transfer put in the plan shows on the map beside the window; an edit marks its result', async ({ page }) => {
  test.setTimeout(180_000);
  const pl = await open(page);
  await pl.getByRole('button', { name: 'Compute porkchop' }).click();
  await expect(pl.locator('.pl-status')).toContainText('transfers in', { timeout: 60_000 });
  const insert = pl.getByRole('button', { name: 'Insert departure burn' });
  await expect(insert).toBeDisabled();
  await pl.getByRole('button', { name: 'Select minimum' }).click();
  await insert.click();
  const result = pl.locator('.pl-use .pl-result');
  await expect(result).toContainText('Inserted burn', { timeout: 60_000 });
  await settled(page);
  await settleCamera(page);
  await expect(pl).toBeVisible();
  // The burn, and every handle of its gizmo, is clear of the window.
  const right = (await pl.boundingBox())!;
  const parts = () => page.locator('[data-testid^="gizmo-"]:visible').evaluateAll((es) => es.map((e) => e.getBoundingClientRect().left));
  await expect.poll(async () => (await parts()).length).toBeGreaterThan(4);
  expect(Math.min(...await parts())).toBeGreaterThan(right.x + right.width);
  await page.screenshot({ path: `${SHOTS}/inserted.png` });
  // Refined, then edited on the map: the result says it is for another plan; Undo makes it current again.
  await pl.getByRole('button', { name: 'Refine' }).click();
  await expect(result).toHaveAttribute('data-ok', 'true', { timeout: 120_000 });
  await expect(result.locator('.pl-stale')).toHaveCount(0);
  await page.evaluate(() => (window as any).sendit.editor.nudgeDv(0, 0, 5));
  await expect(result.locator('.pl-stale')).toContainText('The plan has changed since.');
  await page.evaluate(() => (window as any).sendit.editor.undo());
  await expect(result.locator('.pl-stale')).toHaveCount(0);
  await page.evaluate(() => (window as any).sendit.editor.nudgeDv(0, 0, 5));
  await result.getByRole('button', { name: 'Recalculate' }).click();
  await expect(result.locator('.pl-stale')).toHaveCount(0);
  await expect(result).toHaveAttribute('data-ok', 'true', { timeout: 120_000 });
  // The burn deleted: there is nothing to refine, and it can be inserted again.
  await page.evaluate(() => (window as any).sendit.editor.removeNode(0));
  await expect(insert).toBeEnabled();
  await expect(pl.getByRole('button', { name: 'Refine' })).toBeHidden();
});
