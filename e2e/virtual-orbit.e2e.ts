/**
 * The virtual orbit (#265), with a real mouse: made from the flight, each of its handles dragged and the target's
 * numbers following, typed, kept across a reload, removed; and burns and the camera drag as they did with it there.
 */
import { repeats } from './held';
import { hear } from './said';
import { expect, test, type Page } from './test';
import { frames, settleCamera } from './view';
import { allWindows, flightEnd, openFlightLength, openWindow, unfold, windowOf } from './windows';

const BASE = 'http://localhost:4173';
const SHOTS = 'test-results/virtual-orbit';

test.skip(({ browserName }) => browserName !== 'chromium', 'UI checks run in Chromium');
test.use({ viewport: { width: 1440, height: 900 } });

interface Handle { id: string; role: string; x: number; y: number; own: { x: number; y: number } }
type Orbit = { rp: number; ra: number; incDeg: number; raanDeg: number; argPeDeg: number; nuDeg: number; body: string };

async function settled(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const w = (window as any).sendit, s = w?.store.get();
    return s && s.replay && s.replay.plan === s.plan && s.replayStatus === 'idle' && s.replay.preview === null && s.loadingTarget === null && !w.lines.pending();
  }, null, { timeout: 120_000 });
}
async function fresh(page: Page): Promise<void> {
  if (page.url() !== 'about:blank') await page.evaluate(() => localStorage.clear());
  await page.goto(`${BASE}/`);
  await settled(page);
}
const row = (page: Page, id: string) => windowOf(page, 'target').locator(`[data-readout="${id}"] b`);
const orbit = (page: Page): Promise<Orbit> => page.evaluate(() => (window as any).sendit.virtual.orbit);
const handles = (page: Page): Promise<Handle[]> => page.evaluate(() => (window as any).sendit.virtual.handles());
const handle = async (page: Page, role: string): Promise<Handle> => (await handles(page)).find((h) => h.role === role)!;
/** Only the Target window, and an orbit just made, in view. */
async function made(page: Page): Promise<void> {
  await fresh(page);
  await allWindows(page, false);
  await openWindow(page, 'target');
  await windowOf(page, 'target').locator('.vo-new').click();
  await settleCamera(page);
}
/** Press on a handle, which has to be what is there, and pull; `held` runs before it is let go. */
async function pull(page: Page, role: string, dx: number, dy: number, held?: (h: Handle) => Promise<void>): Promise<Handle> {
  const h = await handle(page, role);
  expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest<HTMLElement>('.vo-handle')?.dataset.role ?? null, h), role).toBe(role);
  await page.mouse.move(h.x, h.y);
  await page.mouse.down();
  await page.mouse.move(h.x + dx, h.y + dy, { steps: 5 }); // (a step takes half a second on a CI runner)
  await frames(page, 1);
  await held?.(h);
  await page.mouse.up();
  return h;
}
/** Outward from Earth's center on the screen, `px` long. */
async function outward(page: Page, role: string, px: number): Promise<[number, number]> {
  const h = await handle(page, role), c = await page.evaluate(() => (window as any).sendit.bodyDisc('earth'));
  const l = Math.hypot(h.own.x - c.x, h.own.y - c.y);
  return [((h.own.x - c.x) / l) * px, ((h.own.y - c.y) / l) * px];
}

