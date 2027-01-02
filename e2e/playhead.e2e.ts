/**
 * The playhead of the timeline (timeline.ts): dragged on the ruler it scrubs and edits nothing, whatever mark is above
 * it; it stands at its time after every zoom; the window stays where a zoom puts it. A separation is dragged by its own
 * glyph. Real mouse input throughout.
 */
import { expect, test, type Page } from './test';
import { boxNow } from './view';

const BASE = 'http://localhost:4173';

test.skip(({ browserName }) => browserName !== 'chromium', 'UI spec runs in Chromium');
test.use({ viewport: { width: 1440, height: 900 } });

async function settled(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const s = (window as any).sendit?.store.get();
    return s && s.replay && s.replay.plan === s.plan && s.replayStatus === 'idle' && s.replay.preview === null && s.loadingTarget === null;
  }, null, { timeout: 120_000 });
}

const SEP = 20_000;
/** Two burns with a separation between them, nothing selected, the time cursor at mission time t. */
async function staged(page: Page, t = 0): Promise<void> {
  await page.goto(`${BASE}/`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`${BASE}/`);
  await settled(page);
  await page.evaluate(() => (window as any).sendit.editor.selectMission('geo-from-leo'));
  await settled(page);
  await page.evaluate((sep) => {
    const { editor } = (window as any).sendit;
    editor.addNode(6000, { kind: 'orbital', body: 'earth' }, [2400, 0, 0]);
    editor.addSeparation(sep);
    editor.addNode(60_000, { kind: 'orbital', body: 'earth' }, [500, 0, 0]);
  }, SEP);
  await settled(page);
  await page.evaluate(() => (window as any).sendit.store.set({ selectedNode: null, selectedSeparation: null }));
  expect((await state(page)).seps).toEqual([SEP]);
  await setT(page, t);
}

const state = (page: Page) => page.evaluate(() => {
  const { store, timeline, editor } = (window as any).sendit, s = store.get(), ep = s.plan.epoch;
  return {
    t: s.t - ep, now: s.now as number | null, win: timeline.window().map((x: number) => x - ep) as [number, number], span: timeline.flightSpan().map((x: number) => x - ep) as [number, number],
    plan: JSON.stringify(s.plan), seps: (s.plan.separations ?? []).map((x: any) => x.time) as number[], undos: editor.history.past.length as number,
    selected: s.selectedSeparation as number | null,
  };
});
const setT = async (page: Page, t: number) => {
  await page.evaluate((m) => { const { store } = (window as any).sendit, x = store.get().plan.epoch + m; store.set({ t: x, paused: true, loadingTarget: x }); }, t);
  await settled(page);
};
/** The track and the middle of the ruler, page px. */
const ruler = async (page: Page) => {
  const track = (await page.locator('.scrub-track').boundingBox())!, r = (await page.locator('.tl-ruler').boundingBox())!;
  return { x: track.x, w: track.width, y: r.y + r.height / 2, top: r.y, bottom: r.y + r.height };
};
/** Where mission time t is, page px. */
const xOf = async (page: Page, t: number) => {
  const { win } = await state(page), r = await ruler(page);
  return r.x + ((t - win[0]) / (win[1] - win[0])) * r.w;
};
/** The playhead as drawn, line and grip, is at its time. */
const atItsTime = async (page: Page, what: string) => {
  const want = await xOf(page, (await state(page)).t);
  for (const part of ['.tl-headline', '.tl-grip']) {
    const b = await page.locator(part).boundingBox();
    expect(b, `${what}: ${part} is shown`).not.toBeNull();
    expect(Math.abs(b!.x + b!.width / 2 - want), `${what}: ${part}`).toBeLessThan(1);
  }
};
const drag = async (page: Page, from: [number, number], dx: number) => {
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move(from[0] + dx, from[1], { steps: 8 });
};

