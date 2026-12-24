/**
 * The target (#256): set in its window or on the map, compared with the launch and with the orbit at the cursor,
 * its plane's nodes on the map; it survives a reload and says why where there is nothing to compare.
 */
import { expect, test, type Page } from './test';
import { frames, settleCamera } from './view';
import { allWindows, openWindow, reveal, unfold, windowOf } from './windows';

const BASE = 'http://localhost:4173';
const SHOTS = 'test-results/target';

test.skip(({ browserName }) => browserName !== 'chromium', 'UI checks run in Chromium');
test.use({ viewport: { width: 1440, height: 900 } });

async function settled(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const w = (window as any).sendit, s = w?.store.get();
    return s && s.replay && s.replay.plan === s.plan && s.replayStatus === 'idle' && s.replay.preview === null && s.loadingTarget === null && !w.lines.pending();
  }, null, { timeout: 120_000 });
}
async function fresh(page: Page): Promise<void> {
  await page.goto(`${BASE}/`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`${BASE}/`);
  await settled(page);
}
const row = (page: Page, id: string) => windowOf(page, 'target').locator(`[data-readout="${id}"]`);
/** Angle between the launch's plane and the Moon's orbit at insertion, worked out here from the flight's own states: craft and Moon about Earth. */
const flownOffset = (page: Page) => page.evaluate(() => {
  const w = (window as any).sendit, s = w.store.get(), x = s.replay.samples, t = x[0];
  const n = w.bodies.length, p = new Float64Array(3 * n), v = new Float64Array(3 * n);
  w.eph.evaluate(t, p, v);
  const e = 3 * w.bodies.indexOf('earth'), m = 3 * w.bodies.indexOf('moon');
  const normal = (r: number[], u: number[]) => { const h = [r[1] * u[2] - r[2] * u[1], r[2] * u[0] - r[0] * u[2], r[0] * u[1] - r[1] * u[0]], l = Math.hypot(...h); return h.map((c) => c / l); };
  const a = normal([0, 1, 2].map((k) => x[1 + k] - p[e + k]), [0, 1, 2].map((k) => x[4 + k] - v[e + k]));
  const b = normal([0, 1, 2].map((k) => p[m + k] - p[e + k]), [0, 1, 2].map((k) => v[m + k] - v[e + k]));
  return (Math.acos(a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) * 180) / Math.PI;
});
/** Move liftoff by `dt` s; the offset at launch right after, before any new flight can be there. */
const shiftLaunch = (page: Page, dt: number) => page.evaluate((d) => {
  const w = (window as any).sendit, l = w.store.get().plan.start;
  w.editor.setLaunch({ site: l.site, time: l.params[0] + d, azimuthDeg: l.params[1], altitudeM: l.params[2] });
  const s = w.store.get();
  return { offset: w.target().start.offset, stale: s.replay?.plan !== s.plan };
}, dt);

test('the Moon as the target: the launch lines up with its plane as liftoff changes, wherever the cursor is', async ({ page }) => {
  test.setTimeout(300_000);
  await fresh(page);
  await openWindow(page, 'target');
  await expect(windowOf(page, 'target')).toContainText('Pick a planet or moon');
  await expect(row(page, 'tinc')).toBeHidden();
  await page.screenshot({ path: `${SHOTS}/0-no-target.png` });
  await page.locator('.target-sel').selectOption('moon');
  await settled(page);
  await expect(row(page, 'tstart').locator('b')).toHaveText(/^\d+\.\d\d°$/);
  const shown = async () => Number.parseFloat((await row(page, 'tstart').locator('b').textContent())!);
  const before = await shown();
  expect(Math.abs(before - (await flownOffset(page)))).toBeLessThan(0.05);

  const now = await shiftLaunch(page, 6 * 3600);
  expect(now.stale).toBe(true); // live: from the plan, not from its flight
  expect(Math.abs(now.offset - before)).toBeGreaterThan(1);
  await settled(page);
  expect(Math.abs((await shown()) - now.offset)).toBeLessThan(0.006);
  expect(Math.abs(now.offset - (await flownOffset(page)))).toBeLessThan(0.05);

  // The time cursor changes the orbit's numbers, not the launch's.
  await page.evaluate(() => { const w = (window as any).sendit, t = w.store.get().plan.epoch + 4000; w.store.set({ t, paused: true, loadingTarget: t }); });
  await settled(page);
  expect(await page.evaluate(() => (window as any).sendit.target().start.offset)).toBe(now.offset);
  await unfold(windowOf(page, 'target'), 'Nodes and phasing');
  for (const id of ['tinc', 'tperiod', 'tdist', 'tspeed', 'tclosest', 'tan', 'tdn', 'tphase', 'tclosing', 'tnext']) await expect(row(page, id).locator('b'), id).toHaveText(/^(in )?[\d−]/);
  // Its AN is the one marked on the map, and half a revolution from the DN.
  const nodes = await page.evaluate(() => { const w = (window as any).sendit, t = w.store.get().t, x = w.target(); return { an: x.toAN, dn: x.toDN, map: w.crossings().find((c: any) => c.ascending && c.t > t).t - t, label: w.crossingLabel() }; });
  expect(nodes.label).toBe("Moon's orbital plane");
  expect(nodes.an).toBeCloseTo(nodes.map, 6);
  expect(Math.abs(Math.abs(nodes.an - nodes.dn) - 2650)).toBeLessThan(100);
  await page.screenshot({ path: `${SHOTS}/1-window-moon.png` });
});

