/**
 * A start in orbit that came with the plan (a shared link, the saved work) and not from the fields of the Launch window
 * (editor-ui.ts StartPanel): the fields say what orbit it is, looking at them changes nothing, and changing one of them
 * leaves the rest of the orbit as it was (#300).
 */
import { expect, test, type Locator, type Page } from './test';
import { hear } from './said';
import { openWindow } from './windows';

const BASE = 'http://localhost:4173';

test.skip(({ browserName }) => browserName !== 'chromium', 'UI spec runs in Chromium');
test.use({ viewport: { width: 1600, height: 1000 } });

/** The page is there; a start is looked at and changed, never waited for to be flown. */
const ready = (page: Page) => page.waitForFunction(() => !!(window as any).sendit?.store.get().plan, null, { timeout: 120_000 });
const field = (page: Page, name: string): Locator => page.locator(`input[aria-label^="${name}"]:visible`);
const start = (page: Page): Promise<{ center: string; state: number[] }> => page.evaluate(() => (window as any).sendit.store.get().plan.start);
const undos = (page: Page): Promise<number> => page.evaluate(() => (window as any).sendit.editor.history.past.length);
const undo = (page: Page) => page.evaluate(() => (window as any).sendit.editor.undo());

/** Open the page by a link to the sandbox with this start, as another player would. */
async function open(page: Page, center: string, state: number[]): Promise<void> {
  await page.goto(`${BASE}/`);
  await ready(page);
  await page.evaluate(({ center, state }) => {
    const { editor, store } = (window as any).sendit;
    editor.selectMission('sandbox');
    editor.setStateStart(center, store.get().plan.epoch, state);
  }, { center, state });
  // (The address follows the plan.)
  await expect.poll(async () => (await page.evaluate(() => location.hash)).length).toBeGreaterThan(20);
  const link = await page.evaluate(() => (window as any).sendit.shareUrl());
  await page.evaluate(() => localStorage.clear());
  await page.goto('about:blank');
  await page.goto(link);
  await ready(page);
  await openWindow(page, 'launch');
  expect(await start(page), 'the start as it was sent').toEqual({ kind: 'state', center, state });
}
async function type(i: Locator, text: string): Promise<void> {
  await i.fill(text);
  await i.press('Enter');
}
const NAMES = ['Periapsis altitude', 'Apoapsis altitude', 'Inclination to the body equator', 'Longitude of ascending node', 'Argument of periapsis', 'True anomaly at start'];
const shown = (page: Page): Promise<string[]> => Promise.all(NAMES.map((n) => field(page, n).inputValue()));

/** A geostationary transfer orbit, to numbers no field would have given. */
const GTO = [-4811234.56789, 4433221.10987, 1234567.89012, -5912.3456789, -7123.4567891, 1812.3456789];

test('a shared orbit: its own numbers in the fields, one changed keeps the others, and undo gives it back', async ({ page }) => {
  await open(page, 'earth', GTO);
  const was = await shown(page);
  // (As the line under the fields has it, which reads the plan.)
  await expect(page.locator('.orbit-box')).toContainText(`inc ${Number(was[2]).toFixed(2)}°`);
  expect(was).not.toContain('300');
  const n = await undos(page);
  // Looked at, and the same typed again: nothing changes.
  for (const name of NAMES) {
    const i = field(page, name);
    await i.focus();
    await type(i, await i.inputValue());
  }
  expect(await undos(page), 'only looked at').toBe(n);
  expect((await start(page)).state).toEqual(GTO);
  // The node turned by 10°.
  const lan = field(page, 'Longitude of ascending node');
  await type(lan, '200');
  await expect(lan).toHaveValue('200.0');
  const now = await shown(page);
  expect(now.filter((_, k) => k !== 3), 'the other five').toEqual(was.filter((_, k) => k !== 3));
  const s = (await start(page)).state;
  for (const o of [0, 3]) expect(Math.hypot(s[o], s[o + 1], s[o + 2])).toBeCloseTo(Math.hypot(GTO[o], GTO[o + 1], GTO[o + 2]), 5);
  await undo(page);
  expect((await start(page)).state).toEqual(GTO);
  expect(await shown(page)).toEqual(was);
  await page.evaluate(() => (window as any).sendit.editor.redo());
  expect(await shown(page)).toEqual(now);
});

