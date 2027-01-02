/**
 * Sun-centered inertial view of "Jupiter to Saturn" before any burn: every planet's orbit
 * line is one closed ellipse (no partial arc, no chord across a coverage gap), at desktop
 * and phone widths (Chromium).
 */
import { expect, test, type Page } from './test';
import { openWindow, unfold, windowOf } from './windows';

const BASE = 'http://localhost:4173';
const SHOTS = process.env.ORBIT_PATH_SHOTS ?? 'test-results/orbit-paths';

test.skip(({ browserName }) => browserName !== 'chromium', 'rendering checks run in Chromium');
test.use({ drawing: 'full' }); // (how it looks is the subject)

async function openJupiterSaturn(page: Page): Promise<void> {
  await page.goto(`${BASE}/#frame=in:sun&focus=sun&dist=2.2e12`);
  await page.waitForFunction(() => (window as any).sendit?.metrics.frameIntervalMs > 0, null, { timeout: 120_000 });
  const select = page.locator('select.mission-select');
  await openWindow(page, 'mission');
  await select.selectOption('jupiter-saturn');
  await page.evaluate(() => {
    const s = (window as any).sendit;
    s.store.set({ frame: { kind: 'inertial', center: 0 } });
  });
  await page.waitForFunction(() => (window as any).sendit.store.get().loadingTarget === null, null, { timeout: 120_000 });
  await page.waitForTimeout(3000);
}

/** Per planet: number of drawn segments, vertices, and the gap between the line's two ends relative to its size. */
async function orbitLines(page: Page): Promise<Record<string, { segs: number; verts: number; endGap: number; maxStep: number }>> {
  return page.evaluate(() => {
    const s = (window as any).sendit;
    const out: Record<string, { segs: number; verts: number; endGap: number; maxStep: number }> = {};
    (s.scene.paths as any[]).forEach((line: any, i: number) => {
      const segs = line.segs as { anchor: Float64Array; line: any }[];
      if (!segs.length) return;
      const pts: number[][] = [];
      for (const sg of segs) {
        const v = sg.line.geometry.getAttribute('position').array as Float32Array;
        for (let k = 0; k < v.length; k += 3) pts.push([sg.anchor[0] / 1e3 + v[k], sg.anchor[1] / 1e3 + v[k + 1], sg.anchor[2] / 1e3 + v[k + 2]]);
      }
      const d = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
      let size = 0, maxStep = 0;
      for (let k = 1; k < pts.length; k++) maxStep = Math.max(maxStep, d(pts[k], pts[k - 1]));
      for (const p of pts) size = Math.max(size, Math.hypot(p[0], p[1], p[2]));
      out[`body ${i}`] = { segs: segs.length, verts: pts.length, endGap: d(pts[0], pts[pts.length - 1]) / size, maxStep: maxStep / size };
    });
    return out;
  });
}

for (const [label, w, h] of [['desktop', 1280, 800], ['phone', 360, 740]] as const) {
  test(`outer planet orbits are closed ellipses about the Sun (${label})`, async ({ page }) => {
    test.skip(label === 'phone', 'mobile support dropped');
    await page.setViewportSize({ width: w, height: h });
    await openJupiterSaturn(page);
    // (Drawn over several frames, as the planets' positions arrive.)
    await expect.poll(async () => Object.values(await orbitLines(page)).filter((l) => l.verts >= 361).length).toBeGreaterThanOrEqual(2);
    const lines = await orbitLines(page);
    await page.screenshot({ path: `${SHOTS}/jupiter-saturn-${label}.png` });
    const all = Object.values(lines);
    expect(all.length).toBeGreaterThanOrEqual(2);
    for (const [k, l] of Object.entries(lines)) {
      // Full period sampled (361 samples, shared segment endpoints add a few), ends meeting (span is 1.02 periods).
      expect(l.verts, `${k} vertices`).toBeGreaterThanOrEqual(361);
      expect(l.endGap, `${k} ends meet`).toBeLessThan(0.2);
      // No chord: every step is a small fraction of the orbit's size.
      expect(l.maxStep, `${k} longest step`).toBeLessThan(0.05);
    }
  });
}

test('each body has a choice of Auto, Show and Hide: it does what it says, is kept over a reload, and works from the keyboard', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const ready = () => page.waitForFunction(() => { const s = (window as any).sendit?.store.get(); return s?.replay && s.replayStatus === 'idle' && s.loadingTarget === null; }, null, { timeout: 120_000 });
  await page.goto(`${BASE}/`);
  await ready();
  const map = await openWindow(page, 'map');
  await unfold(map, 'Orbit lines');
  for (const part of ['Around the Sun', 'Around Earth']) await map.locator('summary', { hasText: part }).click();
  const choice = (name: string) => windowOf(page, 'map').getByRole('combobox', { name: `${name}'s orbit line`, exact: true });
  const state = (name: string) => windowOf(page, 'map').locator('.path-row', { has: page.getByRole('combobox', { name: `${name}'s orbit line`, exact: true }) }).locator('.path-state');
  const kept = () => page.evaluate(() => JSON.parse(localStorage.getItem('sendit.view.v1') ?? '{}').pathModes ?? {});
  const drawn = (id: string) => page.evaluate((b) => { const w = (window as any).sendit; return (w.scene.paths[w.bodies.indexOf(b)].segs.length > 0) as boolean; }, id);
  const summary = map.locator('details.path-lines > summary');

  await expect(choice('Mars')).toHaveValue('auto');
  await expect(state('Mars')).toHaveText('· hidden');
  await expect(state('Moon')).toHaveText('· shown');
  // A body's name and its state are beside each other, on one line.
  const lines = await map.locator('.path-row:visible > .path-name').evaluateAll((es) => es.map((e) => ({
    text: e.textContent, lines: e.getBoundingClientRect().height / parseFloat(getComputedStyle(e).lineHeight),
  })));
  expect(lines.length).toBeGreaterThan(8);
  expect(lines.filter((l) => !(l.lines < 1.5)), 'rows of more than one line').toEqual([]);
  await expect.poll(() => drawn('mars')).toBe(false);
  await expect.poll(() => drawn('moon')).toBe(true);
  await choice('Mars').selectOption({ label: 'Show' });
  await choice('Moon').selectOption({ label: 'Hide' });
  const changed = async () => {
    await expect(choice('Mars')).toHaveValue('show');
    await expect(choice('Moon')).toHaveValue('hide');
    await expect(choice('Venus')).toHaveValue('auto');
    await expect(state('Mars')).toHaveText('');
    await expect(summary).toContainText('2 set by hand');
    await expect.poll(() => drawn('mars')).toBe(true);
    await expect.poll(() => drawn('moon')).toBe(false);
    expect(await kept()).toEqual({ mars: 'show', moon: 'hide' });
  };
  await changed();
  await page.reload();
  await ready();
  await changed();

  // Back to Auto, from the keyboard: nothing of it is kept.
  await choice('Mars').focus();
  await page.keyboard.type('Auto');
  await page.keyboard.press('Enter');
  await expect(choice('Mars')).toHaveValue('auto');
  await expect(state('Mars')).toHaveText('· hidden');
  await expect.poll(() => drawn('mars')).toBe(false);
  expect(await kept()).toEqual({ moon: 'hide' });
  await choice('Mars').selectOption('show');
  await map.getByRole('button', { name: 'All to Auto' }).click();
  await expect(choice('Moon')).toHaveValue('auto');
  await expect(summary).not.toContainText('set by hand');
  expect(await kept()).toEqual({});
});
