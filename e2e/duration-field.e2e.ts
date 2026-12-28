/**
 * The one control for a length of time (duration-field.ts): the same keys do the same in every place it stands, looking
 * at a length never changes it, a burst is one step to undo, and it stops at its limits and says so.
 */
import { repeats } from './held';
import { expect, test, type Locator, type Page } from './test';
import { flightLength, openFlightLength, openWindow, unfold, windowOf } from './windows';

const BASE = 'http://localhost:4173';
const DAY = 86400;
const SHOTS = process.env.DURATION_SHOTS;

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

const FLIGHT = 'Flight length', DRAWN = 'Time drawn after the last burn', SEARCH = 'Search range';
const field = (page: Page, name: string): Locator => page.locator(`input[aria-label="${name}"]`);
const row = (page: Page, name: string): Locator => page.locator('.ui-duration', { has: field(page, name) });
const said = (page: Page, name: string): Locator => row(page, name).locator('.ui-time-said');
const undos = (page: Page): Promise<number> => page.evaluate(() => (window as any).sendit.editor.history.past.length);
const seal = (page: Page) => page.evaluate(() => (window as any).sendit.editor.sealHistory());
const flight = (page: Page): Promise<number> => page.evaluate(() => (window as any).sendit.store.get().plan.duration);
const setFlight = (page: Page, t: number) => page.evaluate((x) => (window as any).sendit.editor.setDuration(x), t);
const shot = async (page: Page, name: string, win: 'length' | 'map' | 'planner') => {
  if (!SHOTS) return;
  await page.screenshot({ path: `${SHOTS}/${name}.png` });
  await (win === 'length' ? flightLength(page) : windowOf(page, win)).screenshot({ path: `${SHOTS}/${name}-window.png` });
};
/** The length a field stands for, s, from what holds it. */
const HELD: Record<string, (page: Page) => Promise<number>> = {
  [FLIGHT]: flight,
  [DRAWN]: (page) => page.evaluate(() => JSON.parse(localStorage.getItem('sendit.view.v1') ?? '{}').spanDays * 86400),
  [SEARCH]: async (page) => Number(/search ± (\d+) days/.exec((await windowOf(page, 'planner').locator('.pl-chain .ui-fold-note').first().textContent())!)![1]) * DAY,
};

/** The keys that are the same everywhere, with the day picked. */
async function sameKeys(page: Page, name: string): Promise<void> {
  const i = field(page, name), read = () => HELD[name](page);
  await i.focus();
  await page.keyboard.press('ArrowLeft'); // (the day, whatever part it began with)
  await expect(row(page, name).locator('.ui-step-amount')).toHaveText('1 day');
  const [text, t] = [await i.inputValue(), await read()];
  await i.blur();
  expect(await read(), `${name}: looked at only`).toBe(t);
  await i.focus();
  await page.keyboard.press('ArrowUp');
  await expect.poll(read, `${name}: up`).toBeCloseTo(t + DAY, 5);
  await page.keyboard.press('Shift+ArrowUp');
  await expect.poll(read, `${name}: ten with Shift`).toBeCloseTo(t + 11 * DAY, 5);
  await row(page, name).locator('.ui-step-btn.dec').click();
  await expect.poll(read, `${name}: the button`).toBeCloseTo(t + 10 * DAY, 5);
  await expect(i, 'the button leaves the focus where the part shows').toBeFocused();
  await page.keyboard.press('Shift+ArrowDown');
  await expect.poll(read, `${name}: and back`).toBeCloseTo(t, 5);
  await expect(i).toHaveValue(text);
  // The wheel: a notch is a step while the field has the focus, and nothing without it.
  await i.hover();
  await page.mouse.wheel(0, -120);
  await expect.poll(read, `${name}: the wheel, up`).toBeCloseTo(t + DAY, 5);
  await page.mouse.wheel(0, 120);
  await expect.poll(read, `${name}: the wheel, down`).toBeCloseTo(t, 5);
  await i.blur();
  await page.mouse.wheel(0, -120);
  await page.waitForTimeout(150);
  expect(await read(), `${name}: the wheel without the focus`).toBeCloseTo(t, 5);
  await i.focus();
  // Junk says so; the first Escape takes it back.
  await i.fill('soon');
  await page.keyboard.press('Enter');
  await expect(said(page, name), name).toContainText('Not a length of time');
  await expect(i).toHaveAttribute('aria-invalid', 'true');
  await page.keyboard.press('Escape');
  await expect(i).toHaveValue(text);
  await expect(said(page, name)).toBeHidden();
  // A number alone is days; the forms with units read too.
  await i.fill('25');
  await page.keyboard.press('Enter');
  await expect.poll(read, `${name}: days`).toBeCloseTo(25 * DAY, 5);
  await i.fill('2d 240h');
  await page.keyboard.press('Enter');
  await expect.poll(read, `${name}: with units`).toBeCloseTo(12 * DAY, 5);
}

