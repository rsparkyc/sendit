/**
 * What is ahead of the time cursor (issue #203): the flight as flown behind it, the coast with no further burns, the
 * planned path and the error band around it (#165). A campaign reference (lunar flyby from Cape Canaveral, its injection
 * and trims) is opened from a share link; the map draws one band, from the first burn the cursor has not passed on,
 * over every leg after it. Moving the cursor past a burn's cutoff makes that burn history; moving it back undoes
 * that. The node editor and the gizmo show the burn's 1σ precision.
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

const ahead = (page: Page) => page.evaluate(() => { const a = (window as any).sendit.ahead(); return { k: a.k, coast: a.coast, tBurn: a.tBurn }; });
const band = (page: Page) => page.evaluate(() => { const b = (window as any).sendit.band(); return b && { k: b.k, burns: b.legs.map((l: any) => l.burn) }; });

test('the plan and its band start at the first burn ahead, and a burn the cursor passes becomes history', async ({ page }) => {
  test.setTimeout(180_000);
  const m = CAMPAIGN.find((x) => x.id === 'lunar-flyby')!;
  const plan = solutionPlan(m, 'cape-canaveral', WORLD_FINGERPRINT);
  await page.goto(`${BASE}/${planHash(m.id, plan, [])}`);
  await settled(page);
  const n = plan.burns.length;
  const from = (k: number) => Array.from({ length: n - k }, (_, i) => i + k);
  const start = (k: number) => plan.epoch + plan.burns[k].start;
  const digest = await page.evaluate(() => (window as any).sendit.store.get().replay.result.digest);
  // Cursor at the start: every burn is ahead.
  await page.evaluate((t) => (window as any).sendit.store.set({ t }), plan.epoch + 600);
  await expect.poll(() => band(page), { timeout: 60_000 }).toEqual({ k: 0, burns: from(0) });
  const a0 = await ahead(page);
  expect(a0.tBurn).toBeCloseTo(start(0), 3);
  expect(a0.coast).toBeGreaterThan(10);
  await page.screenshot({ path: 'test-results/cones/all.png' });
  // Inside the first burn: still ahead. Past its cutoff: history, and everything ahead starts at the second.
  await page.evaluate((t) => (window as any).sendit.store.set({ t }), start(0) + plan.burns[0].duration / 2);
  expect((await ahead(page)).k).toBe(0);
  await page.evaluate((t) => (window as any).sendit.store.set({ t }), start(0) + plan.burns[0].duration + 60);
  await expect.poll(() => band(page), { timeout: 60_000 }).toEqual({ k: 1, burns: from(1) });
  expect((await ahead(page)).tBurn).toBeCloseTo(start(1), 3);
  // Behind the cursor the drawn flight is the scored one, sample for sample.
  expect(await page.evaluate((t) => {
    const w = (window as any).sendit;
    const a = w.ahead().flight.samples, b = w.store.get().replay.samples;
    let i = 0;
    while (b[i] < t) { for (let j = 0; j < 8; j++) if (a[i + j] !== b[i + j]) return `differs at ${b[i]}`; i += 8; }
    return i > 0 ? 'same' : 'empty';
  }, start(1))).toBe('same');
  await page.screenshot({ path: 'test-results/cones/after-first.png' });
  // Past every burn: the scored flight itself, nothing planned and no band.
  await page.evaluate((t) => (window as any).sendit.store.set({ t }), start(n - 1) + plan.burns[n - 1].duration + 60);
  await expect.poll(() => ahead(page)).toEqual({ k: n, coast: 0, tBurn: null });
  await expect.poll(() => band(page)).toBeNull();
  expect(await page.evaluate(() => { const w = (window as any).sendit; return w.ahead().flight === w.store.get().replay; })).toBe(true);
  // Back to the start: the plan is ahead again. The scored flight never changed.
  await page.evaluate((t) => (window as any).sendit.store.set({ t }), plan.epoch + 600);
  await expect.poll(() => band(page), { timeout: 60_000 }).toEqual({ k: 0, burns: from(0) });
  expect(await page.evaluate(() => (window as any).sendit.store.get().replay.result.digest)).toBe(digest);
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
 * inertial. The band's envelope is drawn (one fill shaded per pixel and the outer rails); the screenshot is for review.
 */
test('a lunar flyby’s error band is drawn as an envelope, Moon-centered', async ({ page }) => {
  test.setTimeout(180_000);
  const m = CAMPAIGN.find((x) => x.id === 'lunar-flyby')!;
  const ref = solutionPlan(m, 'tanegashima', WORLD_FINGERPRINT);
  const plan = { ...ref, burns: ref.burns.slice(0, 1) };
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto(`${BASE}/${planHash('sandbox', plan, [])}`);
  await settled(page);
  await page.evaluate(() => {
    const w = (window as any).sendit;
    const s = w.store.get();
    w.store.set({ frame: { kind: 'inertial', center: w.bodies.indexOf('moon') }, focus: w.bodies.indexOf('moon'), t: s.plan.epoch + 600 });
  });
  await expect.poll(() => band(page), { timeout: 120_000 }).toEqual({ k: 0, burns: [0] });
  await page.evaluate(() => { const c = (window as any).sendit.camera; c.elevation = 1.3; c.setDistance(9e8, true); });
  await page.waitForTimeout(1500);
  await page.screenshot({ path: 'test-results/cones/flyby.png' });
  // A close-up of the fill's gradient, for review of its smoothness.
  await page.evaluate(() => (window as any).sendit.camera.setDistance(2.5e8, true));
  await page.waitForTimeout(1500);
  await page.screenshot({ path: 'test-results/cones/flyby-close.png' });
});
