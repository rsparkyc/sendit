/**
 * Apoapsis and periapsis follow a node while it is dragged (#223): the marker's altitude changes with the line, and letting go changes nothing
 * that was already shown.
 */
import { expect, test, type Page } from './test';

const BASE = 'http://localhost:4173';

test.skip(({ browserName }) => browserName !== 'chromium', 'UI checks run in Chromium');
test.use({ viewport: { width: 1440, height: 900 } });

async function settled(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const s = (window as any).sendit?.store.get();
    return s && s.replay && s.replay.plan === s.plan && s.replayStatus === 'idle' && s.replay.preview === null && s.loadingTarget === null;
  }, null, { timeout: 120_000 });
}

/** The first periapsis after burn 2: its altitude (m), its label's text, and whether a preview is on screen. */
const peri = (page: Page) => page.evaluate(() => {
  const s = (window as any).sendit.store.get(), b = s.plan.burns[1], evs = s.replay.result.events;
  const i = evs.findIndex((e: any) => e.kind === 'periapsis' && e.body === 'earth' && e.t > s.plan.epoch + b.start + b.duration);
  return { alt: evs[i]?.altitude as number, text: document.querySelector(`.label[data-key="ev:${i}"] .text`)?.textContent ?? '', live: s.replay.preview !== null };
});

for (const view of ['surface', 'inertial']) test(`periapsis follows the drag, and stays put on release (${view} view)`, async ({ page }) => {
  test.setTimeout(300_000);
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
  await page.evaluate((kind) => {
    const w = (window as any).sendit, s = w.store.get(), t = s.plan.epoch + s.plan.burns[1].start;
    w.store.set({ frame: { kind, center: w.bodies.indexOf('earth') }, focus: -1, t, paused: true, loadingTarget: t, selectedNode: 1 });
    w.camera.setDistance(1.5e8, true);
  }, view);
  await settled(page);
  const mid = async (id: string) => { const b = (await page.getByTestId(id).boundingBox())!; return [b.x + b.width / 2, b.y + b.height / 2]; };
  let prev = '';
  await expect.poll(async () => { const k = String(await mid('gizmo-prograde-plus')); const same = k === prev; prev = k; return same; }, { timeout: 30_000 }).toBe(true);

  const before = await peri(page);
  const [hx, hy] = await mid('gizmo-prograde-plus'), [gx, gy] = await mid('gizmo-time');
  const l = Math.hypot(hx - gx, hy - gy);
  await page.mouse.move(hx, hy);
  await page.mouse.down();
  await page.mouse.move(hx + ((hx - gx) / l) * 60, hy + ((hy - gy) / l) * 60, { steps: 5 });
  // Held: still a preview, and the marker has moved with it, text and all.
  await expect.poll(async () => { const p = await peri(page); return p.live && p.alt > before.alt + 3e5 && p.text !== before.text; }, { timeout: 60_000, intervals: [50] }).toBe(true);
  // Back on the handle the rate is zero: the preview catches up with the plan and holds.
  await page.mouse.move(hx, hy, { steps: 3 });
  let last = NaN;
  await expect.poll(async () => { const p = await peri(page); const same = p.live && p.alt === last; last = p.alt; return same; }, { timeout: 60_000, intervals: [700] }).toBe(true);
  const held = await peri(page);
  await page.mouse.up();
  await settled(page);
  const after = await peri(page);
  expect(Math.abs(after.alt - held.alt)).toBeLessThan(1000);
  expect(after.alt).toBeGreaterThan(before.alt + 3e5);
});
