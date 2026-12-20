/**
 * The running clock (issue #205): playing moves now and stops at every ignition; firing draws the burn's seed;
 * scrubbing moves only the time cursor; the past is locked; rewinding discards seeds; a reload in mid-flight (from
 * the save or the share link) is the same flight; undo never brings a seed back; a mission is complete only when flown.
 * Seeds are injected (window.sendit.setSeeds), never random.
 */
import { expect, test, type Page } from './test';
import { flight, flyReference, settled } from './flight';
import { planHash } from '../src/app/share';
import { CAMPAIGN } from '../src/mission/campaign';
import { carryOver } from '../src/mission/seeds';
import { WORLD_FINGERPRINT } from '../src/mission/world';
import { solutionPlan } from '../test/helpers/campaign-solutions';

const BASE = 'http://localhost:4173';
const SHOTS = 'test-results/clock';
test.skip(({ browserName }) => browserName !== 'chromium', 'runs in Chromium');
test.use({ viewport: { width: 1440, height: 900 } });

const [A, B, C, D] = ['1111111111111111', '2222222222222222', '3333333333333333', '4444444444444444'];

/** A sandbox flight from a fresh parking orbit with two burns ahead. */
async function twoBurns(page: Page): Promise<{ start: number; duration: number }[]> {
  page.on('dialog', (d) => void d.accept());
  await page.goto(`${BASE}/`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`${BASE}/`);
  await settled(page);
  await page.evaluate(() => (window as any).sendit.editor.selectMission('sandbox'));
  await settled(page);
  await page.evaluate(() => {
    const e = (window as any).sendit.editor;
    e.addNode(6000, { kind: 'orbital', body: 'earth' }, [800, 0, 0]);
    e.addNode(16000, { kind: 'orbital', body: 'earth' }, [300, 0, 0]);
    (window as any).sendit.store.set({ selectedNode: null });
  });
  await settled(page);
  return page.evaluate(() => (window as any).sendit.store.get().plan.burns.map((b: any) => ({ start: b.start, duration: b.duration })));
}
const digest = (page: Page) => page.evaluate(() => (window as any).sendit.store.get().replay.result.digest as string);
const scrub = async (page: Page, met: number) => {
  await page.evaluate((t) => { const s = (window as any).sendit.store; const x = s.get().plan.epoch + t; s.set({ t: x, loadingTarget: x }); }, met);
  await settled(page);
};
const warp = (page: Page, i: number) => page.evaluate((k) => (window as any).sendit.store.set({ warpIndex: k }), i);
/** Press play and wait for the clock to stop by itself. */
async function play(page: Page): Promise<void> {
  await page.locator('canvas').first().focus().catch(() => {});
  await page.evaluate(() => (window as any).sendit.togglePlay());
  await page.waitForFunction(() => (window as any).sendit.store.get().paused, null, { timeout: 60_000 });
  await settled(page);
}

