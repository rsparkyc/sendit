/**
 * The timeline's height (timeline-height.ts): its top edge is dragged, or moved by the keys; it is kept over a reload, and a double
 * click brings the usual one back. Taller, its marks stand in more rows and are still clicked, the ruler still scrubs, and neither
 * the plan nor its flight is touched. Real mouse input throughout.
 */
import { expect, test, type Page } from './test';
import { settled } from './flight';

const BASE = 'http://localhost:4173';
const USUAL = 42, HEIGHT = 900, MOST = HEIGHT / 4;

test.skip(({ browserName }) => browserName !== 'chromium', 'UI spec runs in Chromium');
test.use({ viewport: { width: 1440, height: HEIGHT } });

const edge = (page: Page) => page.getByRole('separator', { name: 'Height of the timeline' });
const lanes = async (page: Page) => (await page.locator('.tl-lanes').boundingBox())!;
const height = async (page: Page) => (await lanes(page)).height;
const time = (page: Page) => page.evaluate(() => { const s = (window as any).sendit.store.get(); return s.t - s.plan.epoch; });
const kept = (page: Page) => page.evaluate(() => localStorage.getItem('sendit.timeline.height.v1'));

/** A parking orbit raised by two burns with a separation between them: many passes, close together. */
async function open(page: Page): Promise<void> {
  await page.goto(`${BASE}/`);
  await settled(page);
  await page.evaluate(() => (window as any).sendit.editor.selectMission('geo-from-leo'));
  await settled(page);
  await page.evaluate(() => {
    const { editor, store } = (window as any).sendit, frame = { kind: 'orbital', body: 'earth' };
    editor.addNode(6000, frame, [2400, 0, 0]);
    editor.addSeparation(20_000);
    editor.addNode(60_000, frame, [500, 0, 0]);
    store.set({ selectedNode: null, selectedSeparation: null, paused: true });
  });
  await settled(page);
  await expect.poll(() => page.locator('.scrub-ticks .tick.event').count()).toBeGreaterThan(5);
}

/** Take the edge, and move it up by `dy` px. */
async function pull(page: Page, dy: number): Promise<void> {
  const b = (await edge(page).boundingBox())!, y = Math.round(b.y + b.height / 2);
  await page.mouse.move(700, y);
  await page.mouse.down();
  await page.mouse.move(700, y - dy, { steps: 10 });
}

test('dragged, it is taller for as long as it is wanted: over a reload, and until a double click', async ({ page }) => {
  await open(page);
  expect(await height(page)).toBe(USUAL);
  const before = await page.evaluate(() => {
    const w = (window as any).sendit, s = w.store.get();
    w.flightBefore = s.replay;
    return { plan: JSON.stringify(s.plan), t: s.t, undos: w.editor.history.past.length, center: w.scene.camera.view.offsetY as number, drawn: w.renders() as number };
  });
  const foot = (await lanes(page)).y + USUAL;
  await pull(page, 80);
  await expect.poll(() => height(page)).toBe(USUAL + 80);
  // The map is drawn about its new middle, while the edge is still held.
  await page.waitForFunction((b) => { const w = (window as any).sendit; return w.scene.camera.view.offsetY === b.center + 40 && w.renders() > b.drawn; }, before);
  await page.mouse.up();
  // It grows up: its foot stays, and all that is above it goes along.
  const l = await lanes(page), strip = (await page.locator('.map-strip').boundingBox())!;
  expect(l.y + l.height).toBeCloseTo(foot, 0);
  expect(strip.y + strip.height).toBeLessThan(l.y);
  for (const w of await page.locator('.float-win').all()) { const b = (await w.boundingBox())!; expect(b.y + b.height).toBeLessThanOrEqual(strip.y + 1); }
  // Nothing was flown, edited or looked at.
  expect(await page.evaluate(() => { const w = (window as any).sendit, s = w.store.get(); return [s.replay === w.flightBefore, JSON.stringify(s.plan), s.t, w.editor.history.past.length]; })).toEqual([true, before.plan, before.t, before.undos]);

  await page.reload();
  await settled(page);
  expect(await height(page)).toBe(USUAL + 80);
  // Past the limits it stops; Escape gives the drag up.
  await pull(page, 600);
  await expect.poll(() => height(page)).toBe(MOST);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  expect(await height(page)).toBe(USUAL + 80);
  expect(await kept(page)).toBe(String(USUAL + 80));
  // A small browser window shows less, and a large one again all of it.
  await page.setViewportSize({ width: 1440, height: 400 });
  await expect.poll(() => height(page)).toBe(100);
  await expect(edge(page)).toHaveAttribute('aria-valuenow', '100');
  await page.setViewportSize({ width: 1440, height: HEIGHT });
  await expect.poll(() => height(page)).toBe(USUAL + 80);

  const b = (await edge(page).boundingBox())!;
  await page.mouse.dblclick(700, b.y + b.height / 2);
  await expect.poll(() => height(page)).toBe(USUAL);
  expect(await kept(page)).toBeNull();
});