test('a drag of the playhead from under a separation or a burn scrubs, and leaves the plan alone', async ({ page }) => {
  await staged(page, SEP);
  const was = await state(page), r = await ruler(page);
  // (The track is as wide at any time: the readout beside it keeps its place.)
  await setT(page, was.span[1]);
  expect((await ruler(page)).w).toBeCloseTo(r.w, 1);
  // From the top edge of the ruler to its bottom, right under each mark.
  for (const t of [SEP, 6000]) for (const y of [r.top + 1, r.y, r.bottom - 1]) {
    await setT(page, t);
    const x = await xOf(page, t);
    await drag(page, [x, y], 150);
    await page.mouse.up();
    await settled(page);
    const s = await state(page);
    expect([s.plan, s.undos, s.now], `from ${t} s at ${y - r.top} px`).toEqual([was.plan, was.undos, was.now]);
    expect(Math.abs((await xOf(page, s.t)) - (x + 150))).toBeLessThan(1.5);
    await atItsTime(page, 'dragged');
  }
});

test('taken off its middle it does not jump; a press elsewhere brings it there; past the edge it stops', async ({ page }) => {
  await staged(page, 100_000);
  const r = await ruler(page), x = await xOf(page, 100_000);
  await page.mouse.move(x + 6, r.y);
  await page.mouse.down();
  expect((await state(page)).t).toBeCloseTo(100_000, 3);
  await page.mouse.move(x + 46, r.y, { steps: 4 });
  expect(Math.abs((await xOf(page, (await state(page)).t)) - (x + 40))).toBeLessThan(1);
  await page.mouse.up();
  // (Well away from the grip, which would be taken where it stands.)
  await page.mouse.click(r.x + r.w * 0.5, r.y);
  expect(Math.abs((await xOf(page, (await state(page)).t)) - (r.x + r.w * 0.5))).toBeLessThan(1);
  await atItsTime(page, 'pressed');
  // Zoomed in, a drag past the edge leaves the window alone.
  await page.getByRole('button', { name: 'Zoom the timeline in (about the cursor)' }).click();
  const { win, t } = await state(page);
  await drag(page, [await xOf(page, t), r.y + 6], r.w);
  const s = await state(page);
  expect(s.win).toEqual(win);
  expect(s.t).toBeCloseTo(win[1], 2);
  await page.mouse.up();
});

test('the playhead stays at its time through every zoom and pan after a drag', async ({ page }) => {
  await staged(page, 10_000);
  const r = await ruler(page);
  await drag(page, [await xOf(page, 10_000), r.y], r.w * 0.45);
  await page.mouse.up();
  await expect(page.getByRole('slider', { name: 'Time cursor' })).toBeFocused();
  await atItsTime(page, 'dragged');
  const { t } = await state(page);
  await page.mouse.move(r.x + r.w * 0.4, r.y);
  await page.mouse.wheel(0, -300);
  await expect.poll(async () => { const { win } = await state(page); return win[1] - win[0]; }).toBeLessThan((await state(page)).span[1] * 0.9);
  await atItsTime(page, 'wheel');
  await page.getByRole('button', { name: 'Zoom the timeline in (about the cursor)' }).click();
  await atItsTime(page, '+');
  await page.getByRole('button', { name: 'Zoom the timeline out' }).click();
  await atItsTime(page, '−');
  await page.setViewportSize({ width: 1240, height: 900 });
  await atItsTime(page, 'narrower');
  await page.getByRole('button', { name: 'Fit the whole flight' }).click();
  await atItsTime(page, 'fit');
  expect((await state(page)).t).toBe(t);
});

