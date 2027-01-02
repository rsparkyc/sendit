/**
 * #453: dates typed in the Flyby chain tab while planet positions still load. A resonant return is placed by whole periods until its
 * planet's positions are there, 12 hours off for the Earth's 2:1; the date typed for the stop after it then moved by that much, to the
 * day before, and what the chain costs and what a ship is offered for it with it: on a slow computer only.
 */
import { holdPositions, installPositionsHold, releasePositions } from './hold-results';
import { expect, test, type Page } from './test';
import { hide3d } from './view';
import { toolButton } from './windows';

const BASE = 'http://localhost:4173';
const STOPS = [['earth', '2027-12-05'], ['venus', '2028-06-12'], ['earth', '2029-02-20'], ['earth', ''], ['mars', '2031-05-22'], ['jupiter', '2033-08-27']] as const;

test.skip(({ browserName }) => browserName === 'firefox', 'Firefox: the planner is tested in Chromium and WebKit');

/** Midnight UTC of a day, s from J2000 on the clock of the planner's times. */
const TDB = (day: string) => (Date.parse(day) - Date.UTC(2000, 0, 1, 12)) / 1000 + 69.184;

const settled = (page: Page) => page.waitForFunction(() => {
  const s = (window as any).sendit?.store.get();
  return s && s.replay && s.replay.plan === s.plan && s.replayStatus === 'idle' && s.replay.preview === null;
}, null, { timeout: 120_000 });

/**
 * The chain with its dates typed in order, and the positions there from the start, or only after `late` of the dates. Then its plots are
 * waited for, or with `plots` false only its return on its exact date: the plots take WebKit on CI 20 s and more (#463).
 */
async function typed(page: Page, late: number | null, plots = true): Promise<{ shown: string[]; times: number[] }> {
  await page.goto(`${BASE}/`);
  await settled(page);
  await holdPositions(page);
  await toolButton(page, 'planner').click();
  const pl = page.locator('.planner');
  await pl.getByRole('tab', { name: 'Flyby chain' }).click();
  for (const planet of ['Earth', 'Mars', 'Jupiter']) await pl.getByRole('button', { name: `Add ${planet} to the end of the chain` }).click();
  await expect(pl.locator('.pl-stop')).toHaveCount(STOPS.length);
  for (const [i, [body]] of STOPS.entries()) await pl.locator(`select[title="Stop ${i + 1} body"]`).selectOption(body);
  await pl.locator('select[title="Leg 3 way round"]').selectOption('resonant');
  await pl.locator('select[title="Leg 3 resonance"]').selectOption('2:1');
  const ready = () => plots ? expect(pl.locator('.pl-legplots')).toHaveAttribute('data-state', 'ready', { timeout: 60_000 })
    : page.waitForFunction(() => !(window as any).sendit.planner.chainUi.stops[3].guessed, null, { timeout: 60_000 });
  if (late === null) {
    await releasePositions(page);
    await ready();
  }
  let n = 0;
  for (const [i, [, day]] of STOPS.entries()) {
    if (day) {
      const field = pl.locator(`input[aria-label="Stop ${i + 1} date"]`);
      await field.fill(day);
      await field.press('Enter');
      await expect(field).toHaveValue(day);
    }
    if (++n === late) {
      await releasePositions(page);
      await ready();
    }
  }
  await ready();
  return {
    shown: await Promise.all(STOPS.map((_, i) => pl.locator(`input[aria-label="Stop ${i + 1} date"]`).inputValue())),
    times: await page.evaluate(() => (window as any).sendit.planner.chainUi.stops.map((s: { t: number }) => s.t)),
  };
}

// With the positions there from the start; and all typed before any came, or all but the last.
for (const late of [null, 6, 5]) test(`flyby chain: dates typed while planet positions load are the dates it flies on (positions ${late === null ? 'from the start' : `after ${late} stops`})`, async ({ page }) => {
  test.setTimeout(180_000);
  await hide3d(page);
  await installPositionsHold(page);
  const { shown, times } = await typed(page, late);
  // The same however late they came: each date as typed, and the return where the positions put it.
  const back = await page.evaluate(() => { const c = (window as any).sendit.planner.chainUi; return c.returns(true).after(2, c.stops[2].t) as number; });
  expect(shown).toEqual(STOPS.map(([, day]) => day || '2031-02-20'));
  for (const [i, [, day]] of STOPS.entries()) expect(Math.abs(times[i] - (day ? TDB(day) : back)), `stop ${i + 1}, s off`).toBeLessThan(1);
});

