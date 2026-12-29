/**
 * The one control for a point in time (time-field.ts): the same keys do the same in every place it stands, looking at a
 * time or switching the clock never changes it, a burst is one step to undo, and the calendar picks a day.
 */
import { repeats } from './held';
import { expect, test, type Locator, type Page } from './test';
import { closeWindow, openWindow, unfold, windowOf } from './windows';

const BASE = 'http://localhost:4173';
const DAY = 86400;

test.skip(({ browserName }) => browserName !== 'chromium', 'UI spec runs in Chromium');
test.use({ viewport: { width: 1600, height: 1000 } });

async function settled(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const s = (window as any).sendit?.store.get();
    return s && s.replay && s.replay.plan === s.plan && s.replayStatus === 'idle' && s.replay.preview === null && s.loadingTarget === null;
  }, null, { timeout: 120_000 });
}

async function fresh(page: Page, mission = 'sandbox'): Promise<void> {
  await page.goto(`${BASE}/`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`${BASE}/`);
  await settled(page);
  await page.evaluate((m) => (window as any).sendit.editor.selectMission(m), mission);
  await settled(page);
}

const field = (page: Page, name: string): Locator => page.locator(`input[aria-label="${name}"]`);
const row = (page: Page, name: string): Locator => page.locator('.ui-time', { has: field(page, name) });
const mode = (page: Page, m: string) => page.evaluate((x) => (window as any).sendit.setTimeMode(x), m);
const undos = (page: Page): Promise<number> => page.evaluate(() => (window as any).sendit.editor.history.past.length);
/** The marked part of the field that has the focus. */
const marked = (page: Page) => page.evaluate(() => { const i = document.activeElement as HTMLInputElement; return i.value.slice(i.selectionStart!, i.selectionEnd!); });
/** The time a field stands for, s, from the state behind it. */
const TIME: Record<string, string> = {
  Liftoff: 's.plan.start.params[0]',
  'Start of the flight': 's.plan.epoch',
  'Ignition time': 's.plan.burns[0].start',
  'Separation time': 's.plan.separations[0].time',
  'Time at the cursor': '(s.loadingTarget ?? s.t)',
};
const stored = (page: Page, name: string): Promise<number> => page.evaluate((e) => new Function('s', `return ${e}`)((window as any).sendit.store.get()), TIME[name]);

/** The keys that are the same everywhere. `day`: the text of a day field, else the default part is the minute. */
async function sameKeys(page: Page, name: string, day: boolean): Promise<void> {
  const i = field(page, name);
  const read = async () => (day ? Date.parse(await i.inputValue()) / 1000 : stored(page, name));
  const unit = day ? DAY : 60;
  const [text, t] = [await i.inputValue(), await read()];
  await i.focus();
  expect(await marked(page), `${name}: the part picked to begin with`).toMatch(/^\d\d$/);
  await i.blur();
  expect(await read(), `${name}: looked at only`).toBe(t);
  await i.focus();
  await expect(row(page, name).locator('.ui-step-amount')).toHaveText(day ? '1 day' : '1 min');
  await page.keyboard.press('ArrowUp');
  await expect.poll(read, `${name}: up`).toBeCloseTo(t + unit, 5);
  await page.keyboard.press('Shift+ArrowUp');
  await expect.poll(read, `${name}: ten with Shift`).toBeCloseTo(t + 11 * unit, 5);
  await row(page, name).locator('.ui-step-btn.dec').click();
  await expect.poll(read, `${name}: the button`).toBeCloseTo(t + 10 * unit, 5);
  await expect(i, 'the button leaves the focus where the part shows').toBeFocused();
  for (let k = 0; k < 10; k++) await page.keyboard.press('ArrowDown');
  await expect.poll(read, `${name}: and back`).toBeCloseTo(t, 5);
  await expect(i).toHaveValue(text);
  // Left picks the part before: the month, or the hour.
  await page.keyboard.press('ArrowLeft');
  await expect(row(page, name).locator('.ui-step-amount')).toHaveText(day ? '1 month' : '1 h');
  await page.keyboard.press('ArrowRight');
  // Junk says so, in the field's own words; the first Escape takes it back.
  await i.fill('soon');
  await page.keyboard.press('Enter');
  await expect(row(page, name).locator('.ui-time-said'), name).toContainText(day ? 'Not a date' : 'Not a time');
  await expect(i).toHaveAttribute('aria-invalid', 'true');
  await page.keyboard.press('Escape');
  await expect(i).toHaveValue(text);
  await expect(row(page, name).locator('.ui-time-said')).toBeHidden();
  expect(await read(), `${name}: as it was`).toBeCloseTo(t, 5);
  await i.blur();
}