test('over a day of liftoff times the match with the Moon\'s plane is what geometry says', async ({ page }) => {
  test.setTimeout(300_000);
  await fresh(page);
  const r = await page.evaluate(() => {
    const w = (window as any).sendit;
    w.viewSettings.target = 'moon';
    const l = w.store.get().plan.start, t0 = l.params[0];
    const best = (azimuthDeg: number) => {
      const xs: { h: number; off: number }[] = [];
      for (let h = 0; h < 24; h += 0.1) {
        w.editor.setLaunch({ site: l.site, time: t0 + h * 3600, azimuthDeg, altitudeM: l.params[2] });
        xs.push({ h, off: w.target().start.offset });
      }
      xs.sort((a, b) => a.off - b.off);
      return { min: xs[0], max: xs.at(-1)! };
    };
    const n = w.bodies.length, p = new Float64Array(3 * n), v = new Float64Array(3 * n), e = 3 * w.bodies.indexOf('earth'), m = 3 * w.bodies.indexOf('moon');
    w.eph.evaluate(t0, p, v);
    const [x, y, z] = [0, 1, 2].map((k) => p[m + k] - p[e + k]), [a, b, c] = [0, 1, 2].map((k) => v[m + k] - v[e + k]);
    const h = [y * c - z * b, z * a - x * c, x * b - y * a], pole = w.earthPole(t0);
    const moonInc = (Math.acos((h[0] * pole[0] + h[1] * pole[1] + h[2] * pole[2]) / Math.hypot(...h)) * 180) / Math.PI;
    return { site: l.site, moonInc, east: best(90), scan: [60, 70, 80, 90, 100, 110].map((az) => ({ az, ...best(az).min })) };
  });
  console.log(JSON.stringify(r));
  // Due east the orbit is as tilted as the site's latitude (Cape Canaveral, 28.4° geocentric); as Earth turns, its node goes
  // once round the Moon's: the planes are at best the difference of the two tilts apart, at worst their sum.
  expect(r.site).toBe('cape-canaveral');
  expect(Math.abs(r.east.min.off - Math.abs(r.moonInc - 28.4))).toBeLessThan(0.3);
  expect(Math.abs(r.east.max.off - (r.moonInc + 28.4))).toBeLessThan(0.3);
});

test('set and cleared on the map, marked there with its orbit and nodes, and still there after a reload', async ({ page }) => {
  test.setTimeout(300_000);
  await fresh(page);
  await allWindows(page, false);
  await page.evaluate(() => { const w = (window as any).sendit; w.store.set({ focus: w.bodies.indexOf('earth') }); w.camera.setDistance(1.2e9, true); w.camera.elevation = 0.9; });
  await settleCamera(page);
  const moon = page.locator(`.label .text`).filter({ hasText: /^Moon$/ });
  const mark = page.locator('.target-mark');
  await expect(mark).toBeHidden();
  await moon.click({ button: 'right' });
  const pop = page.locator('.tap-pop');
  await expect(pop).toContainText('Moon');
  await page.screenshot({ path: `${SHOTS}/2-popup.png` });
  await pop.getByRole('button', { name: 'Set as target' }).click();
  await expect(pop).toBeHidden();
  await expect(mark).toBeVisible();
  await settled(page);
  await expect(page.locator('.float-win')).toHaveCount(0); // selecting on the map opens no window
  const spot = await page.evaluate(() => (window as any).sendit.bodyDisc('moon'));
  const box = (await mark.boundingBox())!;
  expect(Math.hypot(box.x + box.width / 2 - spot.x, box.y + box.height / 2 - spot.y)).toBeLessThan(2);
  expect(await page.evaluate(() => (window as any).sendit.crossingLabel())).toBe("Moon's orbital plane");
  await page.screenshot({ path: `${SHOTS}/3-map-target.png` });
  await page.evaluate(() => (window as any).sendit.camera.setDistance(3e7, true));
  await settleCamera(page);
  await expect(page.locator('.label.pnode .text').filter({ hasText: /^(AN|DN) .* in / }).first()).toBeAttached();
  await page.screenshot({ path: `${SHOTS}/4-map-nodes.png` });

  // The Map window's plane is the Orbit window's own: the target leaves it alone and says so.
  const inc = () => page.evaluate(() => (window as any).sendit.orbit());
  expect((await inc()).plane).toBe("Earth's equator");
  await reveal(page, '.plane-sel');
  await expect(page.locator('.plane-note')).toContainText('the target, the Moon');
  await page.locator('.plane-sel').selectOption('ecliptic');
  await settled(page);
  await expect.poll(async () => (await inc()).plane).toBe('ecliptic');
  expect(await page.evaluate(() => (window as any).sendit.crossingLabel())).toBe("Moon's orbital plane");
  await page.screenshot({ path: `${SHOTS}/5-map-window.png` });
  await page.locator('.plane-sel').selectOption('equator');
  await allWindows(page, false);

  await page.reload();
  await settled(page);
  expect(await page.evaluate(() => (window as any).sendit.target().target.id)).toBe('moon');
  expect(await page.evaluate(() => location.hash)).not.toContain('target');
  await allWindows(page, false);
  await page.evaluate(() => { const w = (window as any).sendit; w.store.set({ focus: w.bodies.indexOf('moon') }); w.camera.setDistance(1.5e7, true); });
  await settleCamera(page);
  await expect(mark).toBeVisible();
  // On its disc, not its name.
  const disc = await page.evaluate(() => (window as any).sendit.bodyDisc('moon'));
  expect(disc.r).toBeGreaterThan(20);
  await page.mouse.click(disc.x, disc.y, { button: 'right' });
  await page.screenshot({ path: `${SHOTS}/6-clear.png` });
  await pop.getByRole('button', { name: 'Clear target' }).click();
  await expect(mark).toBeHidden();
  await settled(page);
  expect(await page.evaluate(() => (window as any).sendit.target())).toBeNull();
  expect(await page.evaluate(() => (window as any).sendit.crossingLabel())).toBe("Earth's equator");
});