test('play stops at each ignition and firing draws the seed; scrubbing changes nothing; a rewind means a new error', async ({ page }) => {
  test.setTimeout(240_000);
  const burns = await twoBurns(page);
  await page.evaluate((s) => (window as any).sendit.setSeeds(s), [A, B, C, D]);
  expect((await flight(page)).now).toBeNull();
  const planned = await digest(page);
  await expect(page.locator('.cb-due')).toHaveText('Not started: play to fly.');

  // Scrub past both burns: the flight has not begun, nothing is drawn, nothing is flown.
  await scrub(page, 30_000);
  expect(await flight(page)).toEqual({ now: null, seeds: [null, null], cursor: 30_000 });
  expect(await digest(page)).toBe(planned);
  await expect(page.locator('.cb-where')).toHaveText(/^Looking 8 h \d\d m ahead of now$/);

  // Play (Space): from now, not from the cursor; the clock stops exactly at the first ignition, unfired.
  await warp(page, 4);
  await page.locator('body').press('Space');
  await page.waitForFunction((t) => (window as any).sendit.store.get().now === t, burns[0].start, { timeout: 60_000 });
  await expect.poll(() => flight(page)).toEqual({ now: burns[0].start, seeds: [null, null], cursor: expect.closeTo(burns[0].start, 3) });
  await expect(page.locator('.cb-due')).toHaveText('Burn 1 is due.');
  expect(await digest(page)).toBe(planned);
  await page.screenshot({ path: `${SHOTS}/1-due.png` });

  // Fire: the seed is drawn now, and the flight is no longer the planned one.
  await page.locator('.cb-fire').click();
  await page.waitForFunction(() => { const s = (window as any).sendit.store.get(); return s.paused && s.now > s.plan.burns[0].start; }, null, { timeout: 60_000 });
  await settled(page);
  expect(await flight(page)).toMatchObject({ now: burns[1].start, seeds: [A, null] });
  const one = await digest(page);
  expect(one).not.toBe(planned);
  await page.screenshot({ path: `${SHOTS}/2-second-due.png` });

  // Rewind before burn 1 from the clock bar: the seed is gone; flown again it has another, and another error.
  await scrub(page, 3000);
  await page.locator('.cb-rewind').click();
  await settled(page);
  expect(await flight(page)).toMatchObject({ now: 3000, seeds: [null, null] });
  expect(await digest(page)).toBe(planned);
  expect(await page.evaluate(() => (window as any).sendit.editor.history.canUndo)).toBe(false);
  await page.evaluate(() => { const e = (window as any).sendit.editor; e.undo(); e.redo(); });
  expect((await flight(page)).seeds).toEqual([null, null]);
  await play(page);
  await play(page);
  expect(await flight(page)).toMatchObject({ now: burns[1].start, seeds: [B, null] });
  const again = await digest(page);
  expect([planned, one]).not.toContain(again);

  // Fly burn 2, then rewind to between the burns: burn 1 keeps its seed, burn 2 gets a new one.
  await page.evaluate((t) => (window as any).sendit.flyTo(t), burns[1].start + 4000);
  await settled(page);
  expect((await flight(page)).seeds).toEqual([B, C]);
  await page.evaluate((t) => (window as any).sendit.rewindTo(t), burns[1].start + burns[1].duration / 2);
  await settled(page);
  expect(await flight(page)).toMatchObject({ now: burns[1].start, seeds: [B, null] });
  expect(await digest(page)).toBe(again);
  await page.evaluate((t) => (window as any).sendit.flyTo(t), burns[1].start + 4000);
  await settled(page);
  expect((await flight(page)).seeds).toEqual([B, D]);
});

test('a reload in mid-flight, from the save or the share link, is the same flight', async ({ page }) => {
  test.setTimeout(240_000);
  const burns = await twoBurns(page);
  await page.evaluate((s) => (window as any).sendit.setSeeds(s), [A]);
  await page.evaluate((t) => (window as any).sendit.flyTo(t), burns[0].start + burns[0].duration + 1234.5);
  await settled(page);
  const was = { f: await flight(page), d: await digest(page) };
  expect(was.f.seeds).toEqual([A, null]);
  // What the share button copies (main.ts): the plan with its clock and seeds.
  const s = await page.evaluate(() => { const x = (window as any).sendit.store.get(); return { plan: { ...x.plan, now: x.now }, names: x.nodeNames, missionId: x.missionId }; });
  const link = `${BASE}/${planHash(s.missionId, s.plan, s.names)}`;
  await page.reload();
  await settled(page);
  expect(await flight(page)).toEqual({ ...was.f, cursor: expect.closeTo(was.f.cursor, 2) }); // the view keeps the cursor to 1 ms
  expect(await digest(page)).toBe(was.d);
  expect(await page.evaluate(() => (window as any).sendit.store.get().paused)).toBe(true);
  await page.evaluate(() => localStorage.clear());
  await page.goto('about:blank');
  await page.goto(link);
  await settled(page);
  expect(await flight(page)).toEqual({ ...was.f, cursor: expect.closeTo(was.f.cursor, 2) }); // the view keeps the cursor to 1 ms
  expect(await digest(page)).toBe(was.d);
});