test('a zoom away from the playhead stays put; the button at the edge brings the playhead back; a new time is followed', async ({ page }) => {
  await staged(page, 0);
  const { span } = await state(page);
  await setT(page, span[1] * 0.9);
  // (A whole pixel, as the wheel's event has it: the zoom makes a fraction of one large.)
  const r = await ruler(page), px = Math.round(r.x + r.w * 0.2), about = (span[1] * (px - r.x)) / r.w;
  await page.mouse.move(px, r.y);
  for (let i = 0; i < 6; i++) await page.mouse.wheel(0, -300);
  await expect.poll(async () => { const { win } = await state(page); return win[1] - win[0]; }).toBeLessThan(span[1] * 0.05);
  // What was under the pointer still is.
  expect(Math.abs((await xOf(page, about)) - px)).toBeLessThan(1.5);
  await expect(page.locator('.tl-grip')).toBeHidden();
  await expect(page.locator('.tl-headline')).toBeHidden();
  const { win, t } = await state(page);
  // Nor does drawing it anew move it.
  await page.evaluate(() => (window as any).sendit.store.set({ selectedNode: 0 }));
  expect((await state(page)).win).toEqual(win);
  const back = page.getByRole('button', { name: 'Bring the time cursor into view' });
  await expect(back).toHaveText('→');
  // No label of the axis is drawn through it.
  const b = (await back.boundingBox())!;
  // (All in one step: they are others once the timeline is drawn anew.)
  const ends = await page.evaluate(() => [...document.querySelectorAll('.scrub-axis .ax')].map((e) => e.getBoundingClientRect().right));
  for (const end of ends) expect(end).toBeLessThanOrEqual(b.x);
  await back.click();
  await expect(back).toBeHidden();
  await atItsTime(page, 'brought back');
  const s = await state(page);
  expect(s.t).toBe(t);
  expect(s.win[1] - s.win[0]).toBeCloseTo(win[1] - win[0], 1);
  await setT(page, about);
  await atItsTime(page, 'followed');
});

test('a separation is dragged by its glyph, Escape gives the drag up, a click selects it', async ({ page }) => {
  await staged(page, 100_000);
  const was = await state(page);
  const glyph = async (): Promise<[number, number]> => { const b = await boxNow(page, '.tick.sep .sep-glyph'); return [b.x + b.width / 2, b.y + b.height / 2]; };
  // It ends where the ruler begins.
  const box = await boxNow(page, '.tick.sep'), r = await ruler(page);
  expect(box.y + box.height).toBeLessThanOrEqual(r.top + 0.5);
  await drag(page, await glyph(), 60);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  let s = await state(page);
  expect([s.plan, s.undos]).toEqual([was.plan, was.undos]);
  expect(Math.abs((await glyph())[0] - (await xOf(page, SEP)))).toBeLessThan(1.5);
  await drag(page, await glyph(), 60);
  await page.mouse.up();
  await settled(page);
  s = await state(page);
  expect(s.undos).toBe(was.undos + 1);
  expect(s.seps[0]).toBeGreaterThan(SEP);
  expect(s.t).toBeCloseTo(100_000, 3);
  await page.mouse.click(...(await glyph()));
  s = await state(page);
  expect(s.selected).toBe(0);
  expect(s.t).toBeCloseTo(s.seps[0], 3);
  // The playhead's line is over it now, and takes nothing.
  await drag(page, await glyph(), 40);
  await page.mouse.up();
  await settled(page);
  expect((await state(page)).seps[0]).toBeGreaterThan(s.seps[0]);
});

test('by keyboard and for a screen reader: a slider over the flight', async ({ page }) => {
  await staged(page, 50_000);
  const slider = page.getByRole('slider', { name: 'Time cursor' });
  await slider.focus();
  const { win, span } = await state(page), px = (win[1] - win[0]) / (await ruler(page)).w;
  const T = async () => (await state(page)).t;
  await page.keyboard.press('ArrowRight');
  expect(await T()).toBeCloseTo(50_000 + px, 0);
  await page.keyboard.press('Shift+ArrowLeft');
  expect(await T()).toBeCloseTo(50_000 - 9 * px, 0);
  await page.keyboard.press('PageUp');
  expect(await T()).toBeCloseTo(50_000 - 9 * px + (win[1] - win[0]) / 10, 0);
  await page.keyboard.press('End');
  expect(await T()).toBeCloseTo(span[1], 0);
  await expect(slider).toHaveAttribute('aria-valuenow', String(Math.round(span[1])));
  await expect(slider).toHaveAttribute('aria-valuemax', String(Math.round(span[1])));
  await expect(slider).toHaveAttribute('aria-valuetext', /^T\+.*\. Looking .* ahead of now$/);
  await page.keyboard.press('Home');
  expect(await T()).toBe(0);
  await expect(slider).toHaveAttribute('aria-valuenow', '0');
  await page.keyboard.press('t'); // (Back to now: the app's key, here too)
  await expect(slider).toHaveAttribute('aria-valuetext', /Looking at now$/);
  // Now is another thing than the playhead, at the same time too.
  await expect(page.locator('.tl-now')).toBeVisible();
  await atItsTime(page, 'at now');
  // J and K are the app's here as well.
  const at = await T();
  await page.keyboard.press('k');
  expect(await T()).toBeGreaterThan(at);
});

