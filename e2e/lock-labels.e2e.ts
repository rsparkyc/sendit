/**
 * Locked marker labels (#224): right-click pins a label to the screen with an arrow to its point; the camera, a drag and a reload
 * leave it there; right-click again unlocks it.
 */
import { expect, test, type Page } from './test';
import { allWindows, openWindow } from './windows';

const BASE = 'http://localhost:4173';

test.skip(({ browserName }) => browserName !== 'chromium', 'UI checks run in Chromium');
test.use({ viewport: { width: 1440, height: 900 } });

async function settled(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const s = (window as any).sendit?.store.get();
    return s && s.replay && s.replay.plan === s.plan && s.replayStatus === 'idle' && s.replay.preview === null && s.loadingTarget === null;
  }, null, { timeout: 120_000 });
}
const frames = (page: Page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r)))));
const locks = (page: Page): Promise<any[]> => page.evaluate(() => (window as any).sendit.locks());
/** Tip of the k-th arrow. */
const tip = (page: Page, k = 0) => page.evaluate((i) => {
  const d = document.querySelectorAll('.lock-lines path:nth-child(even)')[i].getAttribute('d')!;
  const m = /^M([-\d.]+) ([-\d.]+)/.exec(d)!;
  return { x: Number(m[1]), y: Number(m[2]) };
}, k);
const box = async (page: Page, k = 0) => (await page.locator('.lock-label').nth(k).boundingBox())!;

/** The geostationary mission with a transfer burn and a burn at apogee, seen whole, burn 2 selected. */
async function open(page: Page, view: string): Promise<void> {
  await page.goto(`${BASE}/`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`${BASE}/`);
  await settled(page);
  await page.evaluate(() => (window as any).sendit.editor.selectMission('geo-from-leo'));
  await settled(page);
  await page.evaluate(() => {
    const e = (window as any).sendit.editor;
    e.addNode(1666.6, { kind: 'orbital', body: 'earth' }, [2491, 0, 0]);
    e.separateAfter(0);
  });
  await settled(page);
  await page.evaluate(() => {
    const w = (window as any).sendit, s = w.store.get();
    const ap = s.replay.result.events.find((x: any) => x.body === 'earth' && x.kind === 'apoapsis' && x.altitude > 3e7);
    w.editor.addNode(ap.t - s.plan.epoch, { kind: 'orbital', body: 'earth' }, [900, 0, 0]);
  });
  await settled(page);
  await allWindows(page, false); // the label is clicked: it must not lie under one
  await look(page, view);
}
async function look(page: Page, view: string): Promise<void> {
  await page.evaluate((kind) => {
    const w = (window as any).sendit, s = w.store.get(), t = s.plan.epoch + s.plan.burns[1].start;
    w.store.set({ frame: { kind, center: w.bodies.indexOf('earth') }, focus: -1, t, paused: true, loadingTarget: t, selectedNode: 1 });
    w.camera.setDistance(1.5e8, true);
  }, view);
  await settled(page);
  await frames(page);
}
/** Client position of the marker of the first `kind` of Earth after burn 2. */
const marker = (page: Page, kind: string) => page.evaluate((k) => {
  const w = (window as any).sendit, s = w.store.get(), b = s.plan.burns[1];
  const e = s.replay.result.events.find((x: any) => x.kind === k && x.body === 'earth' && x.t > s.plan.epoch + b.start + b.duration);
  return { ...w.screenAt(e.t - s.plan.epoch), t: e.t - s.plan.epoch, alt: e.altitude };
}, kind);

