/**
 * The end of the flight on the timeline (flight-end.ts): dragged back or past the edge it sets the flight's length in
 * one step to undo, within its limits; clicked it is set exactly. Real pointer input throughout.
 */
import { expect, test, type Page } from './test';
import { flightEnd, flightLength, openFlightLength, openWindow, setFlightLength, windowOf } from './windows';

const BASE = 'http://localhost:4173';
const DAY = 86400;
const SHOTS = process.env.FLIGHT_END_SHOTS;

test.skip(({ browserName }) => browserName !== 'chromium', 'UI spec runs in Chromium');
test.use({ viewport: { width: 1500, height: 900 } });

async function settled(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const s = (window as any).sendit?.store.get();
    return s && s.replay && s.replay.plan === s.plan && s.replayStatus === 'idle' && s.replay.preview === null && s.loadingTarget === null;
  }, null, { timeout: 120_000 });
}

async function fresh(page: Page, mission = 'sandbox', days?: number): Promise<void> {
  await page.goto(`${BASE}/`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`${BASE}/`);
  await settled(page);
  await page.evaluate(([m, d]) => {
    const { editor } = (window as any).sendit;
    editor.selectMission(m);
    if (d) editor.setDuration((d as number) * 86400);
  }, [mission, days] as const);
  await settled(page);
}

