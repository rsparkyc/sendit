// Capture at a planet by flybys of its moons (moon-editor.ts, #310): picked by hand from the map and the list, taken back, kept over
// a reload, flown into the plan as one line of burns, undone. The flight that arrives is a saved one (Earth, Venus, Earth, Earth, Jupiter).
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from './test';

const BASE = 'http://localhost:4173';
const PLAN = JSON.parse(readFileSync(new URL('./fixtures/jupiter-arrival.json', import.meta.url), 'utf8')) as unknown;

/**
 * The map draws nothing in 3D here: its labels, dots and marks are elements of the page, and those are what these specs look at. With this
 * flight a frame takes three times what it does on the first page, which a CI runner, drawing in software, does not keep up with even
 * at rest: each click then took ten seconds or more.
 */
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const id = setInterval(() => {
      const scene = (window as any).sendit?.scene?.scene;
      if (scene) { scene.visible = false; clearInterval(id); }
    }, 20);
  });
});

async function settled(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const s = (window as any).sendit?.store.get();
    return s && s.replay && s.replay.plan === s.plan && s.replayStatus === 'idle' && s.replay.preview === null;
  }, null, { timeout: 120_000 });
}

async function openTour(page: Page): Promise<void> {
  await page.evaluate(() => (window as any).sendit.planner.open('chain'));
  await page.locator('.planner').evaluate((e) => { Object.assign(e.style, { left: '8px', top: '40px', width: '1000px', height: '800px' }); });
  await page.locator('.planner .pl-tour-offer button').click();
  await expect(page.locator('.pl-moons')).toBeVisible();
}

/** Nothing is being searched, flown or looked up. */
const idle = (page: Page) => page.waitForFunction(() => {
  const u = (window as any).sendit.planner.moonUi;
  return !u.working && !u.hand?.loading;
}, null, { timeout: 150_000 });