test('made from the flight, shaped by its handles, compared, reloaded, removed', async ({ page }) => {
  test.setTimeout(300_000);
  await made(page);
  const start = await orbit(page);
  // The flight's own orbit, its craft 30° ahead.
  await expect(row(page, 'tinc')).toHaveText('0.00°');
  await expect(row(page, 'tperiod')).toHaveText('the same');
  await unfold(windowOf(page, 'target'), 'Nodes and passes');
  await expect(row(page, 'tphase')).toHaveText(/^(29\.\d|30\.0)\d?° ahead/);
  expect((await handles(page)).map((h) => h.role).sort()).toEqual(['ap', 'craft', 'node', 'pe', 'tilt', 'turn']);
  await expect(page.locator('.vo-bar')).toContainText('Shaping the virtual orbit');
  await page.screenshot({ path: `${SHOTS}/1-made.png` });
  const plan = await page.evaluate(() => { const w = (window as any).sendit; w.__plan = w.store.get().plan; w.__replay = w.store.get().replay; return true; });
  expect(plan).toBe(true);

  // Apoapsis out: under the pointer, its value beside it, the period in the window follows while it is held.
  await pull(page, 'ap', ...(await outward(page, 'ap', 60)), async (h) => {
    const now = await handle(page, 'ap');
    const [dx, dy] = [now.x - h.x, now.y - h.y];
    expect(Math.abs(Math.hypot(dx, dy) - 60)).toBeLessThan(1);
    await expect(page.locator('.vo-value')).toContainText(/Apoapsis [\d,]+ km alt.*\+.*Period/);
    await expect(row(page, 'tperiod')).toHaveText(/shorter$/);
    await page.screenshot({ path: `${SHOTS}/2-apoapsis.png` });
  });
  let o = await orbit(page);
  expect(o.ra).toBeGreaterThan(start.ra + 5e5);
  expect(o.rp).toBeCloseTo(start.rp, 0);

  // Tilt: the angle between the orbits, in the window and beside the handle.
  await pull(page, 'tilt', ...(await outward(page, 'tilt', 5)).map((x, k) => (k ? x - 60 : x)) as [number, number], async () => {
    await expect(page.locator('.vo-value')).toContainText(/Inclination [\d.]+°.*Relative inclination/);
    await page.screenshot({ path: `${SHOTS}/3-tilt.png` });
  });
  const tilted = await orbit(page);
  expect(Math.abs(tilted.incDeg - o.incDeg)).toBeGreaterThan(3);
  await expect.poll(async () => Math.abs(Number.parseFloat((await row(page, 'tinc').textContent())!) - Math.abs(tilted.incDeg - o.incDeg))).toBeLessThan(0.1);

  await pull(page, 'node', 50, 10);
  o = await orbit(page);
  expect(o.raanDeg).not.toBeCloseTo(tilted.raanDeg, 0);
  expect(o.incDeg).toBeCloseTo(tilted.incDeg, 9);
  await pull(page, 'turn', 45, 60);
  const turned = await orbit(page);
  expect(turned.argPeDeg).not.toBeCloseTo(o.argPeDeg, 0);
  expect(turned.raanDeg).toBeCloseTo(o.raanDeg, 9);
  const phase = await row(page, 'tphase').textContent();
  await pull(page, 'craft', 80, 30);
  expect((await orbit(page)).nuDeg).not.toBeCloseTo(turned.nuDeg, 0);
  await expect(row(page, 'tphase')).not.toHaveText(phase!);
  await expect(row(page, 'tclosest')).toHaveText(/^in /);
  // Its nodes on the flight are marked, and nothing was flown again for any of it.
  expect(await page.evaluate(() => (window as any).sendit.crossingLabel())).toBe("the virtual craft's orbital plane");
  await expect(page.locator('.label.pnode .text').filter({ hasText: /^(AN|DN) .* in / }).first()).toBeAttached();
  expect(await page.evaluate(() => { const w = (window as any).sendit, s = w.store.get(); return s.plan === w.__plan && s.replay === w.__replay; })).toBe(true);

  // Escape puts a drag back; Ctrl+Z takes back the one before.
  const before = await orbit(page);
  await pull(page, 'craft', -60, 20, async () => { await page.keyboard.press('Escape'); });
  expect(await orbit(page)).toEqual(before);
  await page.keyboard.press('ControlOrMeta+z');
  expect((await orbit(page)).nuDeg).toBeCloseTo(turned.nuDeg, 6);

  // Typed; a periapsis above the apoapsis is the apoapsis.
  await unfold(windowOf(page, 'target'), 'Exact values');
  const field = (k: string) => windowOf(page, 'target').locator(`[data-field="${k}"]`);
  for (const [k, v] of [['incDeg', '10'], ['ra', '2000'], ['rp', '3000']] as const) { await field(k).fill(v); await field(k).press('Enter'); }
  await expect(field('rp')).toHaveValue('2000');
  await expect(field('ra')).toHaveValue('3000');
  await expect(field('incDeg')).toHaveValue('10');
  await field('ra').fill('nonsense');
  await field('ra').press('Enter');
  await expect(field('ra')).toHaveAttribute('aria-invalid', 'true');
  await field('ra').press('Escape');
  await expect(field('ra')).toHaveValue('3000');
  await field('ra').blur();
  await page.screenshot({ path: `${SHOTS}/4-typed.png` });
  await page.locator('.vo-bar button').click();
  await expect(page.locator('.vo-handle:visible')).toHaveCount(0);
  await expect(page.locator('.label.vcraft')).toBeAttached();

  const kept = await orbit(page);
  await page.reload();
  await settled(page);
  expect(await orbit(page)).toEqual(kept);
  expect(await page.evaluate(() => (window as any).sendit.target().target.id)).toBe('virtual');
  await expect(page.locator('.vo-bar')).toBeHidden();
  await openWindow(page, 'target');
  await page.screenshot({ path: `${SHOTS}/5-reloaded.png` });
  await windowOf(page, 'target').locator('.vo-remove').click();
  await expect(windowOf(page, 'target')).toContainText('Pick a planet or moon');
  await page.reload();
  await settled(page);
  expect(await orbit(page)).toBeNull();
  expect(await page.evaluate(() => (window as any).sendit.target())).toBeNull();
});