test('the past is locked: a flown burn has no controls, the launch and vehicle are fixed, and new burns go ahead of now', async ({ page }) => {
  test.setTimeout(240_000);
  const burns = await twoBurns(page);
  await page.getByRole('tab', { name: 'Nodes' }).first().click();
  await expect(page.locator('.node-row')).toHaveCount(2);
  await expect(page.locator('.node-row').filter({ hasText: 'actual' })).toHaveCount(0);
  await page.evaluate((s) => (window as any).sendit.setSeeds(s), [A]);
  await page.evaluate((t) => (window as any).sendit.flyTo(t), burns[0].start + burns[0].duration + 1000);
  await settled(page);
  // The burn flown shows the delta-v it gave, as far as tracking knows it (#206); the one ahead does not.
  await expect(page.locator('.node-row').nth(0)).toContainText('estimated');
  await expect(page.locator('.node-row').nth(1)).toContainText('planned');
  await expect(page.locator('.node-row').filter({ hasText: 'actual' })).toHaveCount(0);
  const before = await page.evaluate(() => JSON.stringify((window as any).sendit.store.get().plan.burns));
  await page.evaluate(() => { const e = (window as any).sendit.editor; e.updateNode(0, { dv: [1, 2, 3] }); e.nudgeTime(0, 60); e.removeNode(0); e.disableNode(0); e.addNode(100, { kind: 'orbital', body: 'earth' }); });
  expect(await page.evaluate(() => JSON.stringify((window as any).sendit.store.get().plan.burns))).toBe(before);
  // The gizmo is not offered on the flown burn; its delta-v fields cannot be used.
  await page.evaluate(() => (window as any).sendit.store.set({ selectedNode: 0 }));
  await expect(page.locator('input[title="Prograde delta-v, m/s"]').first()).toBeDisabled().catch(async () => {
    expect(await page.locator('input[title="Prograde delta-v, m/s"]').first().evaluate((e) => !!e.closest('[inert]'))).toBe(true);
  });
  await page.screenshot({ path: `${SHOTS}/3-locked.png` });
});

test('"Mission complete" only once it has been flown; before that it is a projection, and cannot be submitted', async ({ page }) => {
  test.setTimeout(240_000);
  const m = CAMPAIGN.find((x) => x.id === 'plane-change')!;
  const { now: _now, ...flown } = carryOver(solutionPlan(m, 'cape-canaveral', WORLD_FINGERPRINT));
  await page.goto(`${BASE}/${planHash(m.id, { ...flown, burns: flown.burns.map(({ seed: _s, ...b }) => b) }, [])}`);
  await settled(page);
  const chip = page.locator('.chip').first();
  await expect(chip).toContainText('Projected');
  await expect(page.getByText('Mission complete')).toHaveCount(0);
  await flyReference(page);
  await expect(chip).toContainText('Mission complete');
  // Back before the last burn: not complete again.
  await page.evaluate(() => { const w = (window as any).sendit; const b = w.store.get().plan.burns; w.rewindTo(b[b.length - 1].start); });
  await settled(page);
  await expect(chip).not.toContainText('Mission complete');
});

test('a link of the version before opens as a finished flight, with its errors kept', async ({ page }) => {
  test.setTimeout(240_000);
  const m = CAMPAIGN.find((x) => x.id === 'plane-change')!;
  const old = solutionPlan(m, 'cape-canaveral', WORLD_FINGERPRINT);
  expect(old.model).toBe(3);
  await page.goto(`${BASE}/${planHash(m.id, old, [])}`);
  await settled(page);
  const f = await flight(page);
  expect(f.now).toBe(old.duration);
  expect(f.seeds).toEqual(carryOver(old).burns.map((b) => b.seed));
  await expect(page.locator('.chip').first()).toContainText('Mission complete');
  await expect(page.getByText(/before flights ran on a clock/).first()).toBeVisible();
  await page.getByRole('button', { name: 'Rewind to the start' }).click();
  await settled(page);
  expect(await flight(page)).toMatchObject({ now: null, seeds: old.burns.map(() => null) });
});
