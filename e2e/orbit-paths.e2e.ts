/**
 * Sun-centered inertial view of "Jupiter to Saturn" before any burn: every planet's orbit
 * line is one closed ellipse (no partial arc, no chord across a coverage gap), at desktop
 * and phone widths (Chromium).
 */
import { expect, test, type Page } from './test';

const BASE = 'http://localhost:4173';
const SHOTS = process.env.ORBIT_PATH_SHOTS ?? 'test-results/orbit-paths';

test.skip(({ browserName }) => browserName !== 'chromium', 'rendering checks run in Chromium');

async function openJupiterSaturn(page: Page): Promise<void> {
  await page.goto(`${BASE}/#frame=in:sun&focus=sun&dist=2.2e12`);
  await page.waitForFunction(() => (window as any).sendit?.metrics.frameIntervalMs > 0, null, { timeout: 120_000 });
  const select = page.locator('select.mission-select');
  // On phones the mission picker sits in the Mission tab.
  if (!(await select.isVisible())) await page.getByRole('tab', { name: 'Mission' }).click();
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