test('Mars from low Earth orbit, Earth itself and the Sun: the reason instead of numbers without a meaning', async ({ page }) => {
  test.setTimeout(300_000);
  await fresh(page);
  await openWindow(page, 'target');
  for (const [id, text] of [['mars', /Mars orbits the Sun, and here you are around Earth/], ['earth', /You are at Earth/], ['sun', /The Sun orbits nothing/]] as const) {
    await page.locator('.target-sel').selectOption(id);
    await settled(page);
    await expect(page.locator('.target-why')).toHaveText(text);
    for (const r of ['tstart', 'tinc', 'tperiod']) await expect(row(page, r)).toBeHidden();
    await expect(row(page, 'tdist').locator('b')).toHaveText(/\d/);
    await expect(windowOf(page, 'target')).not.toContainText(/NaN|undefined|Infinity/);
    await frames(page);
    await page.screenshot({ path: `${SHOTS}/7-${id}.png` });
  }
  // Outside the flight there is nothing to compare.
  await page.evaluate(() => { const w = (window as any).sendit, t = w.store.get().plan.epoch - 3600; w.store.set({ t, paused: true, loadingTarget: t }); });
  await page.locator('.target-sel').selectOption('moon');
  await expect(row(page, 'tinc').locator('b')).toHaveText('— (no flight at the cursor)');
  await expect(row(page, 'tstart').locator('b')).toHaveText(/°$/);
});

test('the window and the AN / DN markers say the same angle: at first, after a new liftoff, another target and back, a reload, an undo', async ({ page }) => {
  test.setTimeout(300_000);
  await fresh(page);
  await allWindows(page, false);
  await openWindow(page, 'target');
  const pick = async (id: string) => { await page.locator('.target-sel').selectOption(id); await settled(page); };
  const seek = async () => {
    await page.evaluate(() => { const w = (window as any).sendit, t = w.store.get().plan.epoch + 4000; w.store.set({ t, paused: true, loadingTarget: t }); });
    await settled(page);
  };
  /** The window's angle, once the marker on the map and it are of one orbit and one plane. The Moon's plane and the orbit's own turn by about 0.05° a revolution. */
  const agreed = async (what: string): Promise<number> => {
    let launch = NaN;
    await expect(async () => {
      const [l, c] = await Promise.all(['tstart', 'tinc'].map(async (id) => Number.parseFloat((await row(page, id).locator('b').textContent())!)));
      const marks = (await page.locator('.label.pnode .text').allTextContents()).filter(Boolean);
      expect(marks.length, what).toBeGreaterThan(0);
      for (const m of marks) expect(Math.abs(Number(/^(?:AN|DN) ([\d.]+)°/.exec(m)![1]) - c), `${what}: ${m}, window ${c}°`).toBeLessThan(0.1);
      expect(Math.abs(l - c), `${what}: at launch ${l}°, at the cursor ${c}°`).toBeLessThan(0.15);
      launch = l;
    }).toPass({ timeout: 20_000 });
    return launch;
  };
  await pick('moon');
  await seek();
  const first = await agreed('first');
  await shiftLaunch(page, 6 * 3600);
  await settled(page);
  const later = await agreed('liftoff 6 h later');
  expect(Math.abs(later - first)).toBeGreaterThan(1);
  await pick('mars');
  await expect(page.locator('.label.pnode .text').filter({ hasText: /°/ })).toHaveCount(0);
  await pick('moon');
  expect(await agreed('back to the Moon')).toBe(later);
  await page.evaluate(() => (window as any).sendit.editor.undo());
  await settled(page);
  expect(await agreed('undone')).toBe(first);
  await shiftLaunch(page, 6 * 3600);
  await settled(page);
  await page.reload();
  await settled(page);
  expect(await agreed('reloaded')).toBe(later);
});
