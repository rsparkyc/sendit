/**
 * Playing the mission with the time cursor, from the timeline (look-through.ts): past now and across burns to come, to the flight's
 * end and round again, with nothing flown or changed; and how it shares the keys and the warp rate with the flight's own clock.
 * The rate is high enough that no wait is long, and what is checked never depends on how fast the frames come.
 */
import { expect, test, type Page } from './test';
import { flight, settled } from './flight';

const BASE = 'http://localhost:4173';
const SHOTS = 'test-results/timeline-play';
test.skip(({ browserName }) => browserName !== 'chromium', 'runs in Chromium');
test.use({ viewport: { width: 1440, height: 900 } });

const state = (page: Page) => page.evaluate(() => { const s = (window as any).sendit.store.get(); return { paused: s.paused as boolean, clock: s.clock as string, cursor: (s.loadingTarget ?? s.t) - s.plan.epoch as number, warp: s.warpIndex as number }; });
const warp = (page: Page, i: number) => page.evaluate((k) => (window as any).sendit.store.set({ warpIndex: k }), i);
const look = (page: Page, met: number) => page.evaluate((x) => { const { store } = (window as any).sendit, t = store.get().plan.epoch + x; store.set({ t, paused: true, loadingTarget: t }); }, met);
const past = (page: Page, met: number) => page.waitForFunction((x) => { const s = (window as any).sendit.store.get(); return s.t - s.plan.epoch > x; }, met, { timeout: 60_000 });
const stopped = (page: Page) => page.waitForFunction(() => { const s = (window as any).sendit.store.get(); return s.paused && s.loadingTarget === null; }, null, { timeout: 60_000 });
/** All of the flight that a look-through must leave alone. */
const kept = (page: Page) => page.evaluate(() => { const w = (window as any).sendit, s = w.store.get(); return { now: s.now, plan: JSON.stringify(s.plan), undo: w.editor.history.canUndo, redo: w.editor.history.canRedo, save: localStorage.getItem('sendit.editor.v1') }; });
const timelinePlay = (page: Page) => page.locator('.tl-play');
const barPlay = (page: Page) => page.locator('.tb-clock > button').first();

/** A Sandbox flight of 30,000 s with burns at 6,000 and 16,000 s, flown to `now` between them. */
async function open(page: Page, now = 9000): Promise<void> {
  await page.goto(`${BASE}/`);
  await settled(page);
  await page.evaluate(() => { const w = (window as any).sendit; w.editor.selectMission('sandbox'); w.editor.setDuration(30000); });
  await settled(page);
  await page.evaluate(() => {
    const w = (window as any).sendit;
    w.editor.addNode(6000, { kind: 'orbital', body: 'earth' }, [800, 0, 0]);
    w.editor.addNode(16000, { kind: 'orbital', body: 'earth' }, [300, 0, 0]);
    w.store.set({ selectedNode: null });
    w.setSeeds(['1111111111111111', '2222222222222222']);
  });
  await settled(page);
  if (now) await page.evaluate((t) => (window as any).sendit.flyTo(t), now);
  await settled(page);
  await page.waitForTimeout(1200); // (the save and the address are written)
}