const length = (page: Page): Promise<number> => page.evaluate(() => (window as any).sendit.store.get().plan.duration);
const undos = (page: Page): Promise<number> => page.evaluate(() => (window as any).sendit.editor.history.past.length);
const scale = (page: Page): Promise<[number, number]> => page.evaluate(() => { const { timeline, store } = (window as any).sendit, ep = store.get().plan.epoch; return timeline.window().map((t: number) => t - ep); });
const shot = async (page: Page, name: string) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` }); };
const said = (page: Page) => flightEnd(page).locator('.tl-end-said');

/** Press on the flag; the pointer then moves by `dx` from there. */
async function grab(page: Page): Promise<(dx: number) => Promise<void>> {
  const b = (await flightEnd(page).boundingBox())!;
  const x = b.x + 8, y = b.y + b.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  return (dx) => page.mouse.move(x + dx, y, { steps: 8 });
}
const trackWidth = async (page: Page) => (await page.locator('.scrub-track').boundingBox())!.width;

test('dragged back: the scale stands still, nothing is flown until it is let go, one step to undo', async ({ page }) => {
  await fresh(page, 'sandbox', 10);
  await expect(flightEnd(page)).toContainText('Ends');
  await expect(flightEnd(page)).toContainText('10d 00h 00m');
  await page.evaluate(() => { const { store } = (window as any).sendit; store.set({ t: store.get().plan.epoch + 9 * 86400, paused: true }); });
  const n = await undos(page), W = await trackWidth(page);
  const to = await grab(page);
  await to(-W * 0.4);
  await expect(flightEnd(page)).toContainText('6d 00h 00m');
  expect(await scale(page)).toEqual([0, 10 * DAY]);
  expect(await length(page), 'not flown yet').toBe(10 * DAY);
  const at = (await flightEnd(page).boundingBox())!, track = (await page.locator('.scrub-track').boundingBox())!;
  expect(Math.abs(at.x - (track.x + W * 0.6)), 'the flag goes along').toBeLessThan(25);
  await shot(page, 'drag-shorter');
  await page.mouse.up();
  expect(await length(page)).toBe(6 * DAY);
  expect(await scale(page)).toEqual([0, 6 * DAY]);
  expect(await undos(page)).toBe(n + 1);
  expect(await page.evaluate(() => { const s = (window as any).sendit.store.get(); return s.t - s.plan.epoch; }), 'the cursor stays on the flight').toBe(6 * DAY);
  await expect(flightLength(page), 'a drag is no click').toHaveCount(0);
  await settled(page);
  await page.evaluate(() => (window as any).sendit.editor.undo());
  expect(await length(page)).toBe(10 * DAY);
  await expect(flightEnd(page)).toContainText('10d 00h 00m');
});

test('held past the edge it goes on growing; back over the scale it stands still; Escape gives it up', async ({ page }) => {
  await fresh(page, 'sandbox', 10);
  const n = await undos(page);
  let to = await grab(page);
  await to(100);
  await expect.poll(async () => (await scale(page))[1]).toBeGreaterThan(30 * DAY);
  await shot(page, 'drag-longer');
  expect(await length(page)).toBe(10 * DAY);
  await to(0);
  const held = await scale(page);
  await page.waitForTimeout(300);
  expect(await scale(page), 'no longer growing').toEqual(held);
  await page.mouse.up();
  const t = await length(page);
  expect(t).toBeGreaterThan(29 * DAY);
  expect(Math.abs(t - held[1])).toBeLessThan(DAY);
  expect(await undos(page)).toBe(n + 1);
  await settled(page);
  to = await grab(page);
  await to(-300);
  await expect(flightEnd(page)).toHaveClass(/dragging/);
  await page.keyboard.press('Escape');
  await expect(flightEnd(page)).not.toHaveClass(/dragging/);
  await page.mouse.up();
  expect(await length(page)).toBe(t);
  expect(await undos(page)).toBe(n + 1);
  await expect(flightLength(page)).toHaveCount(0);
});

test('its limits: the mission’s maximum, one minute, and now', async ({ page }) => {
  await fresh(page, 'geo-from-leo'); // at most 6 days, which it begins with
  const n = await undos(page);
  let to = await grab(page);
  await to(100);
  await expect(said(page)).toHaveText('6 days is this mission’s maximum.');
  await shot(page, 'drag-maximum');
  await page.mouse.up();
  expect(await length(page)).toBe(6 * DAY);
  expect(await undos(page), 'nothing changed').toBe(n);
  to = await grab(page);
  await to(-(await trackWidth(page)) - 60);
  await expect(said(page)).toHaveText('1 min is the shortest it can be.');
  await expect(flightEnd(page)).toContainText('0d 00h 01m');
  await page.keyboard.press('Escape');
  await page.mouse.up();

  await fresh(page, 'sandbox', 4);
  await page.evaluate((now) => { const { store } = (window as any).sendit, { plan } = store.get(); store.set({ now, plan: { ...plan, now } }); }, 3 * DAY);
  await settled(page);
  to = await grab(page);
  await to(-(await trackWidth(page)) / 2);
  await expect(said(page)).toHaveText('The flight cannot end before now.');
  await page.mouse.up();
  expect(await length(page)).toBe(3 * DAY);
  expect(await page.evaluate(() => (window as any).sendit.store.get().notice)).toBeNull();
});

test('clicked: the exact length, by keyboard too; it is no longer in the Launch window', async ({ page }) => {
  await fresh(page, 'geo-from-leo');
  const i = page.locator('input[aria-label="Flight length"]');
  await flightEnd(page).click();
  await expect(i).toBeFocused();
  await expect(flightLength(page)).toContainText('At most 6 days in this mission.');
  await shot(page, 'popover');
  await page.getByRole('button', { name: 'Halve the flight length' }).click();
  await expect(flightEnd(page)).toContainText('3d 00h 00m');
  await flightEnd(page).click();
  await expect(flightLength(page)).toHaveCount(0);
  // Enter opens it, Escape closes it and gives the focus back; what is typed counts when it is left.
  await flightEnd(page).focus();
  await page.keyboard.press('Enter');
  await expect(i).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(flightLength(page)).toHaveCount(0);
  await expect(flightEnd(page)).toBeFocused();
  await page.keyboard.press('Enter');
  await i.fill('2d 12h');
  await page.locator('.clock-bar .cb-where').click();
  await expect(flightLength(page)).toHaveCount(0);
  expect(await length(page)).toBe(2.5 * DAY);
  // (Enter leaves the field: Escape still closes it, and does nothing else.)
  await setFlightLength(page, '4');
  expect(await length(page)).toBe(4 * DAY);
  await openWindow(page, 'launch');
  await expect(windowOf(page, 'launch').locator('.ui-duration')).toHaveCount(0);
});

test('a zoomed timeline without the end: the flag is still there, and a drag shows the whole flight', async ({ page }) => {
  await fresh(page, 'sandbox', 10);
  await page.evaluate(() => { const { store } = (window as any).sendit; store.set({ t: store.get().plan.epoch + 2 * 86400, paused: true }); });
  const zoomIn = page.getByRole('button', { name: 'Zoom the timeline in (about the cursor)' });
  await zoomIn.click();
  const zoomed = await scale(page);
  expect(zoomed[1]).toBeLessThan(9 * DAY);
  await expect(page.locator('.tl-endline')).toBeHidden();
  await expect(page.locator('.scrubber')).toHaveClass(/end-off/);
  await expect(flightEnd(page)).toContainText('10d 00h 00m');
  await shot(page, 'zoomed');
  let to = await grab(page);
  await to(-(await trackWidth(page)) / 2);
  expect(await scale(page)).toEqual([0, 10 * DAY]);
  await expect(flightEnd(page)).toContainText('5d 00h 00m');
  await page.mouse.up();
  expect(await length(page)).toBe(5 * DAY);
  const after = await scale(page);
  expect(after[0]).toBeCloseTo(zoomed[0], 3);
  expect(after[1]).toBeCloseTo(zoomed[1], 3);
  await settled(page);
  // Zoomed in on the end, it is dragged on that finer scale.
  await page.evaluate(() => { const { store } = (window as any).sendit; store.set({ t: store.get().plan.epoch + 5 * 86400, paused: true }); });
  const fine = await scale(page);
  expect(fine[1]).toBe(5 * DAY);
  await expect(page.locator('.tl-endline')).toBeVisible();
  to = await grab(page);
  await to(-100);
  expect(await scale(page)).toEqual(fine);
  await page.mouse.up();
  expect(await length(page)).toBeCloseTo(5 * DAY - (100 / (await trackWidth(page))) * (fine[1] - fine[0]), -3.5);
});

test('a flight that ends early: the scale ends there and says so; the flag is the planned end', async ({ page }) => {
  await fresh(page, 'sandbox', 10);
  // An orbit whose lowest point is under the ground.
  await page.evaluate(() => {
    const { editor, store } = (window as any).sendit;
    editor.setStateStart('earth', store.get().plan.epoch, [5e7, 0, 0, 0, 300, 0]);
  });
  await settled(page);
  const end = await page.evaluate(() => { const s = (window as any).sendit.store.get(); return s.replay.result.finalT - s.plan.epoch; });
  expect(end).toBeLessThan(DAY);
  expect((await scale(page))[1]).toBeCloseTo(end, 3);
  await expect(flightEnd(page)).toContainText('Planned end');
  await expect(flightEnd(page)).toContainText('10d 00h 00m');
  await expect(page.locator('.tl-early')).toHaveText(/^Ends early: (impact|atmospheric entry)$/);
  await shot(page, 'early');
  await openFlightLength(page);
  await expect(flightLength(page)).toContainText('A greater length does not change that.');
  await shot(page, 'early-popover');
  await page.keyboard.press('Escape');
  // Dragged, it is the plan's length that changes, on the plan's whole scale.
  const to = await grab(page);
  await to(-(await trackWidth(page)) / 2);
  expect(await scale(page)).toEqual([0, 10 * DAY]);
  const word = (await page.locator('.tl-early').boundingBox())!, now = (await page.locator('.tl-now > span').boundingBox())!;
  expect(word.x, 'clear of “Now”').toBeGreaterThanOrEqual(now.x + now.width - 2);
  await shot(page, 'early-drag');
  await page.mouse.up();
  expect(await length(page)).toBe(5 * DAY);
  await settled(page);
  expect((await scale(page))[1]).toBeCloseTo(end, 3);
  // Shorter than that, it flies its whole length.
  await setFlightLength(page, String(end / 2 / DAY));
  await settled(page);
  await expect(flightEnd(page)).toContainText('Ends');
  await expect(page.locator('.tl-early')).toBeHidden();
});

test('at the very end the time cursor can still be taken; a historical flight’s end cannot', async ({ page }) => {
  await fresh(page, 'sandbox', 10);
  await page.evaluate(() => { const { store } = (window as any).sendit, s = store.get(); store.set({ t: s.plan.epoch + s.plan.duration, paused: true }); });
  const r = (await page.locator('.scrub-track').boundingBox())!;
  const thumb = (await page.locator('input.scrub').boundingBox())!;
  await shot(page, 'whole');
  // Its whole handle, 8 px either way.
  for (const dx of [-7, 0, 7]) expect(await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.matches('input.scrub'), [r.x + r.width + dx, thumb.y + thumb.height / 2])).toBe(true);
  await page.mouse.move(r.x + r.width + 5, thumb.y + thumb.height / 2);
  await page.mouse.down();
  await page.mouse.move(r.x + r.width / 2, thumb.y + thumb.height / 2, { steps: 5 });
  await page.mouse.up();
  const t = await page.evaluate(() => { const s = (window as any).sendit.store.get(); return s.t - s.plan.epoch; });
  expect(Math.abs(t - 5 * DAY)).toBeLessThan(0.2 * DAY);
  expect(await length(page)).toBe(10 * DAY);

  await fresh(page, 'historical-messenger');
  expect(await page.evaluate(() => (window as any).sendit.store.get().missionId)).toBe('historical-messenger');
  const before = await length(page);
  const to = await grab(page);
  await to(-200);
  await page.mouse.up();
  expect(await length(page)).toBe(before);
  await flightEnd(page).click();
  await expect(flightLength(page)).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).sendit.store.get().notice)).toContain('view-only');
});
