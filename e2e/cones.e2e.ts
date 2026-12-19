/**
 * Burn execution errors (issue #165): the map's uncertainty cones. A campaign reference (lunar flyby from Cape
 * Canaveral, its injection and trims) is opened from a share link; after the replay, the worker sends a cone per
 * burn (CONE_SAMPLES flights each), and the map draws the cones of the burns the time cursor has not passed.
 * Moving the cursor past a burn's cutoff removes that burn's cone; moving it back shows it again. The node
 * editor and the gizmo show the burn's 1σ precision.
 */
import { expect, test, type Page } from './test';
import { planHash } from '../src/app/share';
import { CAMPAIGN } from '../src/mission/campaign';
import { WORLD_FINGERPRINT } from '../src/mission/world';
import { solutionPlan } from '../test/helpers/campaign-solutions';

const BASE = 'http://localhost:4173';

async function settled(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const s = (window as any).sendit?.store.get();
    return s && s.replay && s.replay.plan === s.plan && s.replayStatus === 'idle' && s.replay.preview === null && s.loadingTarget === null;
  }, null, { timeout: 120_000 });
}

test('cones are drawn per burn and collapse when the cursor passes the burn', async ({ page }) => {
  test.setTimeout(180_000);
  const m = CAMPAIGN.find((x) => x.id === 'lunar-flyby')!;
  const plan = solutionPlan(m, 'cape-canaveral', WORLD_FINGERPRINT);
  await page.goto(`${BASE}/${planHash(m.id, plan, [])}`);
  await settled(page);
  const n = plan.burns.length;
  // Every burn's cone arrives (8 sampled flights each).
  await page.waitForFunction((k) => (window as any).sendit.cones().size === k, n, { timeout: 120_000 });
  const sizes = await page.evaluate(() => [...(window as any).sendit.cones().values()].map((x: Float64Array[]) => x.length));
  expect(sizes.every((x: number) => x >= 6)).toBe(true);
  // Cursor at the start: every cone is drawn.
  await page.evaluate(() => { const s = (window as any).sendit.store; s.set({ t: s.get().plan.epoch + 600 }); });
  await expect.poll(() => page.evaluate(() => (window as any).sendit.conesShown().length)).toBe(n);
  await page.screenshot({ path: 'test-results/cones/all.png' });
  // Past the first burn's cutoff: its cone is gone, the later ones stay.
  const b0end = plan.epoch + plan.burns[0].start + plan.burns[0].duration;
  await page.evaluate((t) => (window as any).sendit.store.set({ t: t + 60 }), b0end);
  await expect.poll(() => page.evaluate(() => (window as any).sendit.conesShown())).toEqual(Array.from({ length: n - 1 }, (_, i) => i + 1));
  await page.screenshot({ path: 'test-results/cones/after-first.png' });
  // Back before it: drawn again.
  await page.evaluate((t) => (window as any).sendit.store.set({ t: t - 3600 }), b0end);
  await expect.poll(() => page.evaluate(() => (window as any).sendit.conesShown().length)).toBe(n);
  // The selected burn shows its 1σ precision in the editor and on the gizmo. The gizmo sits on the node's marker
  // and is hidden while that marker is behind a body (from this view the injection's marker is behind Earth), so
  // select the first burn whose marker is in view.
  const shown = await page.evaluate((k) => {
    for (let i = 0; i < k; i++) { const a = (window as any).sendit.labelAt(`node:${i}`); if (a && !a.occluded) return i; }
    return -1;
  }, n);
  expect(shown, 'a burn marker in view').toBeGreaterThanOrEqual(0);
  await page.evaluate((i) => (window as any).sendit.store.set({ selectedNode: i }), shown);
  await expect(page.getByText('Execution error (1σ)')).toBeVisible();
  await expect(page.getByTestId('gizmo-precision')).toBeVisible();
  await expect(page.getByTestId('gizmo-precision')).toHaveText(/^±[0-9.]+ m\/s 1σ$/);
});

/**
 * Issue #179: a sandbox lunar flyby (the Tanegashima reference's injection alone, no trims), viewed Moon-centered
 * inertial. The cone's envelope is drawn (one fill shaded per pixel and the outer rails); the screenshot is for review.
 */
test('a lunar flyby cone is drawn as an envelope, Moon-centered', async ({ page }) => {
  test.setTimeout(180_000);
  const m = CAMPAIGN.find((x) => x.id === 'lunar-flyby')!;
  const ref = solutionPlan(m, 'tanegashima', WORLD_FINGERPRINT);
  const plan = { ...ref, burns: ref.burns.slice(0, 1) };
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto(`${BASE}/${planHash('sandbox', plan, [])}`);
  await settled(page);
  await page.waitForFunction(() => (window as any).sendit.cones().size === 1, null, { timeout: 120_000 });
  await page.evaluate(() => {
    const w = (window as any).sendit;
    const s = w.store.get();
    w.store.set({ frame: { kind: 'inertial', center: w.bodies.indexOf('moon') }, focus: w.bodies.indexOf('moon'), t: s.plan.epoch + 600 });
  });
  await expect.poll(() => page.evaluate(() => (window as any).sendit.conesShown().length), { timeout: 60_000 }).toBe(1);
  await page.evaluate(() => { const c = (window as any).sendit.camera; c.elevation = 1.3; c.setDistance(9e8, true); });
  await page.waitForTimeout(1500);
  await page.screenshot({ path: 'test-results/cones/flyby.png' });
  // A close-up of the fill's gradient, for review of its smoothness.
  await page.evaluate(() => (window as any).sendit.camera.setDistance(2.5e8, true));
  await page.waitForTimeout(1500);
  await page.screenshot({ path: 'test-results/cones/flyby-close.png' });
});