test('plays from before now across it and a burn to come, to the end, and then from the start: nothing is flown or changed', async ({ page }) => {
  test.setTimeout(180_000);
  await open(page);
  const before = await kept(page);
  await look(page, 5000);
  await warp(page, 3);
  // (Zoomed in: the window goes along with the cursor.)
  await page.evaluate(() => { const w = (window as any).sendit, e = w.store.get().plan.epoch; w.timeline.setWindow([e + 4000, e + 9000]); });
  const rate = await page.evaluate(() => (window as any).sendit.warpRate() as number);
  expect(rate).toBeLessThan(10_000);
  await timelinePlay(page).click();
  await expect(timelinePlay(page)).toHaveText('❚❚');
  await expect(barPlay(page)).toHaveText('▶');
  await expect(page.locator('.cb-where')).toHaveText(/^Looking through: .* (before|ahead of) now$/);
  await page.screenshot({ path: `${SHOTS}/playing.png` });
  await past(page, 9000);
  expect((await kept(page)).now).toBe(before.now);
  await past(page, 16500);
  expect((await flight(page)).seeds).toEqual(['1111111111111111', null]);
  expect(await page.evaluate(() => { const w = (window as any).sendit, [a, b] = w.timeline.window(), { t } = w.store.get(); return { on: t >= a && t <= b, zoomed: b - a < 6000 }; })).toEqual({ on: true, zoomed: true });
  await expect(page.locator('.cb-where')).toHaveText(/ahead of now$/);
  await stopped(page);
  await page.evaluate(() => (window as any).sendit.timeline.setWindow(null));
  expect(await state(page)).toMatchObject({ paused: true, cursor: 30000 });
  await expect(timelinePlay(page)).toHaveText('▶');
  await page.waitForTimeout(1200);
  expect(await kept(page)).toEqual(before);
  // Again: from the flight's start.
  await warp(page, 0);
  await timelinePlay(page).click();
  await expect.poll(async () => (await state(page)).cursor).toBeLessThan(5000);
  expect((await state(page)).paused).toBe(false);
});

test('one clock at a time; whatever else moves the cursor stops the look-through', async ({ page }) => {
  test.setTimeout(180_000);
  await open(page);
  await look(page, 1000);
  await warp(page, 0);
  await timelinePlay(page).click();
  expect(await state(page)).toMatchObject({ paused: false, clock: 'cursor' });
  // The top button flies on from now.
  await barPlay(page).click();
  expect(await state(page)).toMatchObject({ paused: false, clock: 'flight' });
  expect((await state(page)).cursor).toBeGreaterThanOrEqual(9000);
  await expect(barPlay(page)).toHaveText('❚❚');
  await expect(timelinePlay(page)).toHaveText('▶');
  await page.waitForFunction(() => (window as any).sendit.now() > 9000);
  // And the timeline's stops that: now stands still.
  await timelinePlay(page).click();
  const now = (await flight(page)).now!;
  const from = (await state(page)).cursor;
  await past(page, from + 1);
  expect((await flight(page)).now).toBe(now);

  const plays = async () => { await page.evaluate(() => { const w = (window as any).sendit; if (w.store.get().paused) w.toggleLook(); }); expect((await state(page)).paused).toBe(false); };
  const ruler = (await page.locator('.tl-ruler').boundingBox())!;
  for (const [what, act] of [
    ['a press on the ruler', () => page.mouse.click(ruler.x + ruler.width / 2, ruler.y + ruler.height / 2)],
    ['K', () => page.keyboard.press('k')],
    ['the flight’s start', () => page.getByRole('button', { name: /^Look at the flight’s start/ }).click()],
    ['Back to now', () => page.getByRole('button', { name: 'Back to now' }).click()],
  ] as const) {
    await plays();
    await act();
    expect((await state(page)).paused, what).toBe(true);
  }
  // An edit does not: and the cursor stays on a flight made shorter.
  await look(page, 20000);
  await plays();
  await page.evaluate(() => (window as any).sendit.editor.setDuration(25000));
  expect((await state(page)).paused).toBe(false);
  await settled(page);
  await warp(page, 3);
  await stopped(page);
  expect((await state(page)).cursor).toBe(25000);
});