/**
 * What else is done while positions load, and where the dates are once they are there: each on a page of its own, on which the chain goes on to
 * years whose positions are not there yet. (The chains need not be flyable, only their dates count.)
 */
async function loading(page: Page, plots = true) {
  test.setTimeout(180_000);
  await hide3d(page);
  await installPositionsHold(page);
  await typed(page, 6, plots);
  const pl = page.locator('.planner');
  const field = (stop: number) => pl.locator(`input[aria-label="Stop ${stop} date"]`);
  const type = async (stop: number, day: string) => { await field(stop).fill(day); await field(stop).press('Enter'); await expect(field(stop)).toHaveValue(day); };
  const ready = () => expect(pl.locator('.pl-legplots')).toHaveAttribute('data-state', 'ready', { timeout: 60_000 });
  /** All dates so many years on, their positions not there; the return is then only guessed. */
  const later = async (years: number) => {
    await holdPositions(page);
    for (const [i, [, day]] of STOPS.entries()) if (day) await type(i + 1, day.replace(/^\d+/, (y) => String(Number(y) + years)));
    expect(await page.evaluate(() => (window as any).sendit.planner.chainUi.stops[3].guessed), 'the return is a guess').toBeGreaterThan(0);
  };
  const arrive = async () => { await releasePositions(page); await ready(); };
  /** The flight time of a leg, days. */
  const tof = (leg: number) => page.evaluate((k) => { const s = (window as any).sendit.planner.chainUi.stops; return (s[k].t - s[k - 1].t) / 86400; }, leg);
  /** When it is at Mars, s. */
  const mars = () => page.evaluate(() => (window as any).sendit.planner.chainUi.times[4] as number);
  const undo = () => pl.locator('button[title="Undo the last change to the chain"]').click();
  const knob = (leg: number) => pl.locator(`.pl-legplot-card[data-leg="${leg}"] [role="slider"]`).first();
  /** A key pressed on a leg's dot. (After a change of the stops the plots are new ones, and a dot takes no key until it is drawn.) */
  const press = async (leg: number, key: string) => { await expect(knob(leg)).toBeVisible(); await knob(leg).press(key); };
  return { pl, field, type, later, arrive, ready, tof, mars, undo, knob, press };
}

test('flyby chain, while planet positions load: Undo while they load, and after', async ({ page }) => {
  const { field, type, later, arrive, ready, undo } = await loading(page);
  await later(8);
  await type(5, '2039-05-27');
  await type(5, '2039-05-31');
  await undo();
  await expect(field(5)).toHaveValue('2039-05-27');
  await arrive();
  await expect.soft(field(5), 'taken back before').toHaveValue('2039-05-27');
  await undo();
  await ready();
  await expect.soft(field(5), 'taken back after').toHaveValue('2039-05-22');
  await expect.soft(field(6)).toHaveValue('2041-08-27');
});

test('flyby chain, while planet positions load: stops before the return change places', async ({ page }) => {
  const { pl, field, type, later, arrive, ready, undo } = await loading(page);
  await later(16);
  // (The dates so many years on are where the chain already is after the first: typing those changes nothing. This one is typed.)
  await type(5, '2047-05-27');
  await pl.locator('.pl-stop .pl-grip').first().press('ArrowDown');
  const shown = await field(5).inputValue();
  await arrive();
  await expect.soft(field(5), 'after the move').toHaveValue(shown);
  await undo();
  await ready();
  await expect.soft(field(5), 'and back').toHaveValue('2047-05-27');
});