test('a round orbit over the equator, a start later and another body: nothing it does not say is changed', async ({ page }) => {
  const r = 6778137, v = 7668.5; // (nearly round: it has a periapsis, a few km down)
  const ISH = [0, r, 0, -v, 0, 0];
  await open(page, 'earth', ISH);
  // The start moved: the very same state, later.
  const epoch = () => page.evaluate(() => (window as any).sendit.store.get().plan.epoch);
  const t = await epoch();
  await page.locator('input[aria-label="Start of the flight"]').focus();
  await page.keyboard.press('ArrowUp');
  expect(await epoch()).toBe(t + 60);
  expect((await start(page)).state).toEqual(ISH);
  // Each number to where it is and back: the same orbit, but for rounding.
  for (const name of NAMES) {
    const i = field(page, name);
    await i.focus();
    await i.press('ArrowUp');
    await i.press('ArrowDown');
    await i.blur();
  }
  const s = (await start(page)).state;
  for (const k of [0, 1, 2]) expect(s[k]).toBeCloseTo(ISH[k], 4);
  for (const k of [3, 4, 5]) expect(s[k]).toBeCloseTo(ISH[k], 7);
  // About the Moon: the same altitudes and angles there.
  const was = await shown(page);
  await page.locator('select[title="Body the orbit is about"]').selectOption('moon');
  expect((await start(page)).center).toBe('moon');
  expect(await shown(page)).toEqual(was);
});

test('an unbound start: its apoapsis is empty, and it stays unbound when another number changes', async ({ page }) => {
  const FAST = [7e6, 0, 0, 0, 11000, 4000];
  await open(page, 'earth', FAST);
  const [, apo, inc] = await shown(page);
  expect(apo).toBe('');
  const speed = async () => { const { state: s } = await start(page); return Math.hypot(s[3], s[4], s[5]); };
  const v = await speed();
  await type(field(page, NAMES[2]), String(Number(inc) + 10));
  expect((await start(page)).state).not.toEqual(FAST);
  expect(await speed()).toBeCloseTo(v, 6);
  // An anomaly it never reaches is not taken, and the plan stays.
  const { state } = await start(page), n = await undos(page);
  const heard = await hear(page.locator('.ui-number', { has: field(page, NAMES[5]) }).locator('.ui-number-said'));
  await type(field(page, NAMES[5]), '179');
  await heard('never gets there');
  expect((await start(page)).state).toEqual(state);
  expect(await undos(page)).toBe(n);
  // Given an apoapsis, it comes back.
  await type(field(page, NAMES[1]), '35786');
  expect(await shown(page)).toContain('35786');
  await expect(page.locator('.orbit-box')).toContainText('Ap 35,786 km alt');
});

test('the saved work after a reload, and another mission: the orbit is the plan’s, not one seen before', async ({ page }) => {
  await open(page, 'moon', [2e6, 1e5, 0, 0, 300, 1500]);
  const was = await shown(page);
  // Made with the fields: the numbers typed are there again.
  await type(field(page, NAMES[0]), '120');
  await type(field(page, NAMES[1]), '450.5');
  await type(field(page, NAMES[2]), '86.25');
  const typed = await shown(page), made = await start(page);
  expect(typed).toEqual(['120', '450.5', '86.25', ...was.slice(3)]);
  await page.goto('about:blank');
  await page.goto(`${BASE}/`);
  await ready(page);
  await openWindow(page, 'launch');
  expect(await start(page)).toEqual(made);
  expect(await shown(page)).toEqual(typed);
  // Another mission and back to the sandbox: a start in orbit begins with the defaults again.
  await page.evaluate(() => { const { editor } = (window as any).sendit; editor.selectMission('lunar-flyby'); editor.selectMission('sandbox'); });
  await page.locator('select[title="How the flight starts"]').selectOption('state');
  expect(await shown(page)).toEqual(['300', '300', '0.0', '0.0', '0.0', '0.0']);
  expect((await start(page)).center).toBe('earth');
});
