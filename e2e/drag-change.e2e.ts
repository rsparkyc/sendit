/**
 * While a gizmo handle is held, the labels of the orbit after the burn say what has changed since the grab, and the orbit as it was then stays
 * as a faint line (drag-change.ts). Drags hold until the page has the state wanted, however fast the machine is.
 */
import { expect, test, type Page } from './test';

const BASE = 'http://localhost:4173';

test.skip(({ browserName }) => browserName !== 'chromium', 'UI checks run in Chromium');
test.use({ viewport: { width: 1600, height: 1000 } });

async function settled(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const s = (window as any).sendit?.store.get();
    return s && s.replay && s.replay.plan === s.plan && s.replayStatus === 'idle' && s.replay.preview === null && s.loadingTarget === null;
  }, null, { timeout: 120_000 });
}
const frames = (page: Page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r)))));

/** A burn, selected, in an inertial view of the Earth: on the geostationary mission from the Cape, or on the sandbox's low orbit. */
async function open(page: Page, dv: number, distance: number, sandbox = false): Promise<void> {
  await page.goto(`${BASE}/`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`${BASE}/`);
  await settled(page);
  if (sandbox) await page.evaluate(() => (window as any).sendit.editor.setDuration(20 * 86400));
  else {
    await page.evaluate(() => (window as any).sendit.editor.selectMission('geo-from-leo'));
    await settled(page);
    await page.evaluate(() => {
      const w = (window as any).sendit;
      w.editor.setLaunch({ site: 'cape-canaveral', time: w.store.get().plan.epoch, azimuthDeg: 90, altitudeM: 200e3 });
    });
  }
  await settled(page);
  await page.evaluate(([x, t]) => (window as any).sendit.editor.addNode(t, { kind: 'orbital', body: 'earth' }, [x, 0, 0]), [dv, sandbox ? 3000 : 1566]);
  await settled(page);
  await page.evaluate((d) => {
    const w = (window as any).sendit, earth = w.bodies.indexOf('earth'), t = w.store.get().plan.epoch + w.nodesOf()[0].node.t + 54;
    w.store.set({ frame: { kind: 'inertial', center: earth }, focus: earth, t, paused: true, loadingTarget: t, selectedNode: 0 });
    w.camera.setDistance(d, true);
  }, distance);
  await settled(page);
  for (let k = 0; k < 8; k++) {
    // Turn the camera until the node is on this side of the Earth.
    await page.evaluate((i) => { const c = (window as any).sendit.camera; c.azimuth = i * 0.8; c.elevation = 0.9; }, k);
    await frames(page);
    if (await page.getByTestId('gizmo-time').isVisible()) break;
  }
  let prev = '';
  await expect.poll(async () => { const k = JSON.stringify(await page.getByTestId('gizmo-prograde-plus').boundingBox()); const same = k === prev; prev = k; return same; }, { timeout: 30_000 }).toBe(true);
}

/** The two labels of the orbit after the burn, the mark where the flight ends, the locked labels, and whether the faint line is there. */
const shown = (page: Page): Promise<{ ap: string | null; pe: string | null; end: string | null; locks: string[]; ghost: boolean }> => page.evaluate(() => {
  const w = (window as any).sendit;
  const of = (k: string) => w.apsides().find((x: any) => x.why === 'edited' && x.text.startsWith(k))?.text ?? null;
  const end = [...document.querySelectorAll<HTMLElement>('.label.marker.failure')].find((e) => e.style.display !== 'none');
  return { ap: of('Apoapsis'), pe: of('Periapsis'), end: end?.querySelector('.text')!.textContent ?? null, locks: w.locks().map((l: any) => l.text), ghost: w.ghost() > 0 };
});
const num = (s: string) => Number(s.replace('−', '-').replaceAll(',', ''));
/** The value and the change in a label. */
function parts(text: string | null): { value: number; change: number } {
  const m = /(?:Apoapsis|Periapsis) ([-−]?[\d,]+) km alt\u2002([+−][\d,]+) km/.exec(text ?? '');
  expect(m, `"${text}" has a value and a change`).not.toBeNull();
  return { value: num(m![1]), change: num(m![2]) };
}
const height = (text: string | null) => num(/([-−]?[\d,]+) km/.exec(text!)![1]);

/** Press on a handle; returns how to pull it by `px` away from the node. */
async function grab(page: Page, id: string): Promise<(px: number) => Promise<void>> {
  const mid = async (x: string) => { const b = (await page.getByTestId(x).boundingBox())!; return [b.x + b.width / 2, b.y + b.height / 2]; };
  const [hx, hy] = await mid(id), [gx, gy] = await mid('gizmo-time'), l = Math.hypot(hx - gx, hy - gy);
  await page.mouse.move(hx, hy);
  await page.mouse.down();
  await frames(page);
  return (px) => page.mouse.move(hx + ((hx - gx) / l) * px, hy + ((hy - gy) / l) * px, { steps: 4 });
}
const plain = { ap: expect.not.stringContaining('\u2002'), pe: expect.not.stringContaining('\u2002'), ghost: false };