test('flyby chain, while planet positions load: a dot moved across by its keys sets a date', async ({ page }) => {
  const { pl, later, arrive, mars, press } = await loading(page);
  await later(24);
  // (Another body and back: Mars is then a flight time after the return, on no date of its own.)
  await pl.locator('select[title="Stop 5 body"]').selectOption('venus');
  await pl.locator('select[title="Stop 5 body"]').selectOption('mars');
  await press(5, 'ArrowRight');
  const there = await mars();
  await arrive();
  expect.soft(Math.abs(await mars() - there), 'the flyby date set on the plot, s off').toBeLessThan(1);
});

test('flyby chain, while planet positions load: a dot moved up by its keys sets a flight time', async ({ page }) => {
  const { pl, type, later, arrive, tof, press } = await loading(page);
  await later(32);
  // (Mars is given a date; another body and back, and it is a flight time after the return, no longer held to that.)
  await type(5, '2063-05-27');
  await pl.locator('select[title="Stop 5 body"]').selectOption('venus');
  await pl.locator('select[title="Stop 5 body"]').selectOption('mars');
  const flight = await tof(4);
  await press(4, 'ArrowUp');
  await arrive();
  expect.soft(await tof(4), 'the flight time set on the plot').toBeCloseTo(flight + 1, 3);
});

test('flyby chain, while planet positions load: a drag under way when they come, given up', async ({ page }) => {
  const { field, later, arrive, ready, knob } = await loading(page);
  await later(40);
  await knob(5).scrollIntoViewIfNeeded();
  const b = (await knob(5).boundingBox())!;
  const [x, y] = [b.x + b.width / 2, b.y + b.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 30, y, { steps: 3 });
  await expect(field(5)).not.toHaveValue('2071-05-22');
  await arrive();
  await page.mouse.move(x + 34, y);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await ready();
  await expect.soft(field(5)).toHaveValue('2071-05-22');
  const back = await page.evaluate(() => { const c = (window as any).sendit.planner.chainUi, t = c.times; return Math.abs(c.returns(true).after(2, t[2]) - t[3]); });
  expect.soft(back, 'the return is on its exact date, s off').toBeLessThan(1);
});

test('flyby chain, while planet positions load: a search under way when they come', async ({ page }) => {
  const { pl, later, ready } = await loading(page, false); // (the search is of other dates: it needs no plots of the first)
  await later(48);
  await pl.getByRole('button', { name: /^Search dates/ }).click();
  const status = pl.locator('.pl-chain-status');
  await expect(status).toHaveAttribute('data-search', 'busy');
  await releasePositions(page);
  await expect(status).toHaveAttribute('data-search', 'done', { timeout: 120_000 });
  await ready();
  const off = await page.evaluate(() => { const c = (window as any).sendit.planner.chainUi; return c.times.map((t: number, i: number) => Math.abs(t - c.foundTimes[i])); });
  expect.soft(Math.max(...off), 'on the dates found, s off').toBeLessThan(1);
});

test('flyby chain, while planet positions load: dots moved on a route found, whose positions the page has not', async ({ page }) => {
  const { arrive, mars, press } = await loading(page);
  await holdPositions(page);
  // (As the list of routes does, with dates like those it was asked for: they are worked out in workers of its own.)
  await page.evaluate(() => {
    const c = (window as any).sendit.planner.chainUi, by = 8 * 365.25 * 86400;
    const times = c.times.map((t: number) => t + by), legs = c.legs.map((l: any) => ({ ...l }));
    c.useRoute({ stops: c.stops.map((s: any) => s.id), legs: legs.map((l: any, i: number) => ({ ...l, tof: times[i + 1] - times[i] })) }, { times, legs, result: c.last.result, flyable: true, at: 0 });
    c.eph.evict(c.eph.chunks?.() ?? Array.from({ length: 2000 }, (_, k) => k - 1000).filter((k) => c.eph.has(k) && c.eph.chunkStart(k) < times[5] + 3e7 && c.eph.chunkStart(k) > times[0] - 3e7));
  });
  await press(1, 'ArrowRight');
  await press(5, 'ArrowRight');
  const set = await mars();
  await arrive();
  expect.soft(Math.abs(await mars() - set), 'the flyby date set on the plot, s off').toBeLessThan(1);
});
