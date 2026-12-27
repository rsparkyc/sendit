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

/** Launch 2030-01-12, Venus, Mercury: close to Venus's free-flyby line. The dates are typed, so midnights of the clock shown. */
async function openVenus(page: Page, clock?: 'utc' | 'tdb'): Promise<Locator> {
  const pl = await open(page, 'leg-1');
  if (clock) await page.evaluate((m) => (window as any).sendit.setTimeMode(m), clock);
  await pl.getByTitle('Stop 3 body').selectOption('mercury');
  for (const [i, date] of [[1, '2030-01-12'], [2, '2030-06-21'], [3, '2030-11-04']] as const) await typeDate(pl, i, date);
  await rested(page, 'leg-1');
  return pl;
}
async function typeDate(pl: Locator, stop: number, date: string): Promise<void> {
  await pl.getByTitle(`Stop ${stop} date`).fill(date);
  await pl.getByTitle(`Stop ${stop} date`).blur();
}
/** The stops' times, days from a midnight of that clock (TDB - UTC is 69.184 s since 2017). */
const daysOf = (page: Page, clock: 'utc' | 'tdb') => page.evaluate((off) => (window as any).sendit.planner.chainUi.stops.map((s: any) => (s.t - off) / 86400 - 0.5) as number[], clock === 'utc' ? 69.184 : 0);
const part = (v: number) => Math.abs(v - Math.round(v));
/** (To 0.09 s: midnights of the two clocks are not the same.) */
const isWhole = (d: number[]) => Math.max(...d.map(part)) < 1e-6;
/** The places of leg k's (0-based) line that can be flown, on the page. */
const lineOf = (page: Page, k: number) => page.evaluate((k) => {
  const { view, grid, picture } = (window as any).sendit.planner.chainUi.panels[k].plot;
  const g = view.geom(), r = view.canvas.getBoundingClientRect();
  const { seg } = picture.is.lines.at(-1);
  const out: { x: number; y: number }[] = [];
  for (let q = 0; q < seg.length; q += 4) out.push({ x: r.left + g.px(grid.win.x0 + seg[q] * grid.win.sx), y: r.top + g.py(grid.win.y0 + seg[q + 1] * grid.win.sy) });
  return out;
}, k);