// The same keys in every place a time is set: a test for each window, or one of them outlasts a slow runner (#273).
test('the same keys: the liftoff and a burn', async ({ page }) => {
  await fresh(page);
  await openWindow(page, 'launch');
  await sameKeys(page, 'Liftoff', false);
  await closeWindow(page, 'launch');

  await page.evaluate(() => (window as any).sendit.editor.addNode(40000.123456, { kind: 'orbital', body: 'earth' }, [60, 0, 0]));
  await settled(page);
  await openWindow(page, 'burn');
  await sameKeys(page, 'Ignition time', false);
  await mode(page, 'utc');
  await sameKeys(page, 'Ignition time', false);
});

test('the same keys: the time cursor', async ({ page }) => {
  await fresh(page);
  await mode(page, 'utc');
  await openWindow(page, 'map');
  await unfold(windowOf(page, 'map'), 'Time cursor');
  await sameKeys(page, 'Time at the cursor', false);
  await mode(page, 'met');
  await sameKeys(page, 'Time at the cursor', false);
});

test('the same keys: the planner’s dates', async ({ page }) => {
  await fresh(page);
  await openWindow(page, 'planner');
  await unfold(windowOf(page, 'planner'), 'Dates');
  for (const n of ['Earliest departure', 'Latest departure', 'Earliest arrival', 'Latest arrival']) await sameKeys(page, n, true);
});

test('the same keys: the flyby chain’s dates', async ({ page }) => {
  await fresh(page);
  await openWindow(page, 'planner');
  await page.getByRole('tab', { name: 'Flyby chain' }).click();
  for (const n of [1, 2, 3]) await sameKeys(page, `Stop ${n} date`, true);
});

test('the same keys: the start of a flight in orbit', async ({ page }) => {
  await fresh(page);
  await page.evaluate(() => { const { editor, store } = (window as any).sendit; editor.setStateStart('earth', store.get().plan.epoch + 0.25, [7e6, 0, 0, 0, 7500, 0]); });
  await openWindow(page, 'launch');
  await sameKeys(page, 'Start of the flight', false);
});

test('a separation has it too', async ({ page }) => {
  await fresh(page, 'lunar-flyby');
  await page.evaluate(() => { const { editor, store } = (window as any).sendit; editor.addSeparation(30000); store.set({ selectedNode: null, selectedSeparation: 0 }); });
  await settled(page);
  await openWindow(page, 'burn');
  await sameKeys(page, 'Separation time', false);
});

