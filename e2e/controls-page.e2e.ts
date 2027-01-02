/**
 * The shared controls page (/controls.html, src/controls/): every shared control is on it and works, it loads none of
 * the game's engine, and it leaves what the game keeps in localStorage alone.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { answer } from './ask';
import { measure } from './orbit-map';
import { expect, test, type BrowserContext, type Locator, type Page } from './test';

const BASE = 'http://localhost:4173';
const WINDOW_CSS = readFileSync(fileURLToPath(new URL('../src/app/window.css', import.meta.url)), 'utf8');

test.skip(({ browserName }) => browserName !== 'chromium', 'UI spec runs in Chromium');
test.use({ viewport: { width: 1600, height: 1000 } });

let errors: string[] = [];
test.beforeEach(async ({ page }) => {
  errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(e.message));
});
test.afterEach(() => expect(errors).toEqual([]));

const item = (page: Page, name: string): Locator => page.getByRole('article', { name, exact: true });
const field = (page: Page, name: string): Locator => page.getByRole('textbox', { name, exact: true });
/** The line of an example a control is on. */
const line = (page: Page, control: Locator): Locator => page.locator('.cx-line', { has: control });
const holds = (page: Page, control: Locator): Locator => line(page, control).locator('.cx-holds b');
/** What the site really keeps (the page itself sees a storage of its own). */
const stored = async (context: BrowserContext) => (await context.storageState()).origins.find((o) => o.origin === BASE)?.localStorage.sort((a, b) => a.name.localeCompare(b.name));

async function open(page: Page): Promise<void> {
  await page.goto(`${BASE}/controls.html`);
  await expect(page.frameLocator('.cx-frame').locator('.float-win')).toHaveCount(2);
}

test('loads without the engine, the textures or the map, and asks not to be indexed', async ({ page }) => {
  const urls: string[] = [];
  page.on('request', (r) => urls.push(r.url()));
  await open(page);
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', 'noindex');
  expect(urls.filter((u) => /wasm|worker|texture|three|\.bin|\.webp|\/main-/i.test(new URL(u).pathname) && !u.startsWith('data:'))).toEqual([]);
  expect(await page.locator('canvas').count()).toBe(0);
  // Each entry of the list goes to a section.
  const to = await page.locator('.cx-nav > a').evaluateAll((all) => all.map((a) => a.getAttribute('href')!));
  expect(to.length).toBeGreaterThan(8);
  for (const id of to) await expect(page.locator(id)).toHaveCount(1);
});

test('every shared control of window.css is on the page', async ({ page }) => {
  // `ui-time` of `.ui-time-box`: a control, not its parts.
  const families = [...new Set([...WINDOW_CSS.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/\.(ui-[a-z0-9]+)/g)].map((m) => m[1]))];
  expect(families).toContain('ui-btn');
  await open(page);
  const seen = new Set<string>();
  const look = async () => {
    for (const c of await page.evaluate(() => [...document.querySelectorAll('[class*="ui-"]')].flatMap((e) => [...e.classList]))) seen.add(c.split('-').slice(0, 2).join('-'));
  };
  await look();
  await item(page, 'TimeField').getByRole('button', { name: 'Departure day: calendar' }).click();
  await look();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Flight length…' }).click();
  await look();
  await item(page, 'Dropdown').getByRole('button', { name: 'Show' }).first().click();
  await expect(page.getByRole('listbox')).toBeVisible();
  await look();
  expect(families.filter((f) => !seen.has(f)), 'window.css has a shared control that src/controls/page.ts does not show: add it there').toEqual([]);
});

