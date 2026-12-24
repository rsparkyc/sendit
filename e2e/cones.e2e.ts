/**
 * What is ahead of now (issues #203, #205): the flight as flown behind it, the coast with no further burns, the
 * planned path and the error band around it (#165). A campaign reference (lunar flyby from Cape Canaveral, its injection
 * and trims) is opened from a share link; the map draws one band, from the first burn not yet flown on,
 * over every leg after it. Flying a burn makes it history; a rewind puts it ahead again; moving the time cursor
 * changes none of it. The node editor and the gizmo show the burn's 1σ precision.
 */
import { expect, test, type Page } from './test';
import { settled } from './flight';
import { model3Seeds } from '../src/mission/seeds';
import { planHash } from '../src/app/share';
import { CAMPAIGN } from '../src/mission/campaign';
import { WORLD_FINGERPRINT } from '../src/mission/world';
import { solutionPlan } from '../test/helpers/campaign-solutions';
test.use({ windows: ['burn'] });

const BASE = 'http://localhost:4173';

const ahead = (page: Page) => page.evaluate(() => { const a = (window as any).sendit.ahead(); return { k: a.k, coast: a.coast, tBurn: a.tBurn }; });
const band = (page: Page) => page.evaluate(() => { const b = (window as any).sendit.band(); return b && { k: b.k, burns: b.legs.map((l: any) => l.burn) }; });

test('the plan and its band start at the first burn ahead, and a burn that is flown becomes history', async ({ page }) => {
  test.setTimeout(180_000);
  const m = CAMPAIGN.find((x) => x.id === 'lunar-flyby')!;
  const plan = solutionPlan(m, 'cape-canaveral', WORLD_FINGERPRINT);
  await page.goto(`${BASE}/${planHash(m.id, plan, [])}`);
  await settled(page);
  const n = plan.burns.length;
  const from = (k: number) => Array.from({ length: n - k }, (_, i) => i + k);
  const start = (k: number) => plan.epoch + plan.burns[k].start;
  // The link is a plan of model 3: it opens as a finished flight. All flown: nothing planned, and no band.
  const done = () => page.evaluate(() => (window as any).sendit.store.get().replay.result.digest);
  const digest = await done();
  expect(await ahead(page)).toEqual({ k: n, coast: 0, tBurn: null });
  expect(await band(page)).toBeNull();
  // Rewound to the start: every burn is ahead.
  await page.evaluate(() => (window as any).sendit.rewindTo(-Infinity));
  await settled(page);
  await expect.poll(() => band(page), { timeout: 60_000 }).toEqual({ k: 0, burns: from(0) });
  const a0 = await ahead(page);
  expect(a0.tBurn).toBeCloseTo(start(0), 3);
  expect(a0.coast).toBeGreaterThan(10);
  await page.screenshot({ path: 'test-results/cones/all.png' });
  const planned = await done();
  // Moving the time cursor, even past every burn, changes nothing.
  await page.evaluate((t) => (window as any).sendit.store.set({ t }), start(n - 1) + plan.burns[n - 1].duration + 60);
  await page.waitForTimeout(300);
  expect(await ahead(page)).toEqual(a0);
  expect(await done()).toBe(planned);
  // The first burn flown: history, and everything ahead starts at the second. Its error is still open, so there is a band
  // around the coast too (burn -1, #206).
  await page.evaluate((s) => (window as any).sendit.setSeeds(s), model3Seeds(plan));
  await page.evaluate((t) => (window as any).sendit.flyTo(t), plan.burns[0].start + plan.burns[0].duration + 60);
  await settled(page);
  await expect.poll(() => band(page), { timeout: 60_000 }).toEqual({ k: 1, burns: [-1, ...from(1)] });
  expect((await ahead(page)).tBurn).toBeCloseTo(start(1), 3);
  await page.screenshot({ path: 'test-results/cones/after-first.png' });
  // Every burn flown, with the errors the reference was solved with: the finished flight the link opened as.
  await page.evaluate(() => (window as any).sendit.flyTo(Infinity));
  await settled(page);
  await expect.poll(() => ahead(page)).toEqual({ k: n, coast: 0, tBurn: null });
  await expect.poll(() => band(page)).toBeNull();
  expect(await done()).toBe(digest);
  // Rewound again: the same plan is ahead.
  await page.evaluate(() => (window as any).sendit.rewindTo(-Infinity));
  await settled(page);
  await expect.poll(() => band(page), { timeout: 60_000 }).toEqual({ k: 0, burns: from(0) });
  expect(await done()).toBe(planned);
  // The selected burn shows its 1σ precision in the editor and on the gizmo. The gizmo sits on the node's marker
  // and is hidden while that marker is behind a body (from this view the injection's marker is behind Earth), so
  // select the first burn whose marker is in view.
  const shown = await page.evaluate((k) => {
    for (let i = 0; i < k; i++) { const a = (window as any).sendit.labelAt(`node:${i}`); if (a && !a.occluded) return i; }
    return -1;
  }, n);
  expect(shown, 'a burn marker in view').toBeGreaterThanOrEqual(0);
  await page.evaluate((i) => (window as any).sendit.store.set({ selectedNode: i }), shown);
  await expect(page.locator('.node-detail > .ui-fold > summary')).toContainText(/±[0-9.]+ m\/s/);
  await page.locator('.node-detail > .ui-fold > summary').click();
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
  await page.evaluate(() => (window as any).sendit.rewindTo(-Infinity)); // an old link opens as a finished flight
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