test('the camera and a burn drag as before while the virtual orbit is being shaped', async ({ page }) => {
  test.setTimeout(300_000);
  await made(page);
  const kept = await orbit(page);
  const cam = () => page.evaluate(() => { const c = (window as any).sendit.camera; return [c.azimuth, c.elevation]; });
  const was = await cam();
  await page.mouse.move(900, 700);
  await page.mouse.down();
  await page.mouse.move(980, 720, { steps: 8 });
  await page.mouse.up();
  await settleCamera(page);
  expect((await cam())[0]).not.toBeCloseTo(was[0], 2);
  expect(await orbit(page)).toEqual(kept);

  // A burn a quarter of a revolution on, selected: its handles lie over the virtual orbit's line.
  await page.evaluate(() => { const w = (window as any).sendit; w.editor.addNode(2600, { kind: 'orbital', body: 'earth' }, [100, 0, 0]); w.store.set({ selectedNode: 0 }); });
  await settled(page);
  await settleCamera(page);
  const part = page.locator('[data-testid="gizmo-prograde-plus"]');
  await expect(part).toBeVisible();
  const b = (await part.boundingBox())!, x = b.x + b.width / 2, y = b.y + b.height / 2;
  await page.screenshot({ path: `${SHOTS}/6-burn.png` });
  expect(await page.evaluate(([px, py]) => document.elementFromPoint(px, py)?.closest<HTMLElement>('[data-testid]')?.dataset.testid ?? null, [x, y])).toBe('gizmo-prograde-plus');
  const burns = () => page.evaluate(() => JSON.stringify((window as any).sendit.store.get().plan.burns));
  const burn = await burns();
  // Outward from the middle of its handles.
  const from = await page.evaluate(() => { const q = (window as any).sendit.gizmoSpots() as { x: number; y: number }[]; return { x: q.reduce((a, p) => a + p.x, 0) / q.length, y: q.reduce((a, p) => a + p.y, 0) / q.length }; });
  const l = Math.hypot(x - from.x, y - from.y) || 1;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + ((x - from.x) / l) * 50, y + ((y - from.y) / l) * 50, { steps: 8 });
  await page.waitForFunction((b0) => JSON.stringify((window as any).sendit.store.get().plan.burns) !== b0, burn, { timeout: 60_000 });
  await page.mouse.up();
  await settled(page);
  expect(await orbit(page)).toEqual(kept);
  // No handle is under the gizmo's.
  const spots = await page.evaluate(() => (window as any).sendit.gizmoSpots() as { x: number; y: number }[]);
  for (const h of await handles(page)) for (const s of spots) expect(Math.hypot(h.x - s.x, h.y - s.y), `${h.role} and the gizmo`).toBeGreaterThan(15);
});

test('Escape while the flight end is dragged, or its popover is open, is theirs: the shaping goes on', async ({ page }) => {
  test.setTimeout(120_000);
  await made(page);
  const editing = () => page.evaluate(() => (window as any).sendit.virtual.editing), length = () => page.evaluate(() => (window as any).sendit.store.get().plan.duration);
  expect(await editing()).toBe(true);
  const was = await length(), b = (await flightEnd(page).boundingBox())!;
  await page.mouse.move(b.x + 20, b.y + 10);
  await page.mouse.down();
  await page.mouse.move(b.x - 160, b.y + 10, { steps: 6 });
  await expect(flightEnd(page)).toHaveClass(/dragging/);
  await page.keyboard.press('Escape');
  await expect(flightEnd(page)).not.toHaveClass(/dragging/);
  await page.mouse.up();
  expect([await editing(), await length()]).toEqual([true, was]);
  const pop = await openFlightLength(page);
  await pop.getByRole('button', { name: 'Double the flight length' }).focus();
  await page.keyboard.press('Escape');
  await expect(pop).toHaveCount(0);
  expect(await editing()).toBe(true);
  await page.keyboard.press('Escape');
  expect(await editing()).toBe(false);
});

test('a drag does no work on the whole flight: nothing flown, no passes looked for until it is let go', async ({ page }) => {
  test.setTimeout(300_000);
  await made(page);
  await expect(row(page, 'tclosest')).toHaveText(/^in /, { timeout: 60_000 });
  const work = () => page.evaluate(() => { const w = (window as any).sendit; w.__was ??= w.store.get().replay; return { slices: w.passStats.slices, same: w.store.get().replay === w.__was }; });
  let during = { slices: -1, same: false };
  const before = await work();
  await pull(page, 'ap', -60, 40, async () => {
    await expect(row(page, 'tclosest')).toHaveText('— (loading)');
    during = await work();
  });
  expect(during).toEqual({ slices: before.slices, same: true });
  await expect(row(page, 'tclosest')).toHaveText(/^in /, { timeout: 60_000 });
  const after = await work();
  expect(after.slices).toBeGreaterThan(before.slices);
  expect(after.same).toBe(true);
});