test('times, lengths, numbers and Δv step, take what is typed, and say what they do not', async ({ page }) => {
  await open(page);
  const start = field(page, 'Start of the flight');
  const t0 = Number(await holds(page, start).textContent());
  await page.getByRole('button', { name: 'Start of the flight: +1 min' }).click();
  await expect(holds(page, start)).toHaveText(String(t0 + 60));
  // The clock is the page's own choice; it changes no time.
  const burn = field(page, 'Burn center');
  await expect(burn).toHaveValue('T+1d 02:03:04.5');
  await item(page, 'TimeField').getByRole('button', { name: 'UTC', exact: true }).first().click();
  await expect(burn).toHaveValue(/^2027-01-11 15:01:5/);
  await expect(holds(page, burn)).toHaveText('93784.5');
  // A day from the calendar.
  await page.getByRole('button', { name: 'Departure day: calendar' }).click();
  await page.getByRole('button', { name: 'May 20, 2031' }).click();
  await expect(field(page, 'Departure day')).toHaveValue('2031-05-20');

  const length = field(page, 'Flight length');
  await length.fill('2d 4h');
  await length.press('Enter');
  await expect(holds(page, length)).toHaveText('187200');
  await item(page, 'DurationField').getByRole('button', { name: 'Max' }).click();
  await expect(length).toHaveValue('400d 00h 00m');

  const az = field(page, 'Launch azimuth, degrees');
  await page.getByRole('button', { name: 'Launch azimuth: +1°' }).click();
  await expect(holds(page, az)).toHaveText('0');
  const thrust = field(page, 'Thrust, kN');
  await thrust.fill('0');
  await thrust.press('Enter');
  await expect(line(page, thrust).locator('.ui-number-said').first()).toHaveText('It has to be more than 0 kN.');
  await thrust.press('Escape');
  await expect(thrust).toHaveValue('981');

  const normal = field(page, 'Normal delta-v, m/s');
  const tuner = item(page, 'Tuner and StepChoice'), sizes = page.getByRole('group', { name: 'Step size, m/s' });
  await expect(sizes.getByRole('button')).toHaveText(['0.001', '0.01', '0.1', '1', '10']);
  await expect(sizes.getByRole('button', { name: '1', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await sizes.getByRole('button', { name: '0.001', exact: true }).click();
  await expect(line(page, sizes).locator('.cx-holds b')).toHaveText('0.001 m/s');
  const up = page.getByRole('button', { name: 'Normal: +0.001 m/s' });
  await up.click();
  await up.click({ modifiers: ['Shift'] });
  await expect(holds(page, normal)).toHaveText('0.011');
  await expect(normal).toHaveValue('0.011');
  expect(await tuner.locator('.ui-step-amount').evaluateAll((es) => es.filter((e) => e.scrollWidth > e.clientWidth).length), 'the size fits between the buttons').toBe(0);
  await tuner.getByRole('button', { name: 'Normal: set to zero' }).click();
  await sizes.getByRole('button', { name: '10', exact: true }).click();
  await page.getByRole('button', { name: 'Normal: +10 m/s' }).click();
  await expect(holds(page, normal)).toHaveText('10');
  // Sideways on its label: a step for every 12 px.
  const label = line(page, normal).locator('.ui-step-label');
  await label.scrollIntoViewIfNeeded();
  const box = (await label.boundingBox())!;
  await page.mouse.move(box.x + 20, box.y + 8);
  await page.mouse.down();
  await page.mouse.move(box.x + 45, box.y + 8, { steps: 5 });
  await page.mouse.up();
  await expect(holds(page, normal)).toHaveText('30');
});

test('the states are the fields’ own', async ({ page }) => {
  await open(page);
  const states = page.getByRole('article', { name: 'Its states' });
  await expect(states).toHaveCount(3);
  for (let k = 0; k < 3; k++) {
    const s = states.nth(k);
    const said = s.locator('.ui-time-said, .ui-number-said').filter({ hasText: /./ });
    await expect(said).toHaveCount(2);
    await expect(s.getByRole('textbox', { name: 'Refused (example)' })).toHaveAttribute('aria-invalid', 'true');
    await expect(s.locator('input:disabled')).toHaveCount(1);
    await s.getByRole('button', { name: 'Show' }).first().click();
    const picked = s.getByRole('textbox', { name: 'Picked (example)' });
    await expect(picked).toBeFocused();
    // A part of the text is marked, not all of it.
    await expect.poll(() => picked.evaluate((i: HTMLInputElement) => i.selectionEnd! > i.selectionStart! && i.selectionEnd! - i.selectionStart! < i.value.length)).toBe(true);
  }
});

test('on is light, and turning something on or off moves nothing', async ({ page }) => {
  await open(page);
  const box = (l: Locator) => l.evaluate((e) => { const r = e.getBoundingClientRect(); return [r.x, r.y + scrollY, r.width, r.height]; });
  const look = (l: Locator) => l.evaluate((e) => getComputedStyle(e).backgroundColor);
  const buttons = item(page, 'Button');
  const toggle = buttons.getByRole('button', { name: 'Choose', exact: true }).first(), second = buttons.getByRole('button', { name: 'Choose, off at first' });
  const light = await look(toggle), dark = await look(second), primary = await look(buttons.getByRole('button', { name: 'Insert burn' }).first());
  expect(new Set([light, dark, primary]).size).toBe(3);
  const seg = item(page, 'Segmented choice').getByRole('button', { name: 'Medium' });
  const alone = page.getByRole('checkbox', { name: 'Burn 1 enabled' }), row = page.getByRole('checkbox', { name: 'Rotation axis' });
  const tab = item(page, 'Tab strip').getByRole('tab', { name: 'Routes' });
  for (const c of [toggle, second, seg, tab, alone, row]) {
    const [at, was] = [await box(c), await look(c)];
    await c.click();
    await page.mouse.move(0, 0);
    expect(await box(c)).toEqual(at);
    const now = await look(c);
    expect([now, was].filter((x) => x === light), 'light on one side only').toHaveLength(1);
  }
  // A press just beside the box counts.
  const on = await alone.isChecked(), r = (await alone.boundingBox())!;
  await page.mouse.click(r.x - 3, r.y - 3);
  expect(await alone.isChecked()).toBe(!on);
});

test('buttons, choices, texts, folds, questions and windows work, and the player’s storage stays as it was', async ({ page, context }) => {
  // What a player might have (on a page of the site that runs nothing).
  const other = await context.newPage();
  await other.goto(`${BASE}/icons/icon-192.png`);
  await other.evaluate(() => {
    localStorage.setItem('sendit.folds.v1', '{"target-more":true}');
    localStorage.setItem('sendit.windows.v1', '{"burn":{"open":true,"z":3}}');
    localStorage.setItem('sendit.view.v1', '{"animateOrbits":"off","timeMode":"tdb"}');
  });
  const before = await stored(context);
  expect(before?.length).toBeGreaterThanOrEqual(3);
  await open(page);

  const buttons = item(page, 'Button');
  await buttons.getByRole('button', { name: 'Insert burn' }).first().click();
  await expect(buttons.locator('.cx-holds b').first()).toHaveText('Insert burn');
  const seg = item(page, 'Segmented choice');
  await seg.getByRole('button', { name: 'High' }).click();
  await expect(seg.locator('.cx-holds b')).toHaveText('High');
  const tabs = item(page, 'Tab strip'), tab = (name: string) => tabs.getByRole('tab', { name, exact: true });
  await expect(tabs.getByRole('tabpanel', { name: 'Chain' })).toBeVisible();
  await tab('Routes').click();
  await expect(tabs.locator('.cx-holds b')).toHaveText('Routes');
  await tab('Routes').press('ArrowRight');
  await expect(tab('Tisserand Graph')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(tab('Chain')).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('End');
  // One panel shows, named by its tab, and one tab is a stop of the Tab key.
  await expect(tabs.getByRole('tabpanel')).toHaveCount(1);
  await expect(tabs.getByRole('tabpanel', { name: 'Tisserand Graph' })).toHaveText('Where the next pass can go.');
  await expect(tabs.locator('[role="tab"][tabindex="0"]')).toHaveText('Tisserand Graph');
  const select = page.getByRole('combobox', { name: 'Body', exact: true });
  await select.selectOption({ label: 'Mars' });
  await expect(holds(page, select)).toHaveText('Mars');
  const check = item(page, 'Checkbox'), nodes = page.getByRole('checkbox', { name: 'Mark ascending and descending nodes' });
  await check.getByText('Mark ascending and descending nodes').click();
  await expect(nodes).not.toBeChecked();
  await nodes.press('Space');
  await expect(holds(page, nodes)).toHaveText('true');
  await expect(check.locator('input:disabled')).toHaveCount(2);
  const name = field(page, 'Burn name');
  await name.fill('Venus');
  await expect(holds(page, name)).toHaveText('Venus');
  const slider = item(page, 'Slider');
  await slider.getByRole('slider', { name: 'Opacity', exact: true }).press('ArrowRight');
  await expect(slider.locator('.cx-holds b').first()).toHaveText('0.4');
  await expect(slider.locator('.ui-range-value').first()).toHaveText('40%');
  const fold = item(page, 'Fold');
  await fold.getByText('Nodes and passes').click();
  await expect(fold.locator('.cx-holds b').first()).toHaveText('true');
  await expect(fold.getByText('It is still open the next time')).toBeVisible();

  await item(page, 'Popover').getByRole('button').click();
  await expect(page.getByRole('dialog', { name: 'Example popover' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Example popover' })).toHaveCount(0);
  await item(page, 'Question').getByRole('button', { name: 'Discard plan…' }).click();
  await answer(page, true);
  await expect(item(page, 'Question').locator('.cx-holds b')).toHaveText('yes');

  const stage = page.frameLocator('.cx-frame');
  const win = stage.locator('.float-win[data-panel="launch"]');
  await page.locator('.cx-frame').scrollIntoViewIfNeeded(); // (of a window in it, only the frame would scroll)
  const at = (await win.boundingBox())!;
  await page.mouse.move(at.x + 60, at.y + 14);
  await page.mouse.down();
  await page.mouse.move(at.x + 160, at.y + 54, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => Math.round((await win.boundingBox())!.x - at.x)).toBe(100);
  await win.getByRole('button', { name: 'Collapse the Example window' }).click();
  await expect(stage.locator('.cx-stage-holds')).toContainText('collapsed');
  await win.getByRole('button', { name: 'Close example' }).click();
  await expect(win).toHaveCount(0);
  await stage.locator('.toolbar [data-window="launch"]').click();
  await expect(win).toBeVisible();

  expect(await stored(context)).toEqual(before);
});

test('the map of orbits is pointed at, clicked, gone over with the keys and enlarged', async ({ page }) => {
  await open(page);
  const map = item(page, 'Map of orbits'), text = map.locator('.pl-where-text'), pic = map.locator('.pl-where-pic');
  await map.scrollIntoViewIfNeeded();
  await expect(map.locator('.pl-mark[data-ratio="1:1"]')).toBeAttached();
  const [{ at }] = await measure(map.locator('.pl-where'), ['.pl-mark[data-ratio="1:1"]']);
  await page.mouse.move(...at);
  await expect(text).toContainText(/AU, period 22[45] days/);
  await page.mouse.click(...at);
  await expect(map.locator('.cx-holds b')).toHaveText('return:1:1');
  await page.mouse.move(5, 5);
  await expect(text).toContainText('Thick line: one pass of Venus');
  await pic.press('Shift+ArrowRight');
  await pic.press('Enter');
  await expect(map.locator('.cx-holds b')).not.toHaveText('return:1:1');
  // Two of its legs are off the map: at the edge, with why.
  const [low, out] = await measure(map.locator('.pl-where'), ['.pl-map-leg[data-off="left"] circle', '.pl-map-leg[data-off="up"] circle']);
  await page.mouse.move(...low.at);
  await expect(text).toContainText('Off the map: closer to the Sun than it goes');
  await page.mouse.move(...out.at);
  await expect(text).toContainText('Off the map: it leaves the Sun’s pull');
  const was = (await pic.boundingBox())!.height;
  await map.getByRole('button', { name: 'Enlarge' }).click();
  await expect.poll(async () => (await pic.boundingBox())!.height).toBeGreaterThan(was + 100);
  await map.getByRole('button', { name: 'Smaller' }).click();
  await expect.poll(async () => (await pic.boundingBox())!.height).toBe(was);
});

test('the app has no link to it', async ({ page, request }) => {
  await page.goto(`${BASE}/`);
  await expect(page.locator('.tb-help')).toBeVisible();
  await page.locator('.tb-help').click();
  await expect(page.locator('dialog.keys')).toBeVisible();
  expect(await page.content()).not.toContain('controls.html');
  for (const path of ['/', '/check.html', '/credits.html', '/manifest.webmanifest']) expect(await (await request.get(`${BASE}${path}`)).text(), path).not.toContain('controls.html');
  const scripts = await page.locator('script[src], link[rel="modulepreload"]').evaluateAll((all) => all.map((e) => (e as HTMLScriptElement).src || (e as HTMLLinkElement).href));
  for (const s of scripts) expect(await (await request.get(s)).text(), s).not.toContain('controls.html');
});

test('a list entry is picked or opened, reads as picked also out of reach, and a clock goes on to the next one', async ({ page }) => {
  await open(page);
  const list = item(page, 'List entry');
  const options = list.getByRole('radio');
  await expect(options.nth(0)).toBeChecked();
  await options.nth(1).click();
  await expect(options.nth(1)).toBeChecked();
  await expect(options.nth(0)).not.toBeChecked();
  await expect(options.nth(2)).toBeDisabled();
  // Dark text needs the light ground under it: disabled takes neither away.
  const ground = () => options.nth(1).evaluate((e) => getComputedStyle(e).backgroundColor);
  await page.mouse.move(0, 0);
  const was = await ground();
  await options.nth(1).evaluate((e: HTMLButtonElement) => { e.disabled = true; });
  expect(await ground()).toBe(was);

  const row = list.getByRole('button', { name: /Europa/ });
  await row.click();
  await expect(row).toHaveAttribute('aria-expanded', 'true');
  await expect(list).toContainText('What there is to say of Europa.');
  await row.press('Enter');
  await expect(row).toHaveAttribute('aria-expanded', 'false');

  const clock = item(page, 'Clock').getByRole('button');
  await expect(clock).toHaveText('T+1d 02:03:04');
  await clock.click();
  await expect(clock).toContainText('UTC');
});