test('the same keys in every place a length of time is set', async ({ page }) => {
  await fresh(page);
  await openFlightLength(page);
  await sameKeys(page, FLIGHT);
  await shot(page, 'launch', 'length');

  await openWindow(page, 'map');
  await unfold(windowOf(page, 'map'), 'Flight path');
  await expect(row(page, DRAWN)).toBeHidden();
  await page.locator('.span-sel').selectOption('time');
  await expect(field(page, DRAWN)).toHaveValue('1d 00h 00m');
  await sameKeys(page, DRAWN);
  await field(page, DRAWN).fill('0.25');
  await field(page, DRAWN).press('Enter');
  await expect(field(page, DRAWN)).toHaveValue('0d 06h 00m');
  await shot(page, 'map', 'map');

  await openWindow(page, 'planner');
  await page.getByRole('tab', { name: 'Flyby chain' }).click();
  await unfold(windowOf(page, 'planner'), 'Budget, colors and search');
  await expect(field(page, SEARCH)).toHaveValue('± 60d');
  await sameKeys(page, SEARCH);
  await shot(page, 'planner', 'planner');
  await field(page, SEARCH).fill('400');
  await field(page, SEARCH).press('Enter');
  await expect(field(page, SEARCH)).toHaveValue('± 365d');
  await expect(said(page, SEARCH)).toHaveText('365 days is the longest it can be.');
  await shot(page, 'planner-limit', 'planner');
  await field(page, SEARCH).fill('15');
  await field(page, SEARCH).press('Enter');
  await field(page, SEARCH).press('Shift+ArrowDown');
  await expect(field(page, SEARCH)).toHaveValue('± 10d');
  await expect(said(page, SEARCH)).toHaveText('10 days is the shortest it can be.');
});