for (const view of ['surface', 'inertial']) test(`a locked label holds its place through the camera, a drag and a reload (${view} view)`, async ({ page }) => {
  test.setTimeout(300_000);
  await open(page, view);
  const pe = await marker(page, 'periapsis');
  // A right-drag is the camera's and locks nothing.
  const az = await page.evaluate(() => (window as any).sendit.camera.azimuth);
  await page.mouse.move(pe.x, pe.y);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(pe.x + 60, pe.y + 10, { steps: 4 });
  await page.mouse.up({ button: 'right' });
  await page.evaluate(() => (window as any).sendit.camera.stop());
  await frames(page);
  expect(await locks(page)).toHaveLength(0);
  expect(await page.evaluate(() => (window as any).sendit.camera.azimuth)).not.toBe(az);

  const p1 = await marker(page, 'periapsis');
  await page.mouse.click(p1.x, p1.y, { button: 'right' });
  await expect(page.locator('.lock-label')).toHaveCount(1);
  await frames(page);
  const [l] = await locks(page);
  expect(l).toMatchObject({ kind: 'periapsis', body: 'earth', leg: 2, order: 0, none: false });
  const b0 = await box(page);

  // The camera turns: the label is still, the arrow's tip on the marker's spot.
  await page.evaluate(() => { const c = (window as any).sendit.camera; c.rotate(0.6, 0.2); });
  await frames(page);
  expect(await box(page)).toEqual(b0);
  const p2 = await marker(page, 'periapsis');
  expect(Math.hypot(p2.x - p1.x, p2.y - p1.y)).toBeGreaterThan(20);
  const t2 = await tip(page);
  expect(Math.hypot(t2.x - p2.x, t2.y - p2.y)).toBeLessThan(2);

  // A node drag: same place, new number, same leg and order.
  await look(page, view);
  const mid = async (id: string) => { const b = (await page.getByTestId(id).boundingBox())!; return [b.x + b.width / 2, b.y + b.height / 2]; };
  let prev = '';
  await expect.poll(async () => { const k = String(await mid('gizmo-prograde-plus')); const same = k === prev; prev = k; return same; }, { timeout: 30_000 }).toBe(true);
  const text = page.locator('.lock-label .lk-text');
  const before = await text.textContent();
  const [hx, hy] = await mid('gizmo-prograde-plus'), [gx, gy] = await mid('gizmo-time'), len = Math.hypot(hx - gx, hy - gy);
  await page.mouse.move(hx, hy);
  await page.mouse.down();
  await page.mouse.move(hx + ((hx - gx) / len) * 60, hy + ((hy - gy) / len) * 60, { steps: 5 });
  await expect.poll(async () => (await page.evaluate(() => (window as any).sendit.store.get().replay.preview !== null)) && (await text.textContent()) !== before, { timeout: 60_000, intervals: [50] }).toBe(true);
  expect((await locks(page))[0]).toMatchObject({ leg: 2, order: 0 });
  expect(await box(page)).toMatchObject({ x: b0.x, y: b0.y });
  await page.mouse.up();
  await settled(page);
  await frames(page);
  const p3 = await marker(page, 'periapsis');
  const [l3] = await locks(page);
  expect(Math.abs(l3.t - p3.t)).toBeLessThan(1);
  const t3 = await tip(page);
  expect(Math.hypot(t3.x - p3.x, t3.y - p3.y)).toBeLessThan(2);

  // Its place and what it follows survive a reload.
  await page.waitForTimeout(1000); // the plan's own debounced save
  await page.reload();
  await settled(page);
  await look(page, view);
  await expect(page.locator('.lock-label')).toHaveCount(1);
  expect(await box(page)).toMatchObject({ x: b0.x, y: b0.y });
  expect((await locks(page))[0]).toMatchObject({ kind: 'periapsis', leg: 2, order: 0 });

  // Right click on the label unlocks it.
  await page.locator('.lock-label').click({ button: 'right' });
  await expect(page.locator('.lock-label')).toHaveCount(0);
});

test('lock and unlock without a right button; drag a label; no point, no arrow', async ({ page }) => {
  test.setTimeout(300_000);
  await open(page, 'inertial');
  // From the Events list, by keyboard.
  await openWindow(page, 'results');
  const ap = await marker(page, 'apoapsis');
  const key = await page.evaluate((t) => { const s = (window as any).sendit.store.get(); return `ev:${s.replay.result.events.findIndex((e: any) => e.kind === 'apoapsis' && e.body === 'earth' && Math.abs(e.t - s.plan.epoch - t) < 1)}`; }, ap.t);
  await page.evaluate((k) => { const w = (window as any).sendit; w.store.set({ selectedEvent: Number(k.slice(3)) }); }, key);
  await page.keyboard.press('l');
  await expect(page.locator('.lock-label')).toHaveCount(1);
  await frames(page);
  expect((await locks(page))[0]).toMatchObject({ kind: 'apoapsis', leg: 2 });

  // Dragged elsewhere, and kept inside the map.
  const b = await box(page);
  await page.mouse.move(b.x + 60, b.y + 12);
  await page.mouse.down();
  await page.mouse.move(300, 200, { steps: 4 });
  await page.mouse.up();
  await frames(page);
  const b2 = await box(page);
  expect(Math.hypot(b2.x - (300 - 60), b2.y - (200 - 12))).toBeLessThan(3);

  // An escape has no apoapsis: the label says so, without an arrow, and comes back with it.
  // (All the satellite's propellant, from a higher transfer than the mission's: from its default site the mission's own is just short of an escape.)
  await page.evaluate(() => { const e = (window as any).sendit.editor; e.setDv(0, [2650, 0, 0]); e.setDv(1, [4000, 0, 0]); });
  await settled(page);
  await frames(page);
  await expect(page.locator('.lock-label')).toContainText('none on this path');
  expect(await page.locator('.lock-lines path:visible').count()).toBe(0);
  await page.evaluate(() => { const e = (window as any).sendit.editor; e.undo(); e.undo(); });
  await settled(page);
  await frames(page);
  await expect(page.locator('.lock-label')).toContainText('km');

  // A click opens its popup: unlock all.
  await page.locator('.lock-label .lk-text').click();
  await page.getByRole('button', { name: 'Unlock all' }).click();
  await expect(page.locator('.lock-label')).toHaveCount(0);
});
