/** A node crossing is selected as an apsis is: from its row in Results → Events and from its marker on the map. */
import { expect, test, type Page } from './test';
import { allWindows, openWindow } from './windows';

const BASE = 'http://localhost:4173';
const SHOTS = process.env.NODES_SHOTS;

test.skip(({ browserName }) => browserName !== 'chromium', 'UI checks run in Chromium');
test.use({ viewport: { width: 1440, height: 900 } });

const settled = (page: Page) => page.waitForFunction(() => {
  const w = (window as any).sendit, s = w?.store.get();
  return s && s.replay && s.replay.plan === s.plan && s.replayStatus === 'idle' && s.replay.preview === null && s.loadingTarget === null && !w.lines.pending();
}, null, { timeout: 120_000 });
const shot = async (page: Page, name: string) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` }); };
/** Mission time of the cursor, s. */
const cursor = (page: Page): Promise<number> => page.evaluate(() => { const s = (window as any).sendit.store.get(); return s.t - s.plan.epoch; });
/** Mission times of the crossings, s. */
const crossings = (page: Page): Promise<{ t: number; ascending: boolean }[]> => page.evaluate(() => { const w = (window as any).sendit; return w.crossings().map((c: any) => ({ t: c.t - w.store.get().plan.epoch, ascending: c.ascending })); });
const lit = (page: Page) => page.locator('.event-row.selected');
const nodeRows = (page: Page) => page.locator('.event-row.pnode');
const apsisRows = (page: Page) => page.locator('.event-row:is(.k-apoapsis, .k-periapsis)');

/** A transfer orbit from low orbit (burn at `at` s; `dv` 0: none). Not much more than once round, its nodes and apsides each have a row of their own. */
async function open(page: Page, days: number, dv = 2491, at = 1666.6): Promise<void> {
  await page.goto(`${BASE}/`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`${BASE}/`);
  await settled(page);
  await page.evaluate(() => (window as any).sendit.editor.selectMission('geo-from-leo'));
  await settled(page);
  await page.evaluate(([d, v, t]) => {
    const e = (window as any).sendit.editor;
    if (v) e.addNode(t, { kind: 'orbital', body: 'earth' }, [v, 0, 0]);
    e.setDuration(d * 86400);
  }, [days, dv, at]);
  await settled(page);
  await page.evaluate(() => {
    const w = (window as any).sendit;
    w.store.set({ focus: w.bodies.indexOf('earth'), selectedNode: null });
    w.camera.setDistance(1.4e8, true);
  });
  // (How far off each pass can be comes after the flight, and makes the rows anew.)
  if (dv) await page.waitForFunction(() => { const w = (window as any).sendit; return w.aheadSettled() && !!w.store.get().spread; });
  await openWindow(page, 'results');
}

test('a node row is selected, one with the apsides, and Escape lets go of it', async ({ page }) => {
  await open(page, 0.6);
  await apsisRows(page).first().click();
  await expect(lit(page)).toHaveCount(1);
  await expect(lit(page)).toHaveClass(/k-(apo|peri)apsis/);
  await shot(page, '1-apsis-row');

  const all = await crossings(page);
  for (const asc of [true, false]) {
    const i = all.findIndex((c) => c.ascending === asc);
    await nodeRows(page).nth(i).click();
    await expect(lit(page)).toHaveCount(1);
    await expect(nodeRows(page).nth(i)).toHaveClass(/selected/);
    expect(await cursor(page)).toBeCloseTo(all[i].t, 3);
    await expect(page.locator('.label.pnode.selected .dot:visible')).toHaveCount(1);
    await expect(page.locator('.label.ev.selected .dot:visible')).toHaveCount(0);
    await shot(page, asc ? '2-ascending-row' : '3-descending-row');
  }

  await apsisRows(page).first().click();
  await expect(lit(page)).toHaveCount(1);
  await expect(lit(page)).toHaveClass(/k-(apo|peri)apsis/);
  await expect(page.locator('.label.pnode.selected .dot:visible')).toHaveCount(0);

  await nodeRows(page).first().focus();
  await page.keyboard.press('Enter');
  await expect(nodeRows(page).first()).toHaveClass(/selected/);
  await page.keyboard.press('Escape');
  await expect(lit(page)).toHaveCount(0);
  await expect(page.locator('.label.pnode.selected .dot:visible')).toHaveCount(0);
});

test('a node picked on the map lights its row, and an apsis picked there takes over', async ({ page }) => {
  // Burned a quarter of the way round from a node: the nodes stand clear of the apsides. Seen from above, none is behind the Earth.
  await open(page, 0.6, 2491, 3000);
  await page.evaluate(() => { const c = (window as any).sendit.camera; c.elevation = 1.3; c.setDistance(1e8, true); });
  const pick = async (key: string) => {
    await allWindows(page, false); // (no marker is named under one)
    // (The markers follow the camera in the next frame: two looks within one would find them still where they were.)
    const at = () => page.evaluate(async (k) => { await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); const e = document.querySelector(`.label[data-key="${k}"] .dot`)!.getBoundingClientRect(); return { x: e.x + e.width / 2, y: e.y + e.height / 2 }; }, key);
    await expect(page.locator(`.label[data-key="${key}"] .dot`)).toBeVisible();
    let was = await at();
    await expect.poll(async () => { const p = was; was = await at(); return Math.hypot(was.x - p.x, was.y - p.y); }).toBeLessThan(0.5);
    await page.mouse.click(was.x, was.y);
    await expect(page.locator('.tap-pop')).toBeVisible();
  };
  const all = await crossings(page);
  const i = all.length - 1;
  await pick(`pn:${i}`);
  expect(await cursor(page)).toBeCloseTo(all[i].t, 3);
  await expect(page.locator(`.label.selected[data-key="pn:${i}"]`)).toHaveCount(1);
  await shot(page, '4-picked-on-map');
  await openWindow(page, 'results');
  await expect(lit(page)).toHaveCount(1);
  await expect(nodeRows(page).nth(i)).toHaveClass(/selected/);
  await nodeRows(page).nth(i).scrollIntoViewIfNeeded();
  await shot(page, '5-picked-on-map-row');

  const apo = await page.evaluate(() => (window as any).sendit.store.get().replay.result.events.findIndex((e: any) => e.body === 'earth' && e.kind === 'apoapsis' && e.altitude > 3e7));
  await pick(`ev:${apo}`);
  await openWindow(page, 'results');
  await expect(lit(page)).toHaveCount(1);
  await expect(lit(page)).toHaveClass(/k-apoapsis/);
});

test('a selected node keeps its group open, and its place through edits; another plane has other nodes', async ({ page }) => {
  await open(page, 1, 0);
  const group = page.locator('.plane-list .apsis-group').first();
  await expect(group).toHaveAttribute('aria-expanded', 'false');
  await group.click();
  await nodeRows(page).nth(2).click();
  await group.click(); // (folds nothing: the selected one is in it)
  await group.click();
  await expect(group).toHaveAttribute('aria-expanded', 'true');
  await expect(nodeRows(page).nth(2)).toHaveClass(/selected/);
  await shot(page, '6-in-a-group');
  // Kept on the map too, while the cursor is far from it.
  await page.evaluate(() => { const w = (window as any).sendit; w.store.set({ t: w.store.get().plan.epoch + 80000 }); });
  await expect(page.locator('.label.pnode.selected .dot:visible')).toHaveCount(1);

  const before = await crossings(page);
  const selected = () => page.evaluate(() => { const w = (window as any).sendit; return w.crossings().indexOf(w.store.get().selectedCrossing); });
  expect(await selected()).toBe(2);
  // A burn after it: the same node, at the same time.
  await page.evaluate((t) => (window as any).sendit.editor.addNode(t, { kind: 'orbital', body: 'earth' }, [500, 0, 0]), before[6].t + 600);
  await settled(page);
  expect(await selected()).toBe(2);
  // A burn before it: still the same one of the flight, at another time.
  await page.evaluate((t) => (window as any).sendit.editor.addNode(t, { kind: 'orbital', body: 'earth' }, [100, 0, 0]), before[0].t + 900);
  await settled(page);
  const after = await crossings(page);
  expect(await selected()).toBe(2);
  expect(after[2].ascending).toBe(before[2].ascending);
  expect(Math.abs(after[2].t - before[2].t)).toBeGreaterThan(1);
  await expect(lit(page)).toHaveCount(1);

  await page.evaluate(() => { const w = (window as any).sendit; w.viewSettings.nodePlane = 'ecliptic'; w.store.set({ frame: { ...w.store.get().frame } }); });
  await page.waitForFunction(() => (window as any).sendit.crossingLabel() === 'the ecliptic');
  await settled(page);
  await expect(lit(page)).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).sendit.store.get().selectedCrossing)).toBeNull();
});

test('the selected burn stays selected when a node is picked; L locks the node\'s label, and a click on that selects it again', async ({ page }) => {
  await open(page, 0.6);
  const selected = () => page.evaluate(() => { const w = (window as any).sendit, s = w.store.get(); return { burn: s.selectedNode, node: w.crossings().indexOf(s.selectedCrossing) }; });
  const pickNode = async () => {
    await openWindow(page, 'results');
    await nodeRows(page).nth(1).click();
    await expect(nodeRows(page).nth(1)).toHaveClass(/selected/);
  };
  await openWindow(page, 'burn');
  await page.locator('.node-row').first().click();
  expect(await selected()).toEqual({ burn: 0, node: -1 });
  await pickNode();
  expect(await selected()).toEqual({ burn: 0, node: 1 });
  await openWindow(page, 'burn');
  await expect(page.locator('.node-row.selected')).toHaveCount(1);
  await page.locator('.node-row').first().click(); // (nor does a burn let go of the node)
  expect(await selected()).toEqual({ burn: 0, node: 1 });

  await pickNode();
  await page.keyboard.press('l');
  await expect(page.locator('.lock-label')).toHaveCount(1);
  await expect(page.locator('.lock-label')).toContainText('AN');
  await apsisRows(page).first().click();
  expect((await selected()).node).toBe(-1);
  await allWindows(page, false);
  await page.locator('.lock-label').getByText('AN').click();
  expect((await selected()).node).toBe(1);
  await openWindow(page, 'results');
  await expect(lit(page)).toHaveCount(1);
  await expect(nodeRows(page).nth(1)).toHaveClass(/selected/);
});