test('free flybys: the line is there in the default colors; the dot snaps to it, slides along it and goes back to whole days off it', async ({ page }) => {
  const pl = await openVenus(page);
  const venus = pl.locator('.pl-legplot-card[data-leg="2"] .pl-leg-at');
  await expect(venus).toContainText('Feasible with a periapsis burn of 1.1 m/s');
  await expect(pl.locator('.pl-plot-key')).toContainText('Free flyby (no burn); faint: too low');
  await pl.locator('.pl-plot-key').evaluate((e) => e.scrollIntoView({ block: 'start' }));
  await drawn(page);
  await page.screenshot({ path: `${SHOTS}/free-key.png` });
  await canvasOf(page, 'leg-1').evaluate((e) => e.scrollIntoView({ block: 'center' }));
  await drawn(page);
  await page.screenshot({ path: `${SHOTS}/free-line.png` });
  const days = () => daysOf(page, 'utc');
  const line = (k: number) => lineOf(page, k);
  expect(isWhole(await days())).toBe(true);

  // A small drag puts the dot on the line.
  const dotAt = async (k: number) => (await plotState(page, `leg-${k}`)).dot!;
  const from = await dotAt(1);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 3, from.y, { steps: 3 });
  await expect(venus).toContainText('a free (ballistic) flyby');
  // Along the line it stays on it, at other altitudes.
  // (So many days off, whatever the plot's size: farther along the line the flyby is too low.)
  const { area } = await plotState(page, 'leg-1');
  const near = (await line(0)).filter((p) => Math.hypot(p.x - from.x, p.y - from.y) < 0.16 * area.w).sort((a, b) => a.x - b.x);
  expect(near.length).toBeGreaterThan(5);
  const alts = new Set<string>();
  for (const p of near) {
    await page.mouse.move(p.x, p.y);
    await drawn(page);
    const text = await venus.innerText();
    expect(text).toContain('a free (ballistic) flyby');
    alts.add(/Passes at ([\d,]+ km)/.exec(text)![1]);
  }
  expect(alts.size).toBeGreaterThan(near.length / 2);
  await page.mouse.up();
  await rested(page, 'leg-1');
  const snapped = await days();
  expect(isWhole(snapped)).toBe(false);
  await page.mouse.move(near[0].x, near[0].y - 60);
  await page.screenshot({ path: `${SHOTS}/free-snapped.png` });

  // The worker's chain, which "Use this chain" flies, is at exactly these times; its burn is nil.
  await page.waitForFunction(() => {
    const ui = (window as any).sendit.planner.chainUi;
    return !ui.busy && ui.last?.times.every((t: number, i: number) => t === ui.stops[i].t);
  });
  for (const k of [1, 2]) await expect(pl.locator(`.pl-legplot-card[data-leg="${k}"] .pl-flyby-card[data-body="venus"]`)).toHaveAttribute('data-verdict', 'ok');
  expect(await page.evaluate(() => (window as any).sendit.planner.chainUi.last.result.flybys[0].periapsisDv)).toBeLessThan(0.01);

  // An arrow key takes a step to whole days, and Undo comes back to the part of a day.
  await dotOf(page, 'leg-1').focus();
  await page.keyboard.press('ArrowUp');
  await expect.poll(async () => isWhole(await days())).toBe(true);
  await pl.getByRole('button', { name: 'Undo the last change' }).click();
  await rested(page, 'leg-1');
  expect(await days()).toEqual(snapped);

  // Pointing at the line says what a click there does, and the click does it.
  await canvasOf(page, 'leg-2').evaluate((e) => e.scrollIntoView({ block: 'center' }));
  await drawn(page);
  const s2 = await plotState(page, 'leg-2');
  const there = (await line(1)).filter((p) => Math.hypot(p.x - s2.dot!.x, p.y - s2.dot!.y) > 30 && p.x > s2.area.x + 40 && p.x < s2.area.x + s2.area.w - 40 && p.y > s2.area.y + 40 && p.y < s2.area.y + s2.area.h - 40)
    .sort((a, b) => Math.hypot(a.x - s2.dot!.x, a.y - s2.dot!.y) - Math.hypot(b.x - s2.dot!.x, b.y - s2.dot!.y))[0];
  await page.mouse.move(there.x + 2, there.y + 2);
  await drawn(page);
  const tip = page.locator('.pl-plot[data-plot="leg-2"] .pl-tip');
  const alt = /Free flyby of Venus, passes at ([\d,]+ km)/.exec(await tip.innerText())![1];
  await page.screenshot({ path: `${SHOTS}/free-hover.png` });
  await page.mouse.down();
  await page.mouse.up();
  await expect(venus).toContainText('a free (ballistic) flyby');
  await expect(venus).toContainText(`Passes at ${alt}`);

  // Dragged off the line, every date is a whole day again.
  await rested(page, 'leg-2');
  const at = await dotAt(2);
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  const lines = await line(1);
  const off = [[60, 0], [-60, 0], [0, 60], [0, -60], [45, 45], [-45, -45], [45, -45], [-45, 45]].map(([x, y]) => ({ x: at.x + x, y: at.y + y }))
    .find((p) => p.x > s2.area.x && p.x < s2.area.x + s2.area.w && p.y > s2.area.y && p.y < s2.area.y + s2.area.h && lines.every((q) => Math.hypot(p.x - q.x, p.y - q.y) > 20))!;
  await page.mouse.move(off.x, off.y, { steps: 4 });
  await page.mouse.up();
  const end = await days();
  expect([end[1], end[2]].map(part).every((v) => v < 1e-6), String(end)).toBe(true);

  // With more flybys the key says which one each plot's line is about.
  await pl.getByRole('button', { name: 'Add Earth to the end of the chain' }).click();
  await expect(pl.locator('.pl-plot-key')).toContainText('Free flyby (no burn) of Venus in legs 1 and 2, Mercury in leg 3; faint: too low');
});

