/**
 * A node relative to the turning ground (#214), as the owner flies it: the geostationary mission in the view that turns
 * with Earth's surface, a node at apogee. Its prograde handle lies along the path as drawn (the orbital frame's does
 * not), pulling retrograde lowers the ground speed, and "Stop relative to ground" ends in geostationary orbit.
 */
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from './test';
import { openWindow } from './windows';

const BASE = 'http://localhost:4173';

test.skip(({ browserName }) => browserName !== 'chromium', 'UI checks run in Chromium');
test.use({ windows: ['results', 'mission', 'burn'] });

const REF = JSON.parse(readFileSync(new URL('../test/fixtures/campaign-solutions.json', import.meta.url), 'utf8'))['geo-from-leo'];

async function settled(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const s = (window as any).sendit?.store.get();
    return s && s.replay && s.replay.plan === s.plan && s.replayStatus === 'idle' && s.replay.preview === null && s.loadingTarget === null;
  }, null, { timeout: 120_000 });
}

/** Angle on screen between the prograde handle and the drawn path at the node, degrees, once the handles hold still. */
async function offPath(page: Page): Promise<number> {
  const read = () => page.evaluate(() => {
    const w = (window as any).sendit;
    const t = w.nodesOf()[1].node.t, a = w.screenAt(t - 400), b = w.screenAt(t + 400), q = w.gizmoSpots()[0];
    if (!a || !b || !q) return NaN;
    const p = [b.x - a.x, b.y - a.y];
    return (Math.acos((p[0] * q.x + p[1] * q.y) / Math.hypot(p[0], p[1]) / Math.hypot(q.x, q.y)) * 180) / Math.PI;
  });
  let prev = NaN;
  await expect.poll(async () => { const x = await read(); const same = Math.abs(x - prev) < 0.01; prev = x; return same; }, { timeout: 30_000 }).toBe(true);
  return prev;
}

const groundSpeed = async (page: Page): Promise<number> => parseFloat((await page.locator('.ground-box .ui-kv').first().locator('b').innerText()).replace(/,/g, ''));
const undoDepth = (page: Page): Promise<number> => page.evaluate(() => (window as any).sendit.editor.history.past.length);

test.use({ viewport: { width: 1440, height: 900 } });
test('in the ground view the handles follow the drawn path, retrograde slows it, Stop makes it geostationary', async ({ page }) => {
  test.setTimeout(300_000);
  await page.goto(`${BASE}/`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`${BASE}/`);
  await settled(page);
  await page.evaluate(() => (window as any).sendit.editor.selectMission('geo-from-leo'));
  await settled(page);
  // The reference's launch, transfer burn and separation.
  await page.evaluate((ref) => {
    const w = (window as any).sendit, r = ref[w.store.get().plan.start.site];
    w.editor.setLaunch({ site: w.store.get().plan.start.site, time: r.params[0], azimuthDeg: r.params[1], altitudeM: r.params[2] });
    const [n] = w.nodesOfBurns(r.burns.slice(0, 1), r.separations);
    w.editor.addNode(n.t, r.burns[0].frame, n.dv);
    w.editor.separateAfter(0);
  }, REF);
  await settled(page);
  // A node at apogee, in the view that turns with the surface (the mission's own).
  await page.evaluate(() => {
    const w = (window as any).sendit, s = w.store.get();
    const ap = s.replay.result.events.find((e: any) => e.body === 'earth' && e.kind === 'apoapsis' && e.altitude > 3e7);
    const t = Math.round(ap.t - s.plan.epoch);
    w.store.set({ frame: { kind: 'surface', center: w.bodies.indexOf('earth') }, focus: -1, t: s.plan.epoch + t, paused: true, loadingTarget: s.plan.epoch + t });
    w.camera.setDistance(6e6);
  });
  await settled(page);
  // Added by hand, it starts in the frame in view: its handles lie along the drawn path.
  await openWindow(page, 'burn');
  await page.getByRole('button', { name: '+ Node at cursor' }).click();
  await settled(page);
  await expect(page.getByTestId('gizmo-prograde-plus')).toBeVisible();
  const frame = page.locator('select[title^="Reference body of the orbital frame"]');
  await expect(frame.locator('option:checked')).toHaveText('Earth surface (rotating)');
  expect(await offPath(page)).toBeLessThan(3);

  // Along the orbit, prograde points against the path over the ground here: the craft falls behind the turning surface.
  await frame.selectOption({ label: 'Earth orbit (non-rotating)' });
  await settled(page);
  // (Not quite 180°: the transfer from Kourou is inclined about 5°, and so is the path over the ground, the other way.)
  expect(await offPath(page)).toBeGreaterThan(160);
  await expect(page.getByRole('button', { name: 'Stop relative to ground' })).toBeHidden();
  await frame.selectOption({ label: 'Earth surface (rotating)' });
  await settled(page);
  expect(await offPath(page)).toBeLessThan(3);

  // Pull the retrograde handle, holding until the edit is there.
  const v0 = await groundSpeed(page);
  expect(v0).toBeGreaterThan(1400);
  const depth = await undoDepth(page);
  const mid = async (id: string) => { const b = (await page.getByTestId(id).boundingBox())!; return [b.x + b.width / 2, b.y + b.height / 2]; };
  const [hx, hy] = await mid('gizmo-prograde-minus'), [gx, gy] = await mid('gizmo-time');
  const l = Math.hypot(hx - gx, hy - gy);
  await page.mouse.move(hx, hy);
  await page.mouse.down();
  await page.mouse.move(hx + ((hx - gx) / l) * 100, hy + ((hy - gy) / l) * 100, { steps: 5 });
  await page.waitForFunction(() => (window as any).sendit.editor.shownDv(1)[0] < -50, null, { timeout: 30_000 });
  await page.mouse.up();
  await settled(page);
  const pulled = await page.evaluate(() => (window as any).sendit.editor.shownDv(1));
  expect(Math.hypot(pulled[1], pulled[2])).toBeLessThan(0.01);
  await expect.poll(() => groundSpeed(page), { timeout: 30_000 }).toBeLessThan(v0 - 40);
  expect(await undoDepth(page), 'a drag is one undo step').toBe(depth + 1);

  await page.getByRole('button', { name: 'Stop relative to ground' }).click();
  await settled(page);
  expect(await undoDepth(page), 'Stop is one undo step').toBe(depth + 2);
  await expect.poll(() => groundSpeed(page), { timeout: 30_000 }).toBeLessThan(0.05);
  await expect(page.locator('.ground-note')).toContainText('Stops over the ground at cutoff', { timeout: 30_000 });
  expect(await page.evaluate(() => (window as any).sendit.store.get().replay.evaluation.success)).toBe(true);

  // Projected, not flown: blue dots, no check yet, in the Mission panel and in Results.
  await expect(page.locator('.obj.ahead > .mark')).toHaveText(['●', '●', '●']);
  await expect(page.locator('.obj.ahead > .mark').first()).toHaveAttribute('title', 'Projected to be met');
  await expect(page.locator('.evidence-list li.ahead')).toHaveCount(3);
  await expect(page.locator('.obj.ok')).toHaveCount(0);

  // The choice is still there after a reload.
  await expect.poll(() => page.evaluate(() => location.hash), { timeout: 30_000 }).toContain('&g=');
  await page.reload();
  await settled(page);
  expect(await page.evaluate(() => (window as any).sendit.store.get().nodeGround)).toEqual(['', 'earth']);
});