test('presets: loaded with nothing there, their choices, taken back, shaped on, and around another body', async ({ page }) => {
  test.setTimeout(300_000);
  await fresh(page);
  await allWindows(page, false);
  const win = await openWindow(page, 'target');
  const list = win.locator('.vo-presets'), choice = (k: string) => win.locator(`[data-choice="${k}"]`);
  await expect(list.locator('option')).toHaveText(['Load a preset around Earth…', 'Geostationary', 'Inclined geosynchronous', 'Sun-synchronous', 'Low, circular', 'Low, polar', 'Geostationary transfer', 'Tundra', 'Semi-synchronous (GPS)', 'Molniya', 'Graveyard']);
  await page.screenshot({ path: `${SHOTS}/7-presets-none.png` });
  await list.selectOption('stationary');
  await settleCamera(page);
  const geo = await orbit(page);
  expect(Math.abs(geo.rp - 42_164e3)).toBeLessThan(2e3);
  expect(await handles(page)).toHaveLength(6);
  await page.screenshot({ path: `${SHOTS}/8-geostationary.png` });
  await expect(choice('lon')).toHaveValue('-81');
  await choice('lon').fill('10');
  await choice('lon').press('Enter');
  const moved = await orbit(page);
  expect((moved.nuDeg - geo.nuDeg + 720) % 360).toBeCloseTo(91, 6);

  await list.selectOption('sun-sync');
  await expect(choice('alt')).toHaveValue('700');
  await expect(choice('hour')).toHaveValue('10:30');
  const sync = await orbit(page);
  expect(sync.incDeg).toBeCloseTo(98.19, 1);
  await settleCamera(page);
  await page.screenshot({ path: `${SHOTS}/9-sun-synchronous.png` });
  await choice('alt').fill('9000');
  await choice('alt').press('Enter');
  await expect(win).toContainText('There is no such orbit at 9000 km');
  await choice('alt').press('Escape');
  await expect(choice('alt')).toHaveValue('700');
  expect(await orbit(page)).toEqual(sync);
  await choice('hour').fill('6:00');
  await choice('hour').press('Enter');
  expect((sync.raanDeg - (await orbit(page)).raanDeg + 360) % 360).toBeCloseTo(67.5, 6);
  // Back, one at a time.
  await page.keyboard.press('ControlOrMeta+z');
  expect(await orbit(page)).toEqual(sync);
  await page.keyboard.press('ControlOrMeta+z');
  expect(await orbit(page)).toEqual(moved);
  // (That one was loaded too: its choice is back with it.)
  await expect(list).toHaveValue('stationary');
  await expect(choice('lon')).toHaveValue('10');
  await expect(choice('hour')).toHaveCount(0);

  // From there it is an orbit like any other.
  await list.selectOption('molniya');
  await settleCamera(page);
  await page.screenshot({ path: `${SHOTS}/10-molniya.png` });
  await pull(page, 'ap', ...(await outward(page, 'ap', -40)));
  expect((await orbit(page)).ra).toBeLessThan(45e6);
  await expect(list).toHaveValue('');
  await unfold(win, 'Exact values');
  await win.locator('.vo-fields select').selectOption('mars');
  await expect(list.locator('option')).toHaveText(['Load a preset around Mars…', 'Stationary', 'Inclined synchronous', 'Sun-synchronous', 'Low, circular', 'Low, polar', 'Stationary transfer']);
  await list.selectOption('stationary');
  await settleCamera(page);
  const mars = await orbit(page);
  expect([mars.body, Math.round(mars.rp / 1e5)]).toEqual(['mars', 204]);
  await page.screenshot({ path: `${SHOTS}/11-mars.png` });
  await win.locator('.vo-fields select').selectOption('sun');
  await expect(list).toBeDisabled();
});

const frameKey = (page: Page): Promise<string> => page.evaluate(() => (window as any).sendit.frameKey());
/** What the map draws it as (virtual-trace.ts), once it has drawn. */
const drawnAs = async (page: Page): Promise<string> => { await frames(page, 2); return page.evaluate(() => (window as any).sendit.virtual.shape); };