test('the overview strip: its box is dragged by where it is taken, however small, and a press beside it brings it there', async ({ page }) => {
  await staged(page, 200_000);
  const was = await state(page), strip = (await page.locator('.scrub-track').boundingBox())!;
  const box = async () => (await page.locator('.ov-win').boundingBox())!;
  const show = (from: number, to: number) => page.evaluate(([f, t]) => { const { timeline, store } = (window as any).sendit, ep = store.get().plan.epoch; timeline.setWindow([ep + f, ep + t]); }, [from, to] as const);
  const y = async () => { const b = await page.locator('.scrub-overview').boundingBox(); return b!.y + b!.height / 2; };
  // A wide box, and one far narrower than it is drawn, each by its left part and its right.
  for (const [from, to] of [[200_000, 300_000], [200_000, 200_400]]) for (const part of [0.1, 0.9]) {
    await show(from, to);
    const b = await box(), x = b.x + b.width * part, start = (await state(page)).win, what = `${to - from} s at ${part}`;
    await page.mouse.move(x, await y());
    await page.mouse.down();
    expect((await state(page)).win, `${what}: pressed`).toEqual(start);
    await page.mouse.move(x + 60, await y(), { steps: 5 });
    expect(Math.abs((await box()).x - (b.x + 60)), `${what}: dragged`).toBeLessThan(1);
    // Past the flight's end it stops, inside the strip; back again it is under the pointer as before.
    await page.mouse.move(strip.x + strip.width + 200, await y(), { steps: 5 });
    const end = await box();
    expect(Math.abs(end.x + end.width - (strip.x + strip.width)), `${what}: at the end`).toBeLessThan(1);
    expect((await state(page)).win[1]).toBeCloseTo(was.span[1], 1);
    await page.mouse.move(strip.x - 200, await y(), { steps: 5 });
    expect((await state(page)).win[0], `${what}: at the start`).toBeCloseTo(0, 1);
    await page.mouse.move(x, await y(), { steps: 5 });
    expect(Math.abs((await box()).x - b.x), `${what}: back`).toBeLessThan(1);
    await page.mouse.up();
    await page.mouse.click(x, await y());
    expect(Math.abs((await box()).x - b.x), `${what}: clicked`).toBeLessThan(1);
  }
  // Beside it: its middle comes there, and stays under the pointer.
  await show(200_000, 300_000);
  const x = Math.round(strip.x + strip.width * 0.7), mid = async () => { const b = await box(); return b.x + b.width / 2; };
  await page.mouse.move(x, await y());
  await page.mouse.down();
  expect(Math.abs((await mid()) - x)).toBeLessThan(1);
  await page.mouse.move(x + 1, await y());
  expect(Math.abs((await mid()) - x - 1)).toBeLessThan(1);
  await page.mouse.move(x - 80, await y(), { steps: 5 });
  expect(Math.abs((await mid()) - x + 80)).toBeLessThan(1);
  await page.mouse.up();
  const s = await state(page);
  expect([s.t, s.plan, s.undos, s.now]).toEqual([was.t, was.plan, was.undos, was.now]);
});
