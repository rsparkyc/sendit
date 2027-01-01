/**
 * #453: dates typed in the Flyby chain tab while planet positions still load. A resonant return is placed by whole periods until its
 * planet's positions are there, 12 hours off for the Earth's 2:1; the date typed for the stop after it then moved by that much, to the
 * day before, and what the chain costs and what a ship is offered for it with it: on a slow computer only.
 */
import { holdPositions, installPositionsHold, releasePositions } from './hold-results';
import { expect, test, type Page } from './test';
import { toolButton } from './windows';

const BASE = 'http://localhost:4173';
const STOPS = [['earth', '2027-12-05'], ['venus', '2028-06-12'], ['earth', '2029-02-20'], ['earth', ''], ['mars', '2031-05-22'], ['jupiter', '2033-08-27']] as const;

test.skip(({ browserName }) => browserName === 'firefox', 'Firefox: the planner is tested in Chromium and WebKit');

const settled = (page: Page) => page.waitForFunction(() => {
  const s = (window as any).sendit?.store.get();
  return s && s.replay && s.replay.plan === s.plan && s.replayStatus === 'idle' && s.replay.preview === null;
}, null, { timeout: 120_000 });

/** The chain with its dates typed in order, and the positions there from the start, or only after `late` of the dates. */
async function typed(page: Page, late: number | null): Promise<{ shown: string[]; times: number[] }> {
  await page.goto(`${BASE}/`);
  await settled(page);
  // (Anew each time: the planner would be open already.)
  await page.evaluate(() => localStorage.clear());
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
  const ready = () => expect(pl.locator('.pl-legplots')).toHaveAttribute('data-state', 'ready', { timeout: 60_000 });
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

test('flyby chain: dates typed while planet positions load are the dates it flies on', async ({ page }) => {
  test.setTimeout(180_000);
  await installPositionsHold(page);
  const usual = await typed(page, null);
  for (const [i, [, day]] of STOPS.entries()) if (day) expect(usual.shown[i]).toBe(day);
  // All typed before any positions came, or all but the last.
  for (const late of [6, 5]) {
    const slow = await typed(page, late);
    expect(slow.shown, `positions after ${late} stops`).toEqual(usual.shown);
    for (const [i, t] of slow.times.entries()) expect(Math.abs(t - usual.times[i]), `stop ${i + 1}, positions after ${late} stops`).toBeLessThan(1);
  }
});

/**
 * What else is done while positions load, and where the dates are once they are there. One chain on one page: each part goes on to years
 * whose positions the page does not have yet. (The chains need not be flyable, only their dates count.)
 */
test('flyby chain: dates stay through Undo, moved stops, drags and found dates while planet positions load', async ({ page }) => {
  test.setTimeout(240_000);
  await installPositionsHold(page);
  await typed(page, 6);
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

  await test.step('Undo while they load, and after', async () => {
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

  await test.step('stops before the return change places', async () => {
    await later(16);
    // (The dates above are where the chain already was after the first: typing those changes nothing. This one is typed.)
    await type(5, '2047-05-27');
    await pl.locator('.pl-stop .pl-grip').first().press('ArrowDown');
    const shown = await field(5).inputValue();
    await arrive();
    await expect.soft(field(5), 'after the move').toHaveValue(shown);
    await undo();
    await ready();
    await expect.soft(field(5), 'and back').toHaveValue('2047-05-27');
  });

  await test.step('a dot moved by its keys: a date is a date, a flight time a flight time', async () => {
    await later(24);
    // (Another body and back: Mars is then a flight time after the return, on no date of its own.)
    await pl.locator('select[title="Stop 5 body"]').selectOption('venus');
    await pl.locator('select[title="Stop 5 body"]').selectOption('mars');
    const flight = await tof(4);
    await knob(5).press('ArrowRight');
    const there = await mars();
    await arrive();
    expect.soft(Math.abs(await mars() - there), 'the flyby date set on the plot, s off').toBeLessThan(1);
    await later(32);
    await pl.locator('select[title="Stop 5 body"]').selectOption('venus');
    await pl.locator('select[title="Stop 5 body"]').selectOption('mars');
    await knob(4).press('ArrowUp');
    await arrive();
    expect.soft(await tof(4), 'the flight time set on the plot').toBeCloseTo(flight + 1, 3);
  });

  await test.step('a drag under way when they come, given up', async () => {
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

  await test.step('a search under way when they come', async () => {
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

  await test.step('dots moved on a route found, whose positions the page has not', async () => {
    await holdPositions(page);
    // (As the list of routes does, with dates like those it was asked for: they are worked out in workers of its own.)
    await page.evaluate(() => {
      const c = (window as any).sendit.planner.chainUi, by = -40 * 365.25 * 86400;
      const times = c.times.map((t: number) => t + by), legs = c.legs.map((l: any) => ({ ...l }));
      c.useRoute({ stops: c.stops.map((s: any) => s.id), legs: legs.map((l: any, i: number) => ({ ...l, tof: times[i + 1] - times[i] })) }, { times, legs, result: c.last.result, flyable: true, at: 0 });
      c.eph.evict(c.eph.chunks?.() ?? Array.from({ length: 2000 }, (_, k) => k - 1000).filter((k) => c.eph.has(k) && c.eph.chunkStart(k) < times[5] + 3e7 && c.eph.chunkStart(k) > times[0] - 3e7));
    });
    await knob(1).press('ArrowRight');
    await knob(5).press('ArrowRight');
    const set = await mars();
    await arrive();
    expect.soft(Math.abs(await mars() - set), 'the flyby date set on the plot, s off').toBeLessThan(1);
  });
});