test('a tour of moons by hand: picked on the map and in the list, taken back, and kept over a reload', async ({ page }) => {
  test.setTimeout(300_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.setViewportSize({ width: 1440, height: 950 });
  await page.goto(`${BASE}/`);
  await settled(page);
  await page.evaluate((p) => (window as any).sendit.editor.load('sandbox', p), PLAN);
  await settled(page);
  await openTour(page);
  const tour = page.locator('.pl-moons');
  const rows = tour.locator('.pl-tour-row[data-stop]');
  const next = tour.locator('.pl-next button');

  // Every moon that can come first is there at once, on the map and in the list, with a picture of what is pointed at.
  await tour.getByRole('button', { name: 'Build by hand' }).click();
  await expect(next.first()).toBeVisible({ timeout: 150_000 });
  expect(new Set(await next.locator('span:nth-child(2)').allTextContents()).size).toBeGreaterThan(2);
  await expect(tour.locator('circle.pl-next-dot').first()).toBeVisible();
  await tour.locator('.pl-next button:not(.dead)').first().click();
  await idle(page);
  await expect(rows).toHaveCount(2); // the capture and the first pass
  await next.nth(1).hover();
  await expect(tour.locator('.pl-tour-close svg')).toBeVisible();

  // The next one from the map, then back.
  const dot = (await tour.locator('circle.pl-next-dot[data-next="0"]').boundingBox())!;
  await page.mouse.click(dot.x + dot.width / 2, dot.y + dot.height / 2);
  await expect(rows).toHaveCount(3);
  await idle(page);
  await tour.getByRole('button', { name: 'Take back the last pass' }).click();
  await expect(rows).toHaveCount(2);
  await idle(page);

  // Kept as it is over a reload, though nothing of it is in the plan yet.
  const moon = await rows.nth(1).innerText();
  await page.reload();
  await settled(page);
  await openTour(page);
  await expect(rows).toHaveCount(2);
  expect(await rows.nth(1).innerText()).toBe(moon);
  await idle(page);
  await tour.locator('.pl-next button:not(.dead)').first().click();
  await expect(rows).toHaveCount(3);
  await idle(page);
  expect(errors).toEqual([]);
});

test('a tour of moons by hand, flown into the plan: one line of burns, there after a reload', async ({ page }) => {
  test.setTimeout(300_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.setViewportSize({ width: 1440, height: 950 });
  await page.goto(`${BASE}/`);
  await settled(page);
  await page.evaluate((p) => (window as any).sendit.editor.load('sandbox', p), PLAN);
  await settled(page);
  const before = await page.evaluate(() => (window as any).sendit.store.get().plan.burns.length as number);
  await openTour(page);
  const tour = page.locator('.pl-moons');
  const rows = tour.locator('.pl-tour-row[data-stop]');
  await tour.getByRole('button', { name: 'Build by hand' }).click();
  await expect(tour.locator('.pl-next button').first()).toBeVisible({ timeout: 150_000 });
  for (const n of [2, 3]) {
    await idle(page);
    await tour.locator('.pl-next button:not(.dead)').first().click();
    await expect(rows).toHaveCount(n);
  }
  await idle(page);

  // Flown: in the plan, and said to be only a part of the way.
  await tour.getByRole('button', { name: 'Fly these passes' }).click();
  await idle(page);
  await expect(tour.locator('.pl-apply-out')).toContainText('In the plan', { timeout: 150_000 });
  await settled(page);
  await expect(tour.locator('.pl-chain-sum')).toContainText(/not at the goal yet|but it runs into/);
  await expect(tour.getByRole('button', { name: 'Fly this tour' })).toBeHidden();
  const flown = await page.evaluate(() => (window as any).sendit.store.get().plan.burns.length as number);
  expect(flown).toBeGreaterThan(before);
  // It is the flight as planned from now on (#351): every pass of it is one the flight makes.
  await page.waitForFunction(() => (window as any).sendit.store.get().plannedState === 'ready', null, { timeout: 60_000 });
  const passes = await page.evaluate(() => {
    const w = (window as any).sendit, s = w.store.get();
    const off = (z: { body: string; t: number }) => Math.min(...w.pairs().filter((p: any) => p.now && p.planned.body === z.body).map((p: any) => Math.max(Math.abs(p.planned.t - z.t), Math.abs(p.now.t - z.t))));
    return s.tour.flown.stops.filter((z: any) => z.kind === 'pass').map(off) as number[];
  });
  expect(passes).toHaveLength(2);
  expect(Math.max(...passes)).toBeLessThan(600);

  // One line in the burn list, which opens to its stops; still there after a reload.
  await page.reload();
  await settled(page);
  await page.evaluate(() => (window as any).sendit.planner.close());
  if (!(await page.locator('.tour-row').isVisible())) await page.getByRole('button', { name: 'Burns', exact: true }).click();
  await expect(page.locator('.tour-row')).toContainText('Jupiter by its moons');
  // On the map its burns show one by one only while its line is open. (Closed, one mark at the capture: here among those of the entry at Jupiter.)
  await page.evaluate(() => { const w = (window as any).sendit, j = w.bodies.indexOf('jupiter'); w.store.set({ frame: { kind: 'inertial', center: j }, focus: j }); w.camera.setDistance(4e10, true); });
  const marks = page.locator('.label.marker.node .text[aria-label^="To "]');
  await expect(page.locator('.label.marker .text[aria-label^="Apoapsis"]').first()).toBeAttached();
  expect(await marks.count()).toBe(0);
  await page.locator('.tour-row .nname').click();
  await expect(marks.first()).toBeAttached();
  await expect(page.locator('.stop-row').first()).toContainText('Capture');
  await openTour(page);
  await expect(tour.getByRole('button', { name: 'Change this tour' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('a tour of moons: a search can be canceled, and a plan changed back has no tour', async ({ page }) => {
  test.setTimeout(300_000);
  await page.setViewportSize({ width: 1440, height: 950 });
  await page.goto(`${BASE}/`);
  await settled(page);
  await page.evaluate((p) => (window as any).sendit.editor.load('sandbox', p), PLAN);
  await settled(page);
  await openTour(page);
  const tour = page.locator('.pl-moons');
  await tour.getByRole('button', { name: 'Find a tour' }).click();
  await tour.getByRole('button', { name: 'Cancel' }).click();
  await idle(page);
  await expect(tour.locator('.pl-chain-sum')).toHaveText('No tour yet');
  // Its own worker: a job of the planner's others does not end it.
  await tour.getByRole('button', { name: 'Build by hand' }).click();
  await expect(tour.locator('.pl-next button').first()).toBeVisible({ timeout: 150_000 });
  await tour.locator('.pl-next button:not(.dead)').first().click();
  await idle(page);
  await tour.getByRole('button', { name: 'Fly these passes' }).click();
  await expect(tour.locator('.pl-apply-out')).toContainText('In the plan', { timeout: 150_000 });
  await settled(page);
  expect(await page.evaluate(() => !!(window as any).sendit.store.get().tour)).toBe(true);
  await page.evaluate(() => (window as any).sendit.editor.undo());
  await settled(page);
  expect(await page.evaluate(() => (window as any).sendit.store.get().tour)).toBeNull();
  await expect(tour.getByRole('button', { name: 'Change this tour' })).toBeHidden();
});

test('a tour of moons that is flown again for less: the first one is shown, and Cancel puts it in the plan', async ({ page }) => {
  test.setTimeout(300_000);
  await page.setViewportSize({ width: 1440, height: 950 });
  await page.goto(`${BASE}/`);
  await settled(page);
  await page.evaluate((p) => (window as any).sendit.editor.load('sandbox', p), PLAN);
  await settled(page);
  await openTour(page);
  const tour = page.locator('.pl-moons');
  await tour.getByRole('button', { name: 'Build by hand' }).click();
  await expect(tour.locator('.pl-next button').first()).toBeVisible({ timeout: 150_000 });
  await tour.locator('.pl-next button:not(.dead)').first().click();
  await idle(page);
  // The passes are really flown. Then, as the worker does when that took too much, the flight is sent as the first one there, and the next
  // one goes on until it is canceled. (A real such case takes four minutes.)
  await page.evaluate(() => {
    const planner = (window as any).sendit.planner, job = planner.moonJob.bind(planner), cancel = planner.cancelMoons.bind(planner);
    planner.moonJob = async (ask: any, ta: number, tb: number, tell: any) => {
      const f = await job(ask, ta, tb, tell);
      if (ask.type !== 'moon-fly' || !f) return f;
      return new Promise((done) => {
        planner.cancelMoons = () => { cancel(); done(null); };
        tell('Flying it again', 0, 1, { stops: f.stops.slice(0, 1), days: 0, dv: 0, tour: f.tour, tours: 1, finished: f });
      });
    };
  });
  await tour.getByRole('button', { name: 'Fly these passes' }).click();
  const out = tour.locator('.pl-apply-out');
  await expect(out).toContainText('it is being flown again', { timeout: 150_000 });
  expect(await page.evaluate(() => (window as any).sendit.store.get().tour)).toBeNull();
  await tour.getByRole('button', { name: 'Cancel' }).click();
  await expect(out).toContainText('In the plan');
  await settled(page);
  expect(await page.evaluate(() => (window as any).sendit.store.get().tour.flown.ok)).toBe(true);
});
