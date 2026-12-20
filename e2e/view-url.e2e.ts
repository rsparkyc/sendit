/**
 * View state in the URL (`&v=`, view-hash.ts): the address bar follows the camera, time cursor, focus, frame
 * and selection, and opening that URL in a fresh page reproduces the same view.
 */
import { expect, test, type Page } from './test';
import { planHash } from '../src/app/share';
import { CAMPAIGN } from '../src/mission/campaign';
import { WORLD_FINGERPRINT } from '../src/mission/world';
import { flownSolution, solutionPlan } from '../test/helpers/campaign-solutions';

const BASE = 'http://localhost:4173';

async function ready(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const s = (window as any).sendit?.store.get();
    return s && s.replay && s.replay.plan === s.plan && s.replayStatus === 'idle' && s.loadingTarget === null;
  }, null, { timeout: 120_000 });
}

function viewOf(page: Page) {
  return page.evaluate(() => {
    const w = (window as any).sendit;
    const s = w.store.get();
    return { t: s.t, focus: s.focus, frame: w.frameKey(), paused: s.paused, warp: s.warpIndex, node: s.selectedNode, az: w.camera.azimuth, el: w.camera.elevation, dist: w.camera.targetDistance };
  });
}

test('the URL captures the view and a fresh page restores it', async ({ page, browser }) => {
  test.setTimeout(180_000);
  const m = CAMPAIGN.find((x) => x.id === 'lunar-flyby')!;
  const plan = flownSolution(m, 'cape-canaveral', WORLD_FINGERPRINT);
  const h = planHash(m.id, plan, [])!;
  await page.goto(`${BASE}/${h}`);
  await ready(page);
  const moon = await page.evaluate(() => (window as any).sendit.bodies.indexOf('moon'));
  await page.evaluate((moon) => {
    const w = (window as any).sendit;
    const s = w.store.get();
    w.store.set({ t: s.plan.epoch + 2 * 86400 + 0.5, paused: true, loadingTarget: s.plan.epoch + 2 * 86400 + 0.5, focus: moon, warpIndex: 6, selectedNode: 1 });
    w.camera.azimuth = 2.1;
    w.camera.elevation = -0.3;
    w.camera.setDistance(2.5e7);
  }, moon);
  await ready(page);
  // The address bar picks the view up once it holds still; the plan part is unchanged.
  await expect.poll(() => page.evaluate(() => location.hash), { timeout: 10_000 }).toMatch(/&v=1~moon~/);
  const url = await page.evaluate(() => location.href);
  expect(url).toContain(h + '&v=');
  const before = await viewOf(page);

  const fresh = await browser.newPage();
  await fresh.goto(url);
  await ready(fresh);
  const after = await viewOf(fresh);
  expect(after.focus).toBe(before.focus);
  expect(after.frame).toBe(before.frame);
  expect(after.paused).toBe(true);
  expect(after.warp).toBe(6);
  expect(after.node).toBe(1);
  expect(after.t).toBeCloseTo(before.t, 2);
  expect(after.az).toBeCloseTo(before.az, 3);
  expect(after.el).toBeCloseTo(before.el, 3);
  expect(after.dist / before.dist).toBeCloseTo(1, 3);
  await fresh.close();
});

test('a malformed v is ignored', async ({ page }) => {
  test.setTimeout(120_000);
  const m = CAMPAIGN.find((x) => x.id === 'lunar-flyby')!;
  const plan = solutionPlan(m, 'cape-canaveral', WORLD_FINGERPRINT);
  await page.goto(`${BASE}/${planHash(m.id, plan, [])}&v=9~garbage`);
  await ready(page);
  const s = await page.evaluate(() => { const s = (window as any).sendit.store.get(); return { burns: s.plan.burns.length, node: s.selectedNode }; });
  expect(s.burns).toBe(plan.burns.length);
  expect(s.node).toBeNull();
});
