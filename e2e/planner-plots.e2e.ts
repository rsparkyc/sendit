/**
 * The planner's porkchop plots all take the same gestures (Chromium): every check here runs on the Transfer plot and
 * on a Flyby chain leg's plot. What each of them computes and shows is in planner.e2e.ts and planner-zoom.e2e.ts.
 * Screenshots go to test-results/planner-plots/.
 */
import { expect, test, type Locator, type Page } from './test';
import { canvasOf, plotKey, plotState, spot, valueAt } from './plots';
import { frames } from './view';
import { toolButton } from './windows';

const BASE = 'http://localhost:4173';
const SHOTS = 'test-results/planner-plots';

test.skip(({ browserName }) => browserName !== 'chromium', 'UI checks run in Chromium');
// Low enough that both tabs have something to scroll.
test.use({ viewport: { width: 1500, height: 760 } });

const errors: string[] = [];
test.beforeEach(({ page }) => {
  errors.length = 0;
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/GL Driver Message|GPU stall/.test(m.text())) errors.push(m.text()); });
});
test.afterEach(() => { expect(errors).toEqual([]); });

/** Open the planner with the plot computed and a dot on it, at rest and in view. */
async function open(page: Page, name: string): Promise<Locator> {
  await page.goto(`${BASE}/`);
  await page.waitForFunction(() => {
    const s = (window as any).sendit?.store.get();
    return s && s.replay && s.replay.plan === s.plan && s.replayStatus === 'idle' && s.replay.preview === null && s.loadingTarget === null;
  }, null, { timeout: 120_000 });
  await toolButton(page, 'planner').click();
  const pl = page.locator('.planner');
  if (name === 'transfer') {
    await pl.getByRole('button', { name: 'Compute porkchop' }).click();
    await expect(pl.locator('.pl-status')).toContainText('transfers in', { timeout: 60_000 });
    await pl.getByRole('button', { name: 'Select minimum' }).click();
  } else await pl.getByRole('tab', { name: 'Flyby chain' }).click();
  await rested(page, name);
  await canvasOf(page, name).evaluate((e) => e.scrollIntoView({ block: 'center' }));
  await frames(page, 3);
  return pl;
}

/** The axes are where they were going, and what is on them is computed for them. */
const rested = (page: Page, name: string) => page.waitForFunction((name) => {
  const p = (window as any).sendit.planner;
  if (name === 'transfer') return !p.chart.gliding && p.computed === p.chart.goal && p.zoomJob === null;
  return !p.chainUi.queued && !p.chainUi.plots.some((q: any) => q.gliding) && (document.querySelector('.pl-legplots') as HTMLElement).dataset.state === 'ready';
}, name, { timeout: 60_000 });