test('where it holds still: gone to and back from, its place dragged along the equator in one undo, and its handles there', async ({ page }) => {
  test.setTimeout(300_000);
  await fresh(page);
  await allWindows(page, false);
  const win = await openWindow(page, 'target');
  const list = win.locator('.vo-presets'), lon = win.locator('[data-choice="lon"]'), still = win.locator('.vo-still');
  const label = page.locator('.label[data-key="virtual"] .text');
  await list.selectOption('stationary');
  await page.evaluate(() => (window as any).sendit.virtual.edit(false));
  await settleCamera(page);
  expect(await drawnAs(page)).toBe('ring');
  await expect(still).toHaveText('View where it holds still');

  await still.click();
  await settleCamera(page);
  expect(await frameKey(page)).toBe('fix:earth');
  expect(await drawnAs(page)).toBe('slot');
  await expect(label).toHaveText('Over 81.0° W');
  await expect(still).toHaveText('Back to fixed stars');
  expect((await handles(page)).map((h) => h.role)).toEqual(['craft']);
  await page.screenshot({ path: `${SHOTS}/12-slot.png` });

  // Along the equator, with a real mouse.
  const before = await orbit(page);
  await pull(page, 'craft', 120, 0);
  await expect(lon).not.toHaveValue('-81');
  const after = await orbit(page), at = Number(await lon.inputValue());
  expect({ ...after, nuDeg: 0, raanDeg: 0, argPeDeg: 0, epoch: 0 }).toEqual({ ...before, nuDeg: 0, raanDeg: 0, argPeDeg: 0, epoch: 0 });
  expect(Math.abs(at * 10 - Math.round(at * 10))).toBeLessThan(1e-6);
  await expect(label).toHaveText(`Over ${Math.abs(at).toFixed(1)}° ${at < 0 ? 'W' : 'E'}`);
  await expect(list).toHaveValue('stationary');
  await page.keyboard.press('ControlOrMeta+z'); // one drag, one step
  await expect(lon).toHaveValue('-81');
  await expect(label).toHaveText('Over 81.0° W');
  // Clicked, not dragged: its popup.
  const h = await handle(page, 'craft');
  await page.mouse.click(h.x, h.y);
  await expect(page.getByRole('button', { name: 'Shape its orbit' })).toBeVisible();

  await still.click();
  await settleCamera(page);
  expect(await frameKey(page)).toBe('in:earth');
  await expect(still).toHaveText('View where it holds still');

  // Out of the slot it is a path over the ground, with the handles on the ring; they do there what they do elsewhere.
  await list.selectOption('molniya');
  await still.click();
  await settleCamera(page);
  expect(await drawnAs(page)).toBe('path');
  expect(await handles(page)).toHaveLength(6);
  const was = await orbit(page), count = await page.evaluate(() => (window as any).sendit.virtual.drawn.count);
  await pull(page, 'ap', ...(await outward(page, 'ap', -60)), async () => {
    expect(await page.evaluate(() => (window as any).sendit.virtual.drawn.count)).toBeGreaterThan(count);
  });
  const now = await orbit(page);
  expect(now.ra).toBeLessThan(was.ra - 1e6);
  expect(now.rp).toBeCloseTo(was.rp, 0);
  expect(now.incDeg).toBeCloseTo(was.incDeg, 6);
  await expect(still).toHaveText('View where it holds still'); // (it is no Molniya orbit any more: the fixed stars)
  await page.screenshot({ path: `${SHOTS}/13-over-the-ground.png` });

  await list.selectOption('sun-sync');
  await still.click();
  expect(await frameKey(page)).toBe('sun:earth');
  expect(await drawnAs(page)).toBe('ring');
  await expect(still).toHaveText('Back to the view before');
  await still.click();
  expect(await frameKey(page)).toBe('fix:earth');
});

test('the ship all but standing still over the ground says where, and how it drifts', async ({ page }) => {
  test.setTimeout(120_000);
  await fresh(page);
  await page.evaluate(() => {
    const w = (window as any).sendit;
    w.editor.setStateStart('earth', w.store.get().plan.epoch, [42_364e3, 0, 0, 0, 3067.4, 0]);
    w.store.set({ frame: { kind: 'surface', center: w.store.get().frame.center } });
  });
  await settled(page);
  await settleCamera(page);
  const label = page.locator('.label[data-key="sc"] .text');
  await expect(label).toHaveText(/^Spacecraft over \d+\.\d° [EW], drifting \d+\.\d° a day west( \+\d+)?$/); // (+: its events, in the same place)
  await openWindow(page, 'orbit');
  await expect(windowOf(page, 'orbit')).toContainText(/Drift over the ground\s*\d+\.\d° a day west/);
  await page.screenshot({ path: `${SHOTS}/14-ship-slot.png` });
});

/** On the Target window's own part, with a preset loaded and not being shaped. */
async function loaded(page: Page, preset: string) {
  await fresh(page);
  await allWindows(page, false);
  const win = await openWindow(page, 'target');
  await win.locator('.vo-presets').selectOption(preset);
  await page.evaluate(() => (window as any).sendit.virtual.edit(false));
  await settleCamera(page);
  const ships = win.locator('.vo-ships');
  return { win, ships, set: async (n: number) => { await ships.fill(String(n)); await ships.press('Enter'); }, label: (key: string) => page.locator(`.label[data-key="${key}"] .text`) };
}
type Set = Orbit & { ships?: number; slot?: number; phase?: { way: string; aimed: boolean } };

/** An orbit just made, with its numbers unfolded. */
async function numbers(page: Page) {
  await made(page);
  const win = windowOf(page, 'target'), f = (k: string) => win.locator(`[data-field="${k}"]`);
  const r = (k: string) => win.locator('.ui-number', { has: page.locator(`[data-field="${k}"]`) }), said = (k: string) => r(k).locator('.ui-number-said');
  const typed = async (k: string, v: string) => { await f(k).fill(v); await f(k).press('Enter'); };
  await unfold(win, 'Exact values');
  return { win, f, r, said, typed };
}

