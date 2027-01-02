// Capture at a planet by flybys of its moons (moon-editor.ts, #310): picked by hand from the map and the list, taken back, kept over
// a reload, flown into the plan as one line of burns, undone. The flight that arrives is a saved one (Earth, Venus, Earth, Earth, Jupiter).
import { readFileSync } from 'node:fs';
import { atRest, mapView, measure, noteScroll, noteTrouble, noted, scrollersIn, wheelOver, zoomAt, zoomButtons } from './orbit-map';
import { expect, test, type Page } from './test';
import { hide3d } from './view';
import { openWindow } from './windows';

const BASE = 'http://localhost:4173';
const SHOTS = 'test-results/moon-tour';
const PLAN = JSON.parse(readFileSync(new URL('./fixtures/jupiter-arrival.json', import.meta.url), 'utf8')) as unknown;

/**
 * The map draws nothing in 3D here: its labels, dots and marks are elements of the page, and those are what these specs look at. With this
 * flight a frame takes three times what it does on the first page, which a CI runner, drawing in software, does not keep up with even
 * at rest: each click then took ten seconds or more.
 */
test.beforeEach(({ page }) => hide3d(page));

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

/** What `act` changes is drawn, however long that frame takes. */
async function drawnAfter(page: Page, act: () => Promise<unknown>): Promise<void> {
  const was = await page.evaluate(() => (window as any).sendit.renders() as number);
  await act();
  await page.waitForFunction((n) => (window as any).sendit.renders() > n, was, { timeout: 0 });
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
  // (That picture is turned by the moon's motion about the planet, not about the Sun.)
  await expect(tour.locator('.pl-tour-close svg .pl-pass-motion')).toHaveCount(1);
  await expect(tour.locator('.pl-tour-close svg title')).toContainText('its orbit around Jupiter');

  // The next one from the map, then back.
  const [dot] = await measure(tour.locator('.pl-where'), ['circle.pl-next-dot[data-next="0"]']);
  await page.mouse.click(...dot.at);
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
  await openWindow(page, 'burn');
  await expect(page.locator('.tour-row')).toContainText('Jupiter by its moons');
  // On the map its burns show one by one only while its line is open. (Closed, one mark at the capture: here among those of the entry at Jupiter.)
  await drawnAfter(page, () => page.evaluate(() => { const w = (window as any).sendit, j = w.bodies.indexOf('jupiter'); w.store.set({ frame: { kind: 'inertial', center: j }, focus: j }); w.camera.setDistance(4e10, true); }));
  const marks = page.locator('.label.marker.node .text[aria-label^="To "]');
  await expect(page.locator('.label.marker .text[aria-label^="Apoapsis"]').first()).toBeAttached();
  expect(await marks.count()).toBe(0);
  await drawnAfter(page, () => page.locator('.tour-row .nname').click());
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
  await idle(page); // (it is put in the plan before that)
  await expect(out).toContainText('In the plan');
  await settled(page);
  expect(await page.evaluate(() => (window as any).sendit.store.get().tour.flown.ok)).toBe(true);
});

/** The tour of moons, built by hand, with the first passes to choose from; and what the tests of its map enlarged measure. */
async function byHand(page: Page) {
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
  const text = tour.locator('.pl-where-text');
  const enlarge = tour.getByRole('button', { name: 'Enlarge', exact: true }), smaller = tour.getByRole('button', { name: 'Smaller', exact: true });
  const where = tour.locator('.pl-where');
  const column = tour.locator('.pl-tour-column'), found = tour.locator('.pl-tour-found'), foot = tour.locator('.pl-foot');
  const top = (l: typeof tour) => l.evaluate((e) => e.scrollTop);
  /** Reached by the wheel over what scrolls. */
  const shown = async (l: typeof tour) => {
    for (let i = 0; i < 30; i++) {
      // (Both in one step in the page: a line of the list is another element once it is drawn anew, and is then looked for again.)
      const at = await l.evaluate((e) => {
        const main = e.closest('.pl-tour-column');
        if (!main) return null;
        const [a, b] = [e.getBoundingClientRect(), main.getBoundingClientRect()];
        return a.top < b.top ? 'above' : a.bottom > b.bottom ? 'below' : 'in view';
      });
      if (at === 'in view') return;
      if (at) await wheelOver(column, at === 'above' ? -120 : 120);
    }
    throw new Error('not reached by the wheel');
  };
  /** The map's size, once it stays. */
  const size = async () => { const [b] = await measure(where, ['.pl-where-pic']); return [Math.round(b.width), Math.round(b.height)]; };
  /** The picture is drawn for the size it has. */
  const drawn = async () => {
    const [p, svg] = await measure(where, ['.pl-where-pic', 'svg.pl-overlay']);
    expect(Math.abs(svg.width - Math.round(p.width)) + Math.abs(svg.height - Math.round(p.height))).toBeLessThanOrEqual(2);
  };
  await tour.getByRole('button', { name: 'Build by hand' }).click();
  await expect(tour.locator('.pl-next button').first()).toBeVisible({ timeout: 150_000 });
  await idle(page);
  return { errors, tour, rows, text, enlarge, smaller, where, column, found, foot, top, shown, size, drawn };
}