test('Ap and Pe say what a drag has changed, also on a locked label; gone after the release; one undo step', async ({ page }) => {
  test.setTimeout(240_000);
  await open(page, 1200, 4.5e7);
  const before = await shown(page);
  expect(before).toMatchObject(plain);
  const dv = () => page.evaluate(() => (window as any).sendit.nodesOf()[0].node.dv[0]);
  const dv0 = await dv(), undo = () => page.evaluate(() => (window as any).sendit.editor.history.past.length), undo0 = await undo();

  const pull = await grab(page, 'gizmo-prograde-plus');
  const at = await shown(page);
  expect(parts(at.ap)).toEqual({ value: height(before.ap), change: 0 });
  expect(parts(at.pe)).toEqual({ value: height(before.pe), change: 0 });
  expect(at.ghost).toBe(true);
  await pull(80);
  await expect.poll(async () => parts((await shown(page)).ap).change, { timeout: 60_000, intervals: [50] }).toBeGreaterThan(300);
  const mid = await shown(page), ap = parts(mid.ap);
  expect(ap.value - ap.change).toBe(height(before.ap));
  expect(mid.ghost).toBe(true);
  await page.mouse.up();
  await expect.poll(() => shown(page), { timeout: 30_000 }).toMatchObject(plain);
  await settled(page);
  expect(await undo()).toBe(undo0 + 1);
  await page.evaluate(() => (window as any).sendit.editor.undo());
  expect(await dv()).toBe(dv0);
  await settled(page);
  await frames(page);
  expect(await shown(page)).toEqual(before);

  // The same on a locked label, and back again at once when a press changes nothing.
  await page.evaluate(() => { const w = (window as any).sendit; w.store.set({ selectedEvent: Number(w.apsides().find((x: any) => x.why === 'edited' && x.text.startsWith('Apoapsis')).key.slice(3)) }); });
  await page.keyboard.press('l');
  await expect.poll(async () => (await shown(page)).locks.length).toBe(1);
  const pull2 = await grab(page, 'gizmo-prograde-minus');
  expect(parts((await shown(page)).locks[0])).toEqual({ value: height(before.ap), change: 0 });
  await page.mouse.up();
  await frames(page);
  expect(await shown(page)).toMatchObject(plain);
  await grab(page, 'gizmo-prograde-minus');
  await pull2(80);
  await expect.poll(async () => parts((await shown(page)).locks[0]).change, { timeout: 60_000, intervals: [50] }).toBeLessThan(-300);
  const l = parts((await shown(page)).locks[0]);
  expect(l.value - l.change).toBe(height(before.ap));
  await expect(page.locator('.lock-label .lk-text')).toContainText('−');
  await page.mouse.up();
  await expect.poll(async () => (await shown(page)).locks[0], { timeout: 30_000 }).not.toContain('\u2002');
});

test('a periapsis below the surface is a warning that says how low; the burn time grip shows changes too', async ({ page }) => {
  test.setTimeout(240_000);
  await open(page, 5, 2.6e7);
  const before = await shown(page);
  const pull = await grab(page, 'gizmo-prograde-minus');
  await pull(90);
  // On the way the periapsis is just above the atmosphere and the flight enters it days later: then the periapsis has its own label still,
  // and the mark at the end none of this.
  await expect.poll(async () => { const { end } = await shown(page); return end?.includes('\u2002') ? parts(end).value : 0; }, { timeout: 60_000, intervals: [50] }).toBeLessThan(-100);
  const low = await shown(page), pe = parts(low.end);
  expect(low.end).toMatch(/^(ENTRY|IMPACT) Earth · Periapsis −/);
  expect(low.pe).toBeNull();
  expect(pe.value - pe.change).toBe(height(before.pe));
  await page.mouse.up();
  await expect.poll(async () => (await shown(page)).end, { timeout: 30_000 }).toMatch(/^(ENTRY Earth [\d.]+ km\/s|IMPACT Earth)$/);
  await settled(page);
  await page.evaluate(() => (window as any).sendit.editor.undo());
  await settled(page);

  // The burn time grip.
  await frames(page);
  const g = (await page.getByTestId('gizmo-time').boundingBox())!, c = [g.x + g.width / 2, g.y + g.height / 2];
  const to = await page.evaluate(() => { const w = (window as any).sendit; return w.screenAt(w.nodesOf()[0].node.t + 300); });
  await page.mouse.move(c[0], c[1]);
  await page.mouse.down();
  await page.mouse.move((c[0] + to.x) / 2, (c[1] + to.y) / 2, { steps: 5 });
  await page.mouse.move(to.x, to.y, { steps: 5 });
  await expect.poll(async () => { const s = await shown(page); return [s.ap, s.pe].filter((x) => x?.includes('\u2002')).length > 0 && s.ghost; }, { timeout: 60_000, intervals: [50] }).toBe(true);
  await page.mouse.up();
  await expect.poll(() => shown(page), { timeout: 30_000 }).toMatchObject(plain);
});

test('an escape has no apoapsis: no number and no change for one, and a locked label says there is none', async ({ page }) => {
  test.setTimeout(240_000);
  await open(page, 3080, 6e8, true);
  await page.evaluate(() => { const w = (window as any).sendit; w.store.set({ selectedEvent: Number(w.apsides().find((x: any) => x.why === 'edited' && x.text.startsWith('Apoapsis')).key.slice(3)) }); });
  await page.keyboard.press('l');
  await expect.poll(async () => (await shown(page)).locks.length).toBe(1);
  const pull = await grab(page, 'gizmo-prograde-plus');
  expect(parts((await shown(page)).locks[0]).change).toBe(0);
  await pull(110);
  await expect.poll(async () => (await shown(page)).locks[0], { timeout: 90_000, intervals: [50] }).toMatch(/none on this path$/);
  expect((await shown(page)).ap).toBeNull();
  await page.mouse.up();
  await settled(page);
  expect((await shown(page)).locks[0]).toMatch(/none on this path$/);
});