test('its numbers: a drag on the map shows in them, and a hold is one step to take back', async ({ page }) => {
  test.setTimeout(180_000);
  const { f, r, typed } = await numbers(page);
  const R = 6378136.6; // (the app's Earth)
  // Dragged on the map: the fields go along, and one step takes it back.
  await settleCamera(page);
  const before = await orbit(page), shown = await f('ra').inputValue();
  await pull(page, 'ap', ...(await outward(page, 'ap', -40)), async () => {
    await expect(f('ra')).not.toHaveValue(shown);
    expect(Number(await f('ra').inputValue())).toBeCloseTo(((await orbit(page)).ra - R) / 1000, 2);
  });
  expect((await orbit(page)).ra).not.toBe(before.ra);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(f('ra')).toHaveValue(shown);

  await typed('ra', '35,786 km'); // (commas between thousands, as the app writes it)
  await expect(f('ra')).toHaveValue('35786');
  await typed('rp', '800.1234');
  expect((await orbit(page)).rp).toBeCloseTo(1000 * 800.1234 + R, 4);
  await expect(f('rp')).toHaveValue('800.123');
  const at = await orbit(page);
  await f('rp').focus();
  await f('rp').blur();
  expect(await orbit(page)).toEqual(at);

  const plus = r('rp').locator('.ui-step-btn.inc');
  await plus.hover();
  await page.mouse.down();
  await repeats(plus, 5);
  await page.mouse.up();
  expect(Number(await f('rp').inputValue())).toBeGreaterThan(840);
  expect(((await orbit(page)).rp - at.rp) / 1e4 % 1).toBeCloseTo(0, 6); // (what is finer than shown is still there)
  await page.keyboard.press('ControlOrMeta+z');
  expect((await orbit(page)).rp).toBe(at.rp);

});

test('its numbers: a step stops at the other end and says so, and a text being typed is left alone', async ({ page }) => {
  test.setTimeout(180_000);
  const { f, said, typed } = await numbers(page);
  // The ends do not pass each other by steps; typed, one becomes the other.
  await typed('ra', '35786');
  await typed('rp', '35780');
  await f('rp').focus();
  await page.keyboard.press('ArrowUp');
  await expect(f('rp')).toHaveValue('35786');
  await expect(said('rp')).toHaveText('35786 km is the apoapsis.');
  await page.screenshot({ path: `${SHOTS}/18-limit.png` });
  await typed('rp', '800');
  const heard = await hear(said('ra'));
  await typed('ra', '99999999');
  await heard("is the edge of Earth's sphere of influence.");
  await typed('ra', '20000');
  await typed('incDeg', '200');
  await expect(f('incDeg')).toHaveValue('180');
  await typed('incDeg', '30');
  await typed('raanDeg', '359');
  await f('raanDeg').focus();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await expect(f('raanDeg')).toHaveValue('1');
  await f('raanDeg').blur();

  // A text being typed is left alone while the craft goes on; the field follows once it is not.
  await f('nuDeg').fill('12');
  await page.evaluate(() => { const { store } = (window as any).sendit; store.set({ t: store.get().t + 300 }); });
  await frames(page, 3);
  await expect(f('nuDeg')).toHaveValue('12');
  await page.keyboard.press('Escape');
  await expect(f('nuDeg')).not.toHaveValue('12');
  await f('nuDeg').blur();

});

test('its numbers: a run of ships is one step to take back, and a longitude goes on past the date line', async ({ page }) => {
  test.setTimeout(180_000);
  const { win } = await numbers(page);
  // How many ships: steps too, from 1 to 24.
  // (Key presses are one run by the time between them, which on a slow machine must not decide a test.)
  await page.evaluate(() => { (window as any).sendit.virtual.history.windowMs = 1e9; });
  const ships = win.locator('.vo-ships');
  await ships.focus();
  await page.keyboard.press('Shift+ArrowUp');
  await expect(ships).toHaveValue('11');
  await page.keyboard.press('Shift+ArrowUp');
  await page.keyboard.press('Shift+ArrowUp');
  await expect(ships).toHaveValue('24');
  await expect(win.locator('.ui-number', { has: page.locator('.vo-ships') }).locator('.ui-number-said')).toHaveText('24 is the most it can be.');
  await ships.blur();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(ships).toHaveValue('1');

  // A longitude goes on past the date line; every row is inside the window.
  await win.locator('.vo-presets').selectOption('stationary');
  const lon = win.locator('[data-choice="lon"]');
  await lon.fill('179.5');
  await lon.press('Enter');
  await lon.focus();
  await page.keyboard.press('ArrowUp');
  await expect(lon).toHaveValue('-179.5');
  expect(await win.locator('.ui-number:visible').evaluateAll((es) => es.filter((e) => { const w = e.closest('.fw-body')!.getBoundingClientRect(), b = e.getBoundingClientRect(), i = e.querySelector('input')!; return b.right > w.right || i.scrollWidth > i.clientWidth; }).length)).toBe(0);
});