test('Space pauses and goes on with a look-through, and flies only once the cursor was moved; the speed is shared', async ({ page }) => {
  test.setTimeout(180_000);
  await open(page);
  await look(page, 1000);
  await warp(page, 0);
  const { now } = await flight(page);
  await page.keyboard.press('Shift+Space');
  expect(await state(page)).toMatchObject({ paused: false, clock: 'cursor' });
  await page.keyboard.press('Space');
  expect((await state(page)).paused).toBe(true);
  await expect(barPlay(page)).toHaveAttribute('title', 'Play: fly on from now');
  await page.keyboard.press('Space');
  expect(await state(page)).toMatchObject({ paused: false, clock: 'cursor' });
  await page.keyboard.press('Shift+Space');
  expect((await state(page)).paused).toBe(true);
  expect((await flight(page)).now).toBe(now);
  // Its button, reached with the keyboard, keeps its own Space.
  await look(page, 1000);
  await timelinePlay(page).focus();
  await page.keyboard.press('Space');
  await expect.poll(() => state(page)).toMatchObject({ paused: false, clock: 'cursor' });

  const rates = async () => [await page.locator('.tb-clock .warp').textContent(), await page.locator('.scrubber .warp').textContent()];
  await page.getByRole('button', { name: 'Play faster' }).click();
  expect((await state(page)).warp).toBe(1);
  await page.keyboard.press('Shift+K');
  expect((await state(page)).warp).toBe(2);
  await page.getByRole('button', { name: 'Slower time warp' }).click();
  expect((await state(page)).warp).toBe(1);
  const [top, below] = await rates();
  expect(below).toBe(top);
  await page.getByRole('button', { name: 'Play slower' }).click();

  // The cursor moved by hand: Space is the flight's again.
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await look(page, 2000);
  await expect(barPlay(page)).toHaveAttribute('title', 'Play: fly on from now (Space)');
  await page.keyboard.press('Space');
  expect(await state(page)).toMatchObject({ paused: false, clock: 'flight' });
});

test('once the flight is over both buttons play the cursor; a link made while looking through opens paused', async ({ page }) => {
  test.setTimeout(180_000);
  await open(page);
  await look(page, 1000);
  await warp(page, 0);
  await timelinePlay(page).click();
  await expect.poll(() => page.evaluate(() => location.hash), { timeout: 15_000 }).toMatch(/&v=1~/);
  await page.waitForTimeout(1500);
  await page.reload();
  await settled(page);
  expect((await state(page)).paused).toBe(true);

  await page.evaluate(() => (window as any).sendit.flyTo(Infinity));
  await settled(page);
  await barPlay(page).click();
  expect(await state(page)).toMatchObject({ paused: false, clock: 'cursor' });
  expect((await state(page)).cursor).toBeLessThan(5000);
  await expect(timelinePlay(page)).toHaveText('❚❚');
  await expect(barPlay(page)).toHaveText('❚❚');
  await timelinePlay(page).click();
  expect((await state(page)).paused).toBe(true);
  await expect(barPlay(page)).toHaveText('▶');
});

test.describe('drawn', () => {
  test.use({ drawing: 'full' }); // (when the map draws is the subject)
  test('the map rests after a look-through, and the row fits a narrow window, short and tall', async ({ page }) => {
    test.setTimeout(180_000);
    await open(page);
    await look(page, 1000);
    await warp(page, 0);
    await timelinePlay(page).click();
    await page.waitForTimeout(11_000); // longer than it takes to come to rest
    expect(await page.evaluate(() => (window as any).sendit.atRest())).toBe(false);
    await page.keyboard.press('Space');
    await page.waitForFunction(() => (window as any).sendit.atRest(), null, { timeout: 60_000 });
    for (const width of [1440, 1280, 1000, 800]) {
      await page.setViewportSize({ width, height: 700 });
      for (const tall of [false, true]) {
        await page.evaluate((h) => (window as any).sendit.timeline.setHeight(h, true), tall ? 160 : 42);
        await page.waitForTimeout(200);
        const r = await page.evaluate(() => {
          const row = document.querySelector('.scrubber')!.getBoundingClientRect();
          const parts = [...document.querySelectorAll('.scrubber > :not(.ui-edge), .tl-play-row > *, .tl-rate > *')].filter((e) => e.checkVisibility()).map((e) => e.getBoundingClientRect());
          return { out: parts.filter((b) => b.left < row.left || b.right > row.right + 0.5 || b.top < row.top || b.bottom > row.bottom + 0.5).length, track: document.querySelector('.tl-lanes')!.getBoundingClientRect().width, rate: (() => { const w = document.querySelector('.scrubber .warp')!; return w.scrollWidth - w.clientWidth; })() };
        });
        expect(r.out, `${width} px`).toBe(0);
        expect(r.rate).toBeLessThanOrEqual(0);
        expect(r.track, `${width} px`).toBeGreaterThan(200);
        await page.locator('.scrubber').screenshot({ path: `${SHOTS}/${width}-${tall ? 'tall' : 'usual'}.png` });
      }
    }
  });
});