test('by the keys: they move the edge, and nothing else', async ({ page }) => {
  await open(page);
  const t = await time(page), e = edge(page);
  await e.focus();
  await expect(e).toHaveAttribute('aria-orientation', 'horizontal');
  for (const [key, to] of [['ArrowUp', USUAL + 10], ['Shift+ArrowUp', USUAL + 50], ['ArrowDown', USUAL + 40], ['End', MOST], ['ArrowUp', MOST], ['Home', USUAL], ['ArrowDown', USUAL]] as const) {
    await page.keyboard.press(key);
    await expect(e, key).toHaveAttribute('aria-valuenow', String(to));
    expect(await height(page), key).toBe(to);
  }
  await expect(e).toHaveAttribute('aria-valuemin', String(USUAL));
  await expect(e).toHaveAttribute('aria-valuemax', String(MOST));
  expect(await time(page)).toBe(t);
});

test('tall, marks stand in rows over the ruler: each is taken where it is drawn, and the ruler scrubs', async ({ page }) => {
  await open(page);
  const marks = () => page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.scrub-ticks .tick[data-tip]')].map((e) => {
    const r = e.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2;
    return { x, y, bottom: r.bottom, times: e.dataset.times!.split(',').map(Number), event: !e.matches('.node, .end'), own: document.elementFromPoint(x, y) === e };
  }));
  const merged = (all: Awaited<ReturnType<typeof marks>>) => all.reduce((n, m) => n + m.times.length - 1, 0);
  const was = await marks();
  await pull(page, 600);
  await page.mouse.up();
  await expect.poll(() => height(page)).toBe(MOST);
  const now = await marks(), ruler = (await page.locator('.tl-ruler').boundingBox())!;
  expect(merged(now)).toBeLessThan(merged(was));
  expect(ruler.height).toBe(22);
  for (const m of now) expect(m.bottom).toBeLessThanOrEqual(ruler.y + 0.5);
  // The lines go through all of it.
  const l = await lanes(page);
  for (const line of ['.tl-headline', '.tl-now', '.tl-endline']) {
    const b = (await page.locator(line).boundingBox())!;
    expect(b.y, line).toBeCloseTo(l.y, 0);
    expect(b.y + b.height, line).toBeGreaterThanOrEqual(ruler.y);
  }
  const sep = (await page.locator('.tick.sep').boundingBox())!;
  expect(sep.y + sep.height).toBeCloseTo(ruler.y, 0);

  // One of the upper rows, clear of the lines.
  const high = now.filter((m) => m.event && m.own && m.y < ruler.y - 40).at(-1)!;
  expect(high, 'a mark in an upper row').toBeTruthy();
  await page.mouse.move(high.x, high.y);
  await expect(page.locator('.tl-tip')).toBeVisible();
  await page.mouse.click(high.x, high.y);
  const epoch = await page.evaluate(() => (window as any).sendit.store.get().plan.epoch as number);
  await expect.poll(() => time(page)).toBeCloseTo(high.times[0] - epoch, 3);

  const y = ruler.y + ruler.height / 2;
  await page.mouse.move(ruler.x + ruler.width * 0.3, y);
  await page.mouse.down();
  await page.mouse.move(ruler.x + ruler.width * 0.6, y, { steps: 8 });
  await page.mouse.up();
  const [a, b] = await page.evaluate(() => { const { timeline, store } = (window as any).sendit, ep = store.get().plan.epoch; return timeline.window().map((x: number) => x - ep); });
  expect((await time(page) - a) / (b - a)).toBeCloseTo(0.6, 2);
  expect(await height(page)).toBe(MOST);
});