test('a click picks the part, the clock switches without changing the time, a held button is one step to undo', async ({ page }) => {
  await fresh(page);
  const t0 = 4000.123456;
  await page.evaluate((t) => { const e = (window as any).sendit.editor; e.addNode(t, { kind: 'orbital', body: 'earth' }, [600, 0, 0]); e.setIgnition(0, t); }, t0);
  await settled(page);
  await openWindow(page, 'burn');
  const i = field(page, 'Ignition time'), r = row(page, 'Ignition time');
  const time = () => stored(page, 'Ignition time');
  await expect(i).toHaveValue('T+0d 01:06:40.1');
  await expect(r.locator('.ui-time-cal'), 'no calendar for a T+').toBeHidden();
  // The clock's name after the value: MET, UTC, TDB.
  const clock = r.locator('.ui-time-clock');
  await expect(clock).toHaveText('MET');
  await clock.click();
  await expect(clock).toHaveText('UTC');
  await expect(i).toHaveValue(/^2027-01-10 \d\d:\d\d:\d\d\.\d$/);
  await expect(r.locator('.ui-time-cal')).toBeVisible();
  expect(await time()).toBeCloseTo(t0, 6);
  // The day, by a click on it (right-aligned text: measured from its end).
  const at = async (from: number) => {
    const x = await i.evaluate((e: HTMLInputElement, k) => {
      const s = getComputedStyle(e), m = document.createElement('span');
      m.textContent = e.value.slice(k);
      Object.assign(m.style, { position: 'fixed', whiteSpace: 'pre', fontFamily: s.fontFamily, fontSize: s.fontSize, fontWeight: s.fontWeight, fontVariantNumeric: s.fontVariantNumeric, letterSpacing: s.letterSpacing });
      document.body.append(m);
      const w = m.getBoundingClientRect().width;
      m.remove();
      return e.clientWidth - parseFloat(s.paddingRight) - w;
    }, from);
    await i.click({ position: { x, y: 10 } });
  };
  await at(9);
  await expect.poll(() => marked(page)).toBe('10');
  await expect(r.locator('.ui-step-amount')).toHaveText('1 day');
  await page.keyboard.press('ArrowUp');
  expect(await time()).toBeCloseTo(t0 + DAY, 6);
  await page.keyboard.press('ArrowDown');
  expect(await time()).toBeCloseTo(t0, 6);
  await at(15);
  await expect(r.locator('.ui-step-amount')).toHaveText('1 min');
  // Typed over the part marked, then Enter.
  await expect.poll(() => marked(page)).toMatch(/^\d\d$/);
  const shown = await i.inputValue();
  await page.keyboard.type('59');
  await page.keyboard.press('Enter');
  await expect(i).toHaveValue(`${shown.slice(0, 14)}59${shown.slice(16)}`);
  // Held: one step to undo.
  await page.evaluate(() => (window as any).sendit.editor.sealHistory());
  const [n, t1] = [await undos(page), await time()];
  await r.locator('.ui-step-btn.inc').hover();
  await page.mouse.down();
  await repeats(r.locator('.ui-step-btn.inc'), 4);
  await page.mouse.up();
  expect(await time()).toBeGreaterThan(t1 + 200);
  expect(await undos(page)).toBe(n + 1);
  // The label dragged: a step for every 12 px.
  await page.evaluate(() => (window as any).sendit.editor.sealHistory());
  const t2 = await time();
  const b = (await r.locator('.ui-step-label').boundingBox())!;
  await page.mouse.move(b.x + 10, b.y + 8);
  await page.mouse.down();
  await page.mouse.move(b.x + 46, b.y + 8, { steps: 6 });
  await page.mouse.up();
  await expect.poll(time).toBeCloseTo(t2 + 180, 5);
  expect(await undos(page)).toBe(n + 2);
});