test('ships on the orbit: a number of them, another targeted by a click, taken back and done again, kept', async ({ page }) => {
  test.setTimeout(120_000);
  const { win, ships, set, label } = await loaded(page, 'stationary');
  const now = () => orbit(page) as Promise<Set>;
  await expect(ships).toHaveValue('1');
  await expect(win.locator('.vo-chips')).toBeHidden();
  await set(3);
  expect(await now()).toMatchObject({ ships: 3, slot: 1 });
  await expect(win.locator('.vo-chips button')).toHaveText(['1', '2', '3']);
  await expect(label('virtual')).toHaveText('Slot 1');
  const phase = await row(page, 'tphase').textContent();

  await label('vslot:2').click();
  await expect(label('virtual')).toHaveText('Slot 2');
  await expect(label('vslot:1')).toHaveText('Slot 1');
  await expect(win.locator('.vo-chips [aria-pressed="true"]')).toHaveText('2');
  await expect(win.locator('.vo-presets')).toHaveValue('stationary');
  await expect(win.locator('[data-choice="lon"]')).toHaveValue('39');
  await expect(row(page, 'tphase')).not.toHaveText(phase!);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(label('virtual')).toHaveText('Slot 1');
  await expect(row(page, 'tphase')).toHaveText(phase!);
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect(label('virtual')).toHaveText('Slot 2');

  await page.goto(`${BASE}/`);
  await settled(page);
  expect(await now()).toMatchObject({ ships: 3, slot: 2 });
});

test('ships on the orbit, over the ground: each says over where, and they are dragged and taken back together', async ({ page }) => {
  test.setTimeout(120_000);
  const { win, set, label } = await loaded(page, 'stationary');
  const lon = win.locator('[data-choice="lon"]');
  await set(3);
  await label('vslot:2').click();
  await expect(label('virtual')).toHaveText('Slot 2');
  // Over the ground: each over its longitude; one drag moves all of them, and one undo puts them back.
  await win.locator('.vo-still').click();
  await settleCamera(page);
  await expect(label('virtual')).toHaveText('Slot 2 over 39.0° E');
  await expect(label('vslot:3')).toHaveText('Slot 3 over 159.0° E');
  await page.screenshot({ path: `${SHOTS}/15-slots-ground.png` });
  await pull(page, 'craft', 60, 20);
  const moved = Number(await lon.inputValue());
  expect(moved).not.toBe(39);
  const text = (x: number) => { const d = ((x + 540) % 360) - 180; return `${Math.abs(d).toFixed(1)}° ${d < 0 ? 'W' : 'E'}`; };
  await expect(label('vslot:3')).toHaveText(`Slot 3 over ${text(moved + 120)}`);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(label('vslot:3')).toHaveText('Slot 3 over 159.0° E');
  expect(await orbit(page)).toMatchObject({ ships: 3, slot: 2 });
});

test('the phasing orbit: shown, aimed at on the map and back with the ships as they were, and why there is no inner one', async ({ page }) => {
  test.setTimeout(120_000);
  const { win, set, label } = await loaded(page, 'stationary');
  const now = () => orbit(page) as Promise<Set>, ways = win.locator('.vo-phasing');
  await set(3);
  await expect(ways.locator('option')).toHaveText(['None', 'Inner, 2/3', 'Outer, 4/3']);
  await ways.selectOption('in');
  await expect(win.locator('[data-readout="tdrop"]')).toContainText(/52\d\.\d\sm\/s a ship/);
  await expect(label('vcarrier')).toHaveText('Phasing orbit');
  // (Slot 3 is all but at the touching point then: it is still there to be clicked.)
  await expect(label('vslot:3')).toHaveText(/^Slot 3, at the drop-off \(52\d\.\d m\/s a ship\)$/);
  const before = await now(), period = await row(page, 'tperiod').textContent();
  await label('vcarrier').click();
  await expect(label('virtual')).toHaveText('Phasing orbit');
  await expect(row(page, 'tperiod')).not.toHaveText(period!);
  await expect(label('vslot:1')).toHaveText('Slot 1');
  await page.screenshot({ path: `${SHOTS}/16-phasing.png` });
  await label('vslot:1').click();
  await expect(label('virtual')).toHaveText('Slot 1');
  await expect(row(page, 'tperiod')).toHaveText(period!);
  expect(await now()).toEqual(before);
  await expect(label('vcarrier')).toHaveText('Phasing orbit');
  await ways.selectOption('');
  await expect(label('vcarrier')).toBeHidden();

  await win.locator('.vo-presets').selectOption('low');
  expect(await now()).toMatchObject({ ships: 3 });
  await expect(ways.locator('option[value="in"]')).toBeDisabled();
  await expect(win).toContainText('No inner one: it would go below the surface.');
});

test('inclined geosynchronous and Tundra loop over their longitude, the graveyard orbit holds still only against the stars', async ({ page }) => {
  test.setTimeout(120_000);
  const { win } = await loaded(page, 'inclined-sync');
  const still = win.locator('.vo-still'), list = win.locator('.vo-presets');
  await win.locator('[data-choice="inc"]').fill('30');
  await win.locator('[data-choice="inc"]').press('Enter');
  expect((await orbit(page)).incDeg).toBe(30);
  await win.locator('[data-choice="lon"]').fill('10');
  await win.locator('[data-choice="lon"]').press('Enter');
  await unfold(win, 'Exact values');
  await expect(win).toContainText('loops over 10.0° E');
  await still.click();
  expect([await frameKey(page), await drawnAs(page)]).toEqual(['fix:earth', 'path']);
  await still.click();
  await list.selectOption('tundra');
  await expect(win).toContainText('loops over 81.0° W');
  await still.click();
  expect([await frameKey(page), await drawnAs(page)]).toEqual(['fix:earth', 'path']);
  await still.click();
  expect(await frameKey(page)).toBe('in:earth');
  await list.selectOption('graveyard');
  await expect(still).toBeHidden();
  await expect(win).toContainText(/drifts 3\.\d° a day west/);
});