test('the flight’s length: what is not shown is kept, a held button, a drag and an entry are each one step to undo', async ({ page }) => {
  await fresh(page);
  const odd = 3 * DAY + 5 * 3600 + 12.25;
  await setFlight(page, odd);
  await openFlightLength(page);
  const i = field(page, FLIGHT), r = row(page, FLIGHT);
  await expect(i).toHaveValue('3d 05h 00m');
  await i.focus();
  await page.keyboard.press('Enter');
  expect(await flight(page), 'looked at only').toBe(odd);
  await i.focus();
  await page.keyboard.press('ArrowRight');
  await expect(r.locator('.ui-step-amount')).toHaveText('1 h');
  expect(await page.evaluate(() => { const e = document.activeElement as HTMLInputElement; return e.value.slice(e.selectionStart!, e.selectionEnd!); })).toBe('05');
  await shot(page, 'launch-part-picked', 'length');
  await page.keyboard.press('ArrowUp');
  expect(await flight(page)).toBe(odd + 3600);
  // Held.
  await seal(page);
  let n = await undos(page);
  await r.locator('.ui-step-btn.inc').hover();
  await page.mouse.down();
  await repeats(r.locator('.ui-step-btn.inc'), 6);
  await page.mouse.up();
  expect(await flight(page)).toBeGreaterThan(odd + 5 * 3600);
  expect(await undos(page)).toBe(n + 1);
  // The label dragged: a step for every 12 px.
  await seal(page);
  const t = await flight(page);
  const b = (await r.locator('.ui-step-label').boundingBox())!;
  await page.mouse.move(b.x + 5, b.y + 8);
  await page.mouse.down();
  await page.mouse.move(b.x + 41, b.y + 8, { steps: 6 });
  await page.mouse.up();
  await expect.poll(() => flight(page)).toBeCloseTo(t + 3 * 3600, 5);
  expect(await undos(page)).toBe(n + 2);
  // Typed: to the bit what a number of days is.
  await i.fill('3');
  await i.press('Enter');
  expect(await flight(page)).toBe(3 * DAY);
  expect(await undos(page)).toBe(n + 3);
  // Sandbox: no mission maximum, only the longest a plan can be.
  await expect(flightLength(page).locator('.flight-length-note:not(.early)')).toHaveText('Sandbox: up to 40 years (long flights take longer to replay).');
  await i.fill('20000');
  await i.press('Enter');
  expect(await flight(page)).toBe(40 * 365.25 * DAY);
  await i.fill('3');
  await i.press('Enter');
  // The jumps.
  n = await undos(page);
  await page.getByRole('button', { name: 'Double the flight length' }).click();
  expect(await flight(page)).toBe(6 * DAY);
  await page.getByRole('button', { name: 'Halve the flight length' }).click();
  expect(await flight(page)).toBe(3 * DAY);
  expect(await undos(page)).toBe(n + 2);
  await expect(page.getByRole('button', { name: 'Flight length: the mission maximum' })).toBeDisabled();
  await page.evaluate(() => (window as any).sendit.editor.undo());
  await expect(i).toHaveValue('6d 00h 00m');
});

test('the flight’s length stops at the mission’s maximum, however it is set, and above zero', async ({ page }) => {
  await fresh(page, 'geo-from-leo'); // at most 6 days
  await openFlightLength(page);
  const i = field(page, FLIGHT), most = '6 days is this mission’s maximum.';
  await expect(i).toHaveValue('6d 00h 00m');
  const n = await undos(page);
  await i.focus();
  await page.keyboard.press('ArrowUp');
  await expect(said(page, FLIGHT)).toHaveText(most);
  await shot(page, 'launch-limit', 'length');
  expect(await undos(page), 'nothing changed').toBe(n);
  await i.fill('4');
  await i.press('Enter');
  await expect(said(page, FLIGHT)).toBeHidden();
  await page.getByRole('button', { name: 'Double the flight length' }).click();
  await expect(said(page, FLIGHT)).toHaveText(most);
  expect(await flight(page)).toBe(6 * DAY);
  await i.fill('2');
  await i.press('Enter');
  await i.fill('10');
  await i.press('Enter');
  await expect(i).toHaveValue('6d 00h 00m');
  await expect(said(page, FLIGHT), 'said also once Enter has left the field').toHaveText(most);
  await i.fill('0');
  await i.press('Enter');
  await expect(said(page, FLIGHT)).toContainText('Not a length of time');
  await shot(page, 'launch-error', 'length');
  await i.press('Escape');
  await i.fill('5h');
  await i.press('Enter');
  await i.focus();
  await page.keyboard.press('ArrowDown');
  await expect(i).toHaveValue('0d 00h 01m');
  await expect(said(page, FLIGHT)).toHaveText('1 min is the shortest it can be.');
  await page.getByRole('button', { name: 'Flight length: the mission maximum' }).click();
  expect(await flight(page)).toBe(6 * DAY);
});

test('a flight begun cannot be made to end before now', async ({ page }) => {
  await fresh(page);
  await setFlight(page, 3 * DAY);
  await settled(page);
  await page.evaluate((now) => { const { store } = (window as any).sendit, { plan } = store.get(); store.set({ now, plan: { ...plan, now } }); }, 2 * DAY);
  await openFlightLength(page);
  const i = field(page, FLIGHT);
  await i.fill('1');
  await i.press('Enter');
  await expect(i).toHaveValue('3d 00h 00m');
  expect(await flight(page)).toBe(3 * DAY);
  expect(await page.evaluate(() => (window as any).sendit.store.get().notice)).toBe('The flight cannot end before now.');
});