test('the calendar: by keyboard and by mouse, on the screen, the time of day kept', async ({ page }) => {
  await fresh(page);
  await openWindow(page, 'launch');
  await field(page, 'Liftoff').fill('2027-01-10 20:23:04');
  await field(page, 'Liftoff').press('Enter');
  const open = page.getByRole('button', { name: 'Liftoff: calendar' });
  const cal = page.getByRole('dialog', { name: 'Liftoff: calendar' });
  const day = (name: string) => cal.getByRole('button', { name, exact: true });
  await open.click();
  await expect(day('January 10, 2027')).toBeFocused();
  await expect(cal).toContainText('Days in UTC');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('PageDown');
  await page.keyboard.press('Shift+PageDown');
  await expect(day('February 17, 2028')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(cal).toHaveCount(0);
  await expect(open).toBeFocused();
  await expect(field(page, 'Liftoff')).toHaveValue('2028-02-17 20:23:04');
  // Decades away: the year typed.
  await open.click();
  await cal.getByRole('textbox', { name: 'Year' }).fill('2061');
  await cal.getByRole('textbox', { name: 'Year' }).press('Enter');
  await cal.getByLabel('Month', { exact: true }).selectOption('July');
  await day('July 28, 2061').click();
  await expect(field(page, 'Liftoff')).toHaveValue('2061-07-28 20:23:04');
  // Escape closes it and not the window; so does a press elsewhere, or on its button.
  await open.click();
  await page.keyboard.press('Escape');
  await expect(cal).toHaveCount(0);
  await expect(windowOf(page, 'launch')).toBeVisible();
  await open.click();
  await open.click();
  await expect(cal).toHaveCount(0);
  await open.click();
  await page.locator('.float-win[data-panel="launch"] .fw-title').click();
  await expect(cal).toHaveCount(0);
  await expect(field(page, 'Liftoff')).toHaveValue('2061-07-28 20:23:04');
  // Low on the screen it opens upward, wholly in view and over its window.
  await closeWindow(page, 'launch');
  await page.setViewportSize({ width: 1000, height: 620 });
  await openWindow(page, 'planner');
  await unfold(windowOf(page, 'planner'), 'Dates');
  await row(page, 'Latest arrival').getByRole('button', { name: /calendar/ }).click();
  // A scroll told of only now (as when the button was scrolled to) moves it along and does not close it.
  await windowOf(page, 'planner').locator('.pl-scroll:visible').evaluate((e) => { e.scrollTop -= 30; });
  await page.waitForTimeout(200);
  const box = (await page.getByRole('dialog', { name: 'Latest arrival: calendar' }).boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(1000);
  expect(box.y + box.height).toBeLessThanOrEqual(620);
});

test('the time cursor’s field follows the clock, and waits for someone typing in it', async ({ page }) => {
  await fresh(page);
  await openWindow(page, 'map');
  await unfold(windowOf(page, 'map'), 'Time cursor');
  const i = field(page, 'Time at the cursor');
  const move = (t: number) => page.evaluate((x) => { const { store } = (window as any).sendit; store.set({ t: store.get().plan.epoch + x }); }, t);
  await move(3600);
  await expect(i).toHaveValue('T+0d 01:00:00');
  await i.focus();
  await move(7200);
  await expect(i).toHaveValue('T+0d 02:00:00');
  expect(await marked(page), 'the part stays marked').toBe('00');
  await i.fill('T+3h');
  await move(9000);
  await expect(i).toHaveValue('T+3h');
  await i.press('Enter');
  await expect(i).toHaveValue('T+0d 03:00:00');
  await page.getByRole('button', { name: 'J2000', exact: true }).click();
  await mode(page, 'tdb');
  await expect(i).toHaveValue('2000-01-01 12:00:00');
});

test('past the leap seconds known today a UTC looks the same, and its tooltip says that it is a prediction', async ({ page }) => {
  await fresh(page);
  await openWindow(page, 'launch');
  await mode(page, 'utc');
  const clocks = { top: page.locator('.tb-met'), timeline: page.locator('.scrub-met'), liftoff: row(page, 'Liftoff').locator('.ui-time-clock') };
  for (const [year, predicted] of [[2027, false], [2029, true]] as const) { // (the table ends in July 2027)
    const i = field(page, 'Liftoff');
    await i.fill(`${year}-01-10 12:00:00`);
    await page.keyboard.press('Enter');
    await settled(page);
    await page.mouse.move(800, 500);
    await clocks.liftoff.hover(); // (its tooltip is worked out as the pointer comes in)
    for (const [name, clock] of Object.entries(clocks)) {
      await expect(clock, `${name} ${year}`).toHaveText(name === 'liftoff' ? 'UTC' : new RegExp(`^${year}-01-\\d\\d \\d\\d:\\d\\d:\\d\\d UTC$`));
      if (predicted) await expect(clock, `${name} ${year}`).toHaveAttribute('title', /UTC this far ahead is a prediction/);
      else await expect(clock, `${name} ${year}`).not.toHaveAttribute('title', /prediction/);
    }
    expect(await page.locator('body').innerText()).not.toContain('UTC*');
  }
});