/** A Sun-synchronous orbit just made, and the time field for its node. */
async function sunSync(page: Page) {
  const { win } = await loaded(page, 'sun-sync');
  const i = win.locator('[data-choice="hour"]'), r = win.locator('.ui-time', { has: page.locator('[data-choice="hour"]') }), said = r.locator('.ui-time-said');
  const node = async () => (await orbit(page)).raanDeg, turned = async (from: number) => Math.round(((await node()) - from + 720) % 360 * 1000) / 1000;
  return { win, i, r, said, node, turned };
}

test('the node of a Sun-synchronous orbit is set with the time field: by its buttons, a run one step to undo', async ({ page }) => {
  test.setTimeout(120_000);
  const { win, i, r, node, turned } = await sunSync(page);
  const n0 = await node();
  await expect(i).toHaveValue('10:30');
  await expect(r.locator('.ui-time-clock')).toHaveText('local');
  await expect(r.locator('.ui-time-cal')).toBeHidden();
  await expect(r.locator('.ui-step-amount')).toHaveText('1 h');
  // All of it is in the window, on one line.
  const box = (await r.boundingBox())!, own = (await win.locator('.vo-preset').boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(own.x + own.width + 0.5);
  expect(await r.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0);
  expect(await i.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0);

  // Three clicks on +: 15° each, one step to undo, and one to do again.
  for (const h of ['11:30', '12:30', '13:30']) {
    await r.locator('.ui-step-btn.inc').click();
    await expect(i).toHaveValue(h);
  }
  expect(await turned(n0)).toBe(45);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(i).toHaveValue('10:30');
  expect(await node()).toBe(n0);
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect(i).toHaveValue('13:30');
  expect(await turned(n0)).toBe(45);
});

test('the node of a Sun-synchronous orbit is set with the time field: by key, drag and typed, a run one step to undo', async ({ page }) => {
  test.setTimeout(120_000);
  const { win, i, r, said, node, turned } = await sunSync(page);
  const marked = () => page.evaluate(() => { const a = document.activeElement as HTMLInputElement; return a.value.slice(a.selectionStart!, a.selectionEnd!); });
  const n0 = await node();
  await i.fill('13:30');
  await i.press('Enter');
  await expect(i).toHaveValue('13:30');
  await i.blur();

  // By keyboard: the same field all the while, its part still marked; past midnight and the minutes too.
  await i.focus();
  await expect.poll(marked).toBe('13');
  await page.keyboard.press('Shift+ArrowUp');
  await page.keyboard.press('ArrowUp');
  await expect(i).toHaveValue('00:30');
  await expect(i).toBeFocused();
  expect(await marked()).toBe('00');
  await page.keyboard.press('ArrowRight');
  await expect(r.locator('.ui-step-amount')).toHaveText('1 min');
  await page.keyboard.press('ArrowDown');
  await expect(i).toHaveValue('00:29');
  expect(await marked()).toBe('29');
  await page.evaluate(() => (window as any).sendit.setTimeMode('utc')); // (not its clock)
  await expect(i).toHaveValue('00:29');

  // Typed; what is no time of day is explained and changes nothing.
  await i.fill('6:00');
  await i.press('Enter');
  await expect(i).toHaveValue('06:00');
  expect(await turned(n0)).toBe(292.5);
  await i.fill('25:00');
  await i.press('Enter');
  await expect(said).toContainText('Not a time. Type “10:30”');
  await expect(i).toHaveAttribute('aria-invalid', 'true');
  expect(await turned(n0)).toBe(292.5);
  await page.keyboard.press('Escape');
  await expect(i).toHaveValue('06:00');
  await i.blur();

  // The label dragged: an hour for every 12 px, one step.
  await i.focus();
  await page.keyboard.press('ArrowLeft');
  const l = (await r.locator('.ui-step-label').boundingBox())!;
  await page.mouse.move(l.x + 10, l.y + 8);
  await page.mouse.down();
  await page.mouse.move(l.x + 46, l.y + 8, { steps: 6 });
  await page.mouse.up();
  await expect(i).toHaveValue('09:00');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(i).toHaveValue('06:00');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(i).toHaveValue('00:29');
  await expect(win.locator('.vo-presets')).toHaveValue('sun-sync');
  await page.screenshot({ path: `${SHOTS}/17-sun-sync-time.png` });

  // Behind a modal the page's keys do nothing, whatever has the focus.
  await page.getByRole('button', { name: 'Help and shortcuts' }).click();
  await expect(page.locator('dialog[open]')).toBeVisible();
  const before = await orbit(page);
  await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', ctrlKey: true, bubbles: true, cancelable: true })); });
  expect(await orbit(page)).toEqual(before);
});