for (const name of ['transfer', 'leg-1']) {
  const tab = name === 'transfer' ? '.pl-transfer' : '.pl-chain';
  const box = (page: Page) => page.locator(`.pl-plot[data-plot="${name}"]`);
  const tip = (page: Page) => box(page).locator('.pl-tip');
  const dot = (page: Page) => box(page).getByRole('slider');
  const said = async (page: Page) => (await dot(page).getAttribute('aria-valuetext'))!;
  const top = (page: Page) => page.locator(`${tab} .pl-scroll`).evaluate((e) => e.scrollTop);
  /** The label by the pointer: departure, days of flight, km/s of the whole thing. */
  const told = async (page: Page) => {
    await frames(page, 2);
    const text = (await tip(page).innerText()).replace(/\s+/g, ' ');
    const m = /^(\d{4}-\d\d-\d\d) → \d{4}-\d\d-\d\d (\d+) d.*?([\d.]+) km\/s(?: A flyby is too low)?$/.exec(text);
    expect(m, text).not.toBeNull();
    return { date: m![1], days: m![2], dv: m![3] };
  };

  test(`${name}: a click puts the dot where the label said, on release; the label stays in the plot, off the pointer`, async ({ page }) => {
    const pl = await open(page, name);
    const s = await plotState(page, name);
    for (const [u, v] of [[0.35, 0.4], [0.7, 0.3], [0.97, 0.05]]) {
      const at = spot(s, u, v);
      await page.mouse.move(at.x, at.y);
      const t = await told(page);
      const b = (await tip(page).boundingBox())!;
      expect(b.x >= s.area.x && b.y >= s.area.y && b.x + b.width <= s.area.x + s.area.w && b.y + b.height <= s.area.y + s.area.h).toBe(true);
      expect(at.x > b.x && at.x < b.x + b.width && at.y > b.y && at.y < b.y + b.height).toBe(false);
      await page.screenshot({ path: `${SHOTS}/${name}-hover-${u}.png` });
      const was = await said(page);
      await page.mouse.down();
      await frames(page, 2);
      expect(await said(page)).toBe(was);
      await page.mouse.up();
      await expect.poll(() => said(page)).toContain(`Departure ${t.date}`);
      expect(await said(page)).toContain(`flight time ${t.days} days`);
      await expect(pl.locator(`${tab} .pl-foot`)).toContainText(t.dv);
      await expect(dot(page)).toBeFocused();
      await rested(page, name);
      // (A chain's plot moves along with a dot put at its edge.)
      if (u < 0.9) {
        const now = await plotState(page, name);
        expect(Math.hypot(now.dot!.x - at.x, now.dot!.y - at.y)).toBeLessThan(5);
        expect(now.goal).toEqual(s.goal);
      }
    }
    await page.mouse.move(s.area.x + s.area.w + 200, s.area.y);
    await expect(tip(page)).toBeHidden();
  });

  test(`${name}: the wheel scrolls the planner and says how to zoom; with the key it zooms about the pointer`, async ({ page }) => {
    await open(page, name);
    const key = await plotKey(page);
    await page.locator(`${tab} .pl-scroll`).evaluate((e) => { e.scrollTop = 0; });
    if (name !== 'transfer') await canvasOf(page, name).evaluate((e) => e.scrollIntoView({ block: 'end' }));
    await frames(page, 3);
    const s0 = await plotState(page, name);
    const from = await top(page);
    const start = spot(s0, 0.5, 0.5);
    await page.mouse.move(start.x, start.y);
    await page.mouse.wheel(0, 40);
    await expect.poll(() => top(page)).toBeGreaterThan(from + 10);
    await expect(box(page).locator('.pl-hint')).toHaveClass(/\bon\b/);
    expect((await plotState(page, name)).goal).toEqual(s0.goal);
    await page.waitForTimeout(700); // the wheel comes to rest, and Chromium's own scroll ends
    const s1 = await plotState(page, name);
    const scrolled = await top(page);
    const at = spot(s1, 0.6, 0.4);
    await page.mouse.move(at.x, at.y);
    await page.keyboard.down(key);
    for (let i = 0; i < 4; i++) await page.mouse.wheel(0, -100);
    await page.keyboard.up(key);
    await rested(page, name);
    const s2 = await plotState(page, name);
    expect(s2.px[0]).toBeLessThan(0.7 * s1.px[0]);
    expect(s2.px[1]).toBeLessThan(0.7 * s1.px[1]);
    const [v1, v2] = [valueAt(s1, at), valueAt(s2, at)];
    expect(Math.abs(v2.x - v1.x) / s1.px[0]).toBeLessThan(1);
    expect(Math.abs(v2.y - v1.y) / s1.px[1]).toBeLessThan(1);
    expect(await top(page)).toBe(scrolled);
    await page.screenshot({ path: `${SHOTS}/${name}-zoomed.png` });
    // One step, however many notches.
    await box(page).getByRole('button', { name: 'Zoom out' }).click();
    await rested(page, name);
    expect((await plotState(page, name)).view).toEqual(s1.view);
    await expect(box(page).getByRole('button', { name: 'Zoom out' })).toBeHidden();
    await expect(box(page).getByRole('button', { name: 'Reset zoom' })).toBeHidden();
  });

  test(`${name}: a drag draws a box and zooms to it, the key moves the plot along; Escape gives either up`, async ({ page }) => {
    const pl = await open(page, name);
    const key = await plotKey(page);
    const was = await said(page);
    const s0 = await plotState(page, name);
    const zoomOut = box(page).getByRole('button', { name: 'Zoom out' });
    const drag = async (from: { x: number; y: number }, to: { x: number; y: number }) => {
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(to.x, to.y, { steps: 5 });
    };
    const [a, b] = [spot(s0, 0.15, 0.1), spot(s0, 0.6, 0.45)];
    await drag(a, b);
    await expect(tip(page)).toBeHidden();
    await page.screenshot({ path: `${SHOTS}/${name}-box.png` });
    await page.keyboard.press('Escape');
    await page.mouse.move(b.x + 10, b.y);
    await page.mouse.up();
    await expect(pl).toBeVisible();
    await expect(zoomOut).toBeHidden();
    expect((await plotState(page, name)).goal).toEqual(s0.goal);
    expect(await said(page)).toBe(was);

    await drag(a, b);
    await page.mouse.up();
    await rested(page, name);
    const s1 = await plotState(page, name);
    const [va, vb] = [valueAt(s0, a), valueAt(s0, b)];
    [va.x, vb.x, vb.y, va.y].forEach((v, i) => expect(Math.abs(s1.view[i] - v) / s0.px[i >> 1]).toBeLessThan(1));
    expect(await said(page)).toBe(was);

    const [c, d] = [spot(s1, 0.5, 0.5), spot(s1, 0.4, 0.6)];
    await page.keyboard.down(key);
    await drag(c, d);
    await page.keyboard.press('Escape');
    await page.mouse.up();
    expect((await plotState(page, name)).view).toEqual(s1.view);
    await drag(c, d);
    await page.mouse.up();
    await page.keyboard.up(key);
    await rested(page, name);
    const s2 = await plotState(page, name);
    const [vc, vd] = [valueAt(s1, c), valueAt(s2, d)];
    expect(Math.abs(vc.x - vd.x) / s1.px[0]).toBeLessThan(1);
    expect(Math.abs(vc.y - vd.y) / s1.px[1]).toBeLessThan(1);
    expect(await said(page)).toBe(was);

    // Back a step at a time.
    await zoomOut.click();
    await rested(page, name);
    expect((await plotState(page, name)).view).toEqual(s1.view);
    await zoomOut.click();
    await rested(page, name);
    expect((await plotState(page, name)).view).toEqual(s0.view);
    await expect(zoomOut).toBeHidden();
  });

  test(`${name}: the dot moves as it is dragged and with the arrow keys; Escape puts it back`, async ({ page }) => {
    const pl = await open(page, name);
    const was = await said(page);
    const s0 = await plotState(page, name);
    const from = s0.dot!;
    const to = { x: from.x - 40, y: from.y - 30 };
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 5 });
    await expect.poll(() => said(page)).not.toBe(was);
    const s1 = await plotState(page, name);
    expect(Math.hypot(s1.dot!.x - to.x, s1.dot!.y - to.y)).toBeLessThan(5);
    await expect(tip(page)).toBeHidden();
    await page.keyboard.press('Escape');
    await expect(pl).toBeVisible();
    await expect.poll(() => said(page)).toBe(was);
    await page.mouse.up();
    expect(await said(page)).toBe(was);

    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 5 });
    await page.mouse.up();
    const dragged = await said(page);
    expect(dragged).not.toBe(was);
    await expect(dot(page)).toBeFocused();
    for (const k of ['ArrowRight', 'ArrowUp', 'Shift+ArrowLeft']) {
      const before = await said(page);
      await page.keyboard.press(k);
      await expect.poll(() => said(page), k).not.toBe(before);
    }
    await expect(box(page).getByRole('button', { name: 'Zoom out' })).toBeHidden();
  });
}