for (const clock of ['utc', 'tdb'] as const) {
  test(`free flybys: off the line, dates are midnights of the clock shown, as typed ones are (${clock})`, async ({ page }) => {
    const pl = await openVenus(page, clock);
    const venus = pl.locator('.pl-legplot-card[data-leg="2"] .pl-leg-at');
    const days = () => daysOf(page, clock);
    const free = 'a free (ballistic) flyby';
    /** (Typing a date scrolls to its field.) */
    const show = async () => {
      await canvasOf(page, 'leg-1').evaluate((e) => e.scrollIntoView({ block: 'center' }));
      await drawn(page);
    };
    await show();
    const typed = await days();
    expect(isWhole(typed), String(typed)).toBe(true);
    const dot = async () => (await plotState(page, 'leg-1')).dot!;
    /** A place this far from the dot and off the line. */
    const away = async () => {
      const at = await dot(), { area } = await plotState(page, 'leg-1'), lines = await lineOf(page, 0);
      return [[70, 0], [-70, 0], [0, 70], [0, -70], [50, 50], [-50, -50], [50, -50], [-50, 50]].map(([x, y]) => ({ x: at.x + x, y: at.y + y }))
        .find((p) => p.x > area.x + 5 && p.x < area.x + area.w - 5 && p.y > area.y + 5 && p.y < area.y + area.h - 5 && lines.every((q) => Math.hypot(p.x - q.x, p.y - q.y) > 20))!;
    };
    const drag = async (to: { x: number; y: number }) => {
      const at = await dot();
      await page.mouse.move(at.x, at.y);
      await page.mouse.down();
      await page.mouse.move(to.x, to.y, { steps: 4 });
      await page.mouse.up();
      await rested(page, 'leg-1');
    };
    /** Onto the line by a small drag or a click there. */
    const snap = async (how: 'drag' | 'click') => {
      const at = await dot();
      const near = (await lineOf(page, 0)).sort((a, b) => Math.hypot(a.x - at.x, a.y - at.y) - Math.hypot(b.x - at.x, b.y - at.y));
      if (how === 'drag') await drag(near.find((p) => Math.hypot(p.x - at.x, p.y - at.y) > 6)!);
      else {
        const to = near.find((p) => Math.hypot(p.x - at.x, p.y - at.y) > 25)!;
        await page.mouse.click(to.x, to.y);
        await rested(page, 'leg-1');
      }
      await expect(venus).toContainText(free);
      expect(isWhole(await days())).toBe(false);
    };
    const whole = async (what: string) => {
      await expect(venus).not.toContainText(free);
      const d = await days();
      expect(isWhole(d), `${what}: ${d}`).toBe(true);
    };

    await snap('drag');
    await drag(await away());
    await whole('dragged on and off');

    const to = await away();
    await page.mouse.click(to.x, to.y);
    await rested(page, 'leg-1');
    await whole('a click off the line');

    await snap('click');
    await drag(await away());
    await whole('clicked on, dragged off');

    // A date typed for a later stop while the dot has a part of a day from the line is that midnight, and stays one.
    await snap('drag');
    await typeDate(pl, 3, '2030-11-20');
    await rested(page, 'leg-1');
    expect(part((await days())[2])).toBeLessThan(1e-6);
    await show();
    await dotOf(page, 'leg-1').focus();
    await page.keyboard.press('ArrowUp');
    await rested(page, 'leg-1');
    await whole('typed on the line, then a key');

    // It does too when the launch or the flyby itself gets a new date after it.
    const undo = async () => {
      await pl.getByRole('button', { name: 'Undo the last change' }).click();
      await rested(page, 'leg-1');
    };
    for (const [stop, date] of [[1, '2030-01-11'], [2, '2030-06-23']] as const) {
      await undo(); // (The key; the second time, the date before.)
      expect(isWhole(await days())).toBe(false);
      await typeDate(pl, stop, date);
      await rested(page, 'leg-1');
      const d = await days();
      expect(Math.max(part(d[stop - 1]), part(d[2])), `stop ${stop}: ${d}`).toBeLessThan(1e-6);
      await dotOf(page, 'leg-1').focus();
      await page.keyboard.press('ArrowUp');
      await rested(page, 'leg-1');
      await whole(`stop ${stop} typed, then a key`);
      await undo();
    }
  });
}

const dotOf = (page: Page, name: string) => page.locator(`.pl-plot[data-plot="${name}"]`).getByRole('slider');
/** The plots have drawn what just changed. (`frames` waits for the map, which draws seldom while nothing on it moves.) */
const drawn = (page: Page) => page.evaluate(() => new Promise<void>((done) => {
  let n = 4;
  const next = () => (n-- > 0 ? requestAnimationFrame(next) : done());
  next();
}));