for (const width of [1000, 520]) {
  test(`a tour of moons: the map enlarged scrolls away to the goal, the list and the results, and back (${width} px wide)`, async ({ page }) => {
    const { errors, tour, rows, text, enlarge, smaller, where, column, found, foot, top, shown, size, drawn } = await byHand(page);
    await page.locator('.planner').evaluate((e, w) => { e.style.width = `${w}px`; }, width);
    await measure(where, []); // (its layout goes by its width a frame later)
    await expect(tour).toHaveClass(width > 760 ? /beside/ : /^(?!.*beside)/);
    await drawn();
    const waits = () => noteTrouble(where, ['moonUi', 'map', 'map'], ['Looking for the passes that can come next…']);
    expect(await waits()).toEqual([]);
    const was = await size(), footWas = await foot.boundingBox();
    // What is under the map, or beside it, scrolled a little.
    const scrolls = width > 760 ? found : tour.locator('.pl-scroll');
    await scrolls.evaluate((e) => { e.scrollTop = 25; });
    const wasAt = await top(scrolls);
    await page.screenshot({ path: `${SHOTS}/moon-map-${width}.png` });
    await enlarge.click();
    expect((await size())[1]).toBeGreaterThan(was[1] + 80);
    await drawn();
    if (width > 760) expect((await size())[0]).toBeGreaterThan(was[0] + 300);
    expect(await waits()).toEqual([]);
    // From its top, with the start of what follows under it and the footer where it was. One thing scrolls.
    const [strip, main] = [(await tour.locator('.pl-strip').boundingBox())!, (await column.boundingBox())!];
    expect(Math.abs(strip.y - main.y)).toBeLessThan(1);
    expect(strip.y + strip.height).toBeGreaterThan(main.y + main.height - 60);
    expect(strip.y + strip.height).toBeLessThan(main.y + main.height - 20);
    expect(await foot.boundingBox()).toEqual(footWas);
    expect(await scrollersIn(column)).toEqual([]);

    // A dot is where it is drawn: pointed at, then clicked. The next ones are then on the map.
    const [{ at }, { top: mapTop }] = await measure(where, ['circle.pl-next-dot:not(.dead)', '.pl-where-pic'], true);
    await page.mouse.move(...at);
    await expect(text).toContainText('click to go there');
    const [now, ring] = await measure(where, ['.pl-where-pic', '.pl-here']);
    expect(now.top, 'the map stays where it is').toBe(mapTop);
    expect(Math.hypot(ring.left + ring.width / 2 - at[0], ring.top + ring.height / 2 - at[1])).toBeLessThan(2);
    // Nor does it for any other dot, though the line of each in the list is marked.
    for (const dot of await tour.locator('circle.pl-next-dot').evaluateAll((all) => all.map((e) => e.getBoundingClientRect()).map((b) => [b.x + b.width / 2, b.y + b.height / 2] as const).slice(0, 12))) await page.mouse.move(...dot);
    await page.mouse.move(...at);
    await expect(text).toContainText('click to go there');
    expect(await top(column)).toBe(0);
    await page.screenshot({ path: `${SHOTS}/moon-map-${width}-large.png` });
    // Off the map nothing is pointed at any more, though the dot that was has been drawn anew since.
    await page.mouse.move(5, 5);
    await expect(tour.locator('.pl-here')).toHaveCount(0);
    await expect(text).toContainText('Each large dot is a pass that can come next');
    await page.mouse.move(...at);
    await page.mouse.click(...at);
    await expect(rows).toHaveCount(2); // the capture and the pass
    await page.mouse.move(5, 5);
    await expect(tour.locator('.pl-here')).toHaveCount(0);
    await idle(page);
    await expect(tour.locator('circle.pl-next-dot').first()).toBeVisible();
    // By the wheel over the map to the list, a pass from it, and the results; pointed at after a scroll, a dot is still where it is drawn.
    await shown(tour.locator('select[title="Goal"]'));
    const second = tour.locator('.pl-next button:not(.dead)').first();
    await shown(second);
    await page.screenshot({ path: `${SHOTS}/moon-map-${width}-large-scrolled.png` });
    const mid = await top(column);
    // It stays there in every frame, also while the list is gone and the tab has little left to scroll.
    const high = () => tour.locator('.pl-strip').evaluate((e) => (e as HTMLElement).offsetHeight);
    await noteScroll(column);
    const map = await high(), tab = await column.evaluate((e) => (e as HTMLElement).offsetHeight);
    await second.click();
    await expect(rows).toHaveCount(3);
    await idle(page);
    await measure(where, []);
    expect(await noted(column)).toMatchObject({ tops: [mid], maps: [map], tabs: [tab] });
    // So it does far down, by the stops: at once, and with a search so slow that its bar comes and goes, and all is drawn anew under it.
    for (const slow of [false, true]) {
      await shown(rows.last());
      const low = await top(column);
      if (slow) await page.evaluate(() => {
        const { planner } = (window as any).sendit, job = planner.moonJob;
        const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
        planner.moonJob = async (...a: any[]) => {
          delete planner.moonJob;
          a[3]('slow', 0, 1);
          await wait(500);
          planner.moonUi.render();
          await wait(100);
          // (WebKit says late that it scrolled: also when it is back at the same place.)
          document.querySelector('.pl-tour-column')!.dispatchEvent(new Event('scroll'));
          await wait(200);
          return job.apply(planner, a);
        };
      });
      await noteScroll(column);
      await tour.getByRole('button', { name: 'Take back the last pass' }).click();
      await expect(rows).toHaveCount(2);
      await idle(page);
      await measure(where, []);
      const seen = await noted(column);
      expect(seen, slow ? 'slow' : 'at once').toMatchObject({ tops: [low], maps: [map], tabs: [tab] });
      if (slow) expect(seen).toMatchObject({ bar: true, over: [0] });
      await shown(second);
      await second.click();
      await expect(rows).toHaveCount(3);
      await idle(page);
    }
    await shown(rows.last());
    await rows.last().click();
    await expect(tour.locator('.pl-tour-detail')).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/moon-map-${width}-large-results.png` });
    await rows.last().click();
    // To another tab and back: where it was left.
    const left = await top(column);
    await page.getByRole('tab', { name: 'Transfer', exact: true }).click();
    await page.getByRole('tab', { name: 'Flyby chain' }).click();
    await measure(where, []);
    expect(Math.abs(await top(column) - left)).toBeLessThanOrEqual(1);
    await wheelOver(column, -1e5);
    // The zoom buttons come beside its name, not over it, and nothing moves.
    const MAP = ['moonUi', 'map', 'map'], plain = await zoomButtons(where), p = (await where.locator('.pl-where-pic').boundingBox())!;
    expect(plain).toMatchObject({ shown: 0, wrong: [] });
    await zoomAt(page, MAP, [Math.round(p.x + p.width * 0.6), Math.round(p.y + p.height / 2)], 4);
    expect(await zoomButtons(where)).toEqual({ ...plain, shown: 2 });
    await page.screenshot({ path: `${SHOTS}/moon-map-${width}-buttons.png` });
    await tour.getByRole('button', { name: 'Reset zoom' }).click();
    await atRest(page, MAP);
    await wheelOver(column, 60);
    const [dot] = await measure(where, ['circle.pl-next-dot:not(.dead)'], true);
    await page.mouse.move(...dot.at);
    await expect(text).toContainText('click to go there');
    expect(await top(column)).toBe(60);
    // It zooms about the pointer, with more lines and the same dot there; Reset zoom has the whole of it again.
    const home = await mapView(page, MAP), few = await tour.locator('.pl-planet-line').count();
    const said = await text.textContent();
    await zoomAt(page, MAP, dot.at, 8);
    expect((await mapView(page, MAP)).zoom[0]).toBeGreaterThan(3);
    expect(await text.textContent()).toBe(said);
    expect(await tour.locator('.pl-planet-line').count()).toBeGreaterThan(few);
    expect(await top(column)).toBe(60);
    await page.screenshot({ path: `${SHOTS}/moon-map-${width}-zoomed.png` });
    // With slow frames it is there in a frame or two, not gliding for seconds.
    await page.evaluate(() => {
      const w = window as any, frame = w.requestAnimationFrame, { axes } = w.sendit.planner.moonUi.map.map, draw = axes.host.draw, views = new Set([axes.view]);
      w.requestAnimationFrame = (f: FrameRequestCallback) => setTimeout(() => frame.call(w, f), 300);
      axes.host.draw = () => { views.add(axes.view); draw(); };
      w.usual = () => { w.requestAnimationFrame = frame; axes.host.draw = draw; return views.size - 1; };
    });
    await tour.getByRole('button', { name: 'Reset zoom' }).click();
    await expect.poll(() => mapView(page, MAP)).toEqual(home);
    const steps = await page.evaluate(() => (window as any).usual());
    expect(steps).toBeGreaterThan(0);
    expect(steps).toBeLessThanOrEqual(2);
    await page.mouse.move(5, 5);
    await tour.getByRole('button', { name: 'Take back the last pass' }).click();
    await expect(rows).toHaveCount(2);
    await idle(page);
    // The footer works, and the map stays large.
    await tour.getByRole('button', { name: 'Take back the last pass' }).click();
    await expect(rows).toHaveCount(0);
    await idle(page);

    // To another tab and back it stays as it was left; smaller, it is as before.
    await page.getByRole('tab', { name: 'Transfer', exact: true }).click();
    await page.getByRole('tab', { name: 'Flyby chain' }).click();
    await expect(smaller).toBeVisible();
    await smaller.click();
    expect(await size()).toEqual(was);
    expect(await top(scrolls)).toBe(wasAt);
    await drawn();
    await expect(tour.locator('select[title="Goal"]')).toBeVisible();
    await expect(enlarge).toBeVisible();
    expect(errors).toEqual([]);
  });
}

test('a tour of moons: the map enlarged says what the list does, and stays with the tour: not with the flyby chain or another planet', async ({ page }) => {
  const { errors, tour, text, enlarge, smaller, where, drawn } = await byHand(page);
  await page.locator('.planner').evaluate((e) => { e.style.width = '520px'; });
  await measure(where, []); // (its layout goes by its width a frame later)
  // What the list says is said on the map too, as it is out of view while that is large: here that nothing leads on.
  await enlarge.click();
  await page.evaluate(() => {
    const u = (window as any).sendit.planner.moonUi;
    u.hand = { ...u.hand, options: [], said: 'No pass can follow in the time there is.' };
    u.render();
  });
  await expect(text).toContainText('No pass can follow in the time there is.');
  await page.screenshot({ path: `${SHOTS}/moon-map-said.png` });

  // The large layout and its button go together wherever the map goes. Back to the flyby chain, which has all its parts, and here again: as it was left.
  const chain = page.locator('.pl-chain:not(.pl-moons)');
  await tour.getByRole('button', { name: '‹ Flyby chain' }).click();
  await expect(tour).toHaveCount(0);
  await expect(chain.locator('.pl-strip')).not.toHaveClass(/big/);
  await expect(chain.locator('.pl-stop').first()).toBeVisible();
  await chain.locator('.pl-tour-offer button').click();
  await expect(tour.locator('.pl-strip')).toHaveClass(/big/);
  await expect(smaller).toBeVisible();
  // Another planet begins small, with its goal in view.
  await page.evaluate(() => {
    const p = (window as any).sendit.planner;
    p.openMoons('saturn', { t: p.moonUi.start().t, vInf: [6000, 0, 0], fly: async () => false });
  });
  await expect(tour.locator('.pl-tour-head')).toContainText('Saturn by its moons');
  await expect(tour.locator('.pl-strip')).not.toHaveClass(/big/);
  await expect(enlarge).toBeVisible();
  await expect(smaller).toHaveCount(0);
  await expect(tour.locator('select[title="Goal"]')).toBeVisible();
  await drawn();
  expect(errors).toEqual([]);
});

test('a tour of moons: the map says what an orbit on it is, a stop is looked at by a click, and nothing is said of options that are gone', async ({ page }) => {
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
  const pic = tour.locator('.pl-where-pic'), text = tour.locator('.pl-where-text'), here = tour.locator('.pl-here');
  const middle = async (q: string) => (await measure(tour.locator('.pl-where'), [q]))[0].at;
  await tour.getByRole('button', { name: 'Build by hand' }).click();
  await expect(tour.locator('.pl-next button').first()).toBeVisible({ timeout: 150_000 });
  await idle(page);

  // Picked, with the pointer left where it is: what comes next is another list, and the orbit clicked is none of it.
  await page.mouse.move(...await middle('circle.pl-next-dot[data-next="0"]'));
  await expect(text).toContainText('click to go there');
  await page.mouse.down();
  await page.mouse.up();
  await expect(rows).toHaveCount(2);
  await idle(page);
  await expect(tour.locator('circle.pl-next-dot').first()).toBeVisible();
  await expect(text).not.toContainText('click to go there');
  await expect(here).toHaveCount(0);

  // A dead end says so, and is not to be clicked. (One with none to be had lying on it, as that would be meant.)
  await page.evaluate(() => {
    const u = (window as any).sendit.planner.moonUi;
    const [one, two] = u.hand.options, { on } = two;
    u.hand = { ...u.hand, options: [{ ...one, deadEnd: true }, { ...two, deadEnd: false, on: { ...on, periapsis: on.periapsis + 1e8, apoapsis: on.apoapsis / 3 } }] };
    u.render();
  });
  await page.mouse.move(...await middle('circle.pl-next-dot:not(.dead)'));
  await expect(pic).toHaveCSS('cursor', 'pointer');
  await page.mouse.move(...await middle('circle.pl-next-dot[data-next="0"]'));
  await expect(text).toContainText('a dead end, no pass can follow');
  await expect(pic).not.toHaveCSS('cursor', 'pointer');
  await page.mouse.down();
  await page.mouse.up();
  await expect(rows).toHaveCount(2);

  // Any other orbit: its size, its period, and how fast it meets the moons.
  const [b] = await measure(tour.locator('.pl-where'), ['.pl-where-pic']);
  await page.mouse.move(b.left + b.width * 0.75, b.top + 14);
  await expect(text).toContainText(/[\d.]+ × [\d.]+ million km, period [\d.,]+ h/);
  await expect(text).toContainText(/v∞ .*(Ganymede|Callisto) [\d.]+.* km\/s/);
  await expect(here).toHaveCount(1);

  // The capture's orbit: its dot opens it in the list.
  const dot = await middle('.pl-tour-orbit[data-stop="0"]');
  await page.mouse.move(...dot);
  await expect(text).toContainText('After the capture at Jupiter');
  await page.mouse.click(...dot);
  await expect(rows.first()).toHaveAttribute('aria-expanded', 'true');
  await expect(tour.locator('.pl-map-leg[data-stop="0"]')).toHaveCount(1);

  // With the keys alone: from pass to pass, the pass taken, and the map dim while the ones after it are looked for.
  await rows.first().click();
  await tour.locator('.pl-where-pic').focus();
  await page.keyboard.press('PageDown');
  await expect(text).toContainText(/v∞ .* km\/s/);
  await page.keyboard.press('Shift+ArrowRight');
  // (Each press goes on to the next point, so within as many as there are, however long each takes.)
  const goes = async () => /click to go there/.test((await text.textContent())!);
  for (let left = await tour.locator('.pl-next-dot, .pl-tour-orbit, .pl-map-leg').count(); left > 0 && !(await goes()); left--) await page.keyboard.press('Shift+ArrowRight');
  expect(await goes(), 'the keys come to a pass that can be taken').toBe(true);
  // (All that it says while it waits, from before the key on: that can be over in some tens of milliseconds.)
  await page.evaluate(() => {
    const where = document.querySelector('.pl-moons .pl-where')!, said: string[] = (window as any).waits = [];
    const look = () => { if (where.classList.contains('waiting')) said.push(where.querySelector('.pl-map-note')!.textContent!); };
    new MutationObserver(look).observe(where, { attributes: true, subtree: true, childList: true });
    look();
  });
  await page.keyboard.press('Enter');
  await expect.poll(() => page.evaluate(() => (window as any).waits.join()), { message: 'the map waits, and says for what, once a pass is taken with Enter' }).toContain('Looking for the passes that can come next');
  await expect(rows).toHaveCount(3);
  await idle(page);
  await expect(tour.locator('.pl-where')).not.toHaveClass(/waiting/);
  expect(errors).toEqual([]);
});
