/**
 * The list every dropdown opens (src/app/select-list.ts): the app's own, the same in every browser. Its workings are
 * tried on the controls page, which needs no WebGL; then where the app has them: a window, a popover, a dialog.
 */
import { expect, test, type Locator, type Page } from './test';
import { openWindow, unfold, windowOf } from './windows';

const BASE = 'http://localhost:4173';
test.use({ viewport: { width: 1280, height: 800 } });

let errors: string[] = [];
test.beforeEach(({ page }) => {
  errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
});
test.afterEach(() => expect(errors).toEqual([]));

const list = (page: Page) => page.getByRole('listbox');
const option = (page: Page, name: string) => list(page).getByRole('option', { name, exact: true });
const active = (page: Page) => list(page).evaluate((e) => document.getElementById(e.getAttribute('aria-activedescendant') ?? '')?.textContent ?? '');
const color = (l: Locator) => l.evaluate((e) => getComputedStyle(e).backgroundColor);
const box = async (l: Locator) => (await l.boundingBox())!;
const middle = (b: { x: number; y: number; width: number; height: number }) => [b.x + b.width / 2, b.y + b.height / 2] as const;
const changes = (page: Page) => page.evaluate(() => (window as any).changes as string[]);
const focused = (l: Locator) => expect(l).toBeFocused();

/** Three dropdowns of the page's own: a short one, a long one with groups, one with a part that cannot be chosen. */
async function open(page: Page): Promise<{ plain: Locator; long: Locator; some: Locator }> {
  await page.goto(`${BASE}/controls.html`);
  await page.evaluate(() => {
    (window as any).changes = [];
    document.addEventListener('change', (e) => (window as any).changes.push((e.target as HTMLSelectElement).value));
  });
  const by = (name: string) => page.locator(`select[aria-label="${name}"]`);
  await by('Body').scrollIntoViewIfNeeded();
  return { plain: by('Body'), long: by('Body, grouped'), some: by('Body, one not to be had') };
}

test('a press opens it, a press on an option takes it: one change, the focus back, nothing moved', async ({ page }) => {
  const { plain } = await open(page);
  const was = await box(plain);
  await plain.click();
  await expect(list(page)).toBeVisible();
  await expect(list(page)).toHaveAccessibleName('Body');
  await expect(plain).toHaveAttribute('aria-expanded', 'true');
  await expect(option(page, 'Earth')).toHaveAttribute('aria-selected', 'true');
  // The chosen one is light; the one under the pointer a gray of its own.
  await option(page, 'Mars').hover();
  const [chosen, under, rest] = [await color(option(page, 'Earth')), await color(option(page, 'Mars')), await color(option(page, 'Jupiter'))];
  expect(chosen).toBe('rgb(213, 216, 222)');
  expect(new Set([chosen, under, rest]).size).toBe(3);
  const l = await box(list(page));
  expect(l.y).toBeGreaterThanOrEqual(was.y + was.height);
  expect(l.width).toBeGreaterThanOrEqual(was.width);
  expect(await box(plain)).toEqual(was);
  await option(page, 'Mars').click();
  await expect(list(page)).toHaveCount(0);
  await expect(plain).toHaveValue('1');
  await focused(plain);
  await expect(plain).not.toHaveAttribute('aria-expanded');
  expect(await changes(page)).toEqual(['1']);
  expect(await box(plain)).toEqual(was);
  // The one it already is: no change.
  await plain.click();
  await option(page, 'Mars').click();
  await expect(list(page)).toHaveCount(0);
  expect(await changes(page)).toEqual(['1']);
});

test('pressed, dragged to an option and let go takes it; let go on the box it stays open; elsewhere it closes', async ({ page }) => {
  const { plain } = await open(page);
  const [x, y] = middle(await box(plain));
  await page.mouse.move(x, y);
  await page.mouse.down();
  await expect(list(page)).toBeVisible();
  await page.mouse.move(...middle(await box(option(page, 'Jupiter'))), { steps: 5 });
  expect(await active(page)).toBe('Jupiter');
  await page.mouse.up();
  await expect(plain).toHaveValue('2');
  expect(await changes(page)).toEqual(['2']);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 8, y, { steps: 3 });
  await page.mouse.up();
  await expect(list(page)).toBeVisible();
  // The box again: closed.
  await page.mouse.down();
  await page.mouse.up();
  await expect(list(page)).toHaveCount(0);
  await page.mouse.down();
  await page.mouse.move(x, y - 200, { steps: 5 });
  await page.mouse.up();
  await expect(list(page)).toHaveCount(0);
  expect(await changes(page)).toEqual(['2']);
});

test('Escape and a press elsewhere change nothing', async ({ page }) => {
  const { plain } = await open(page);
  await plain.click();
  await page.keyboard.press('ArrowDown');
  expect(await active(page)).toBe('Mars');
  await page.keyboard.press('Escape');
  await expect(list(page)).toHaveCount(0);
  await focused(plain);
  await plain.click();
  const b = await box(plain);
  await page.mouse.click(b.x + b.width / 2, b.y - 60);
  await expect(list(page)).toHaveCount(0);
  await expect(plain).toHaveValue('0');
  expect(await changes(page)).toEqual([]);
});

test('from the keyboard: arrows, Home, End, Enter, Space, a name typed, Tab', async ({ page }) => {
  const { plain, long } = await open(page);
  await plain.focus();
  for (const key of ['Enter', 'Space', 'ArrowDown', 'ArrowUp']) {
    await page.keyboard.press(key);
    expect(await active(page), key).toBe('Earth');
    await page.keyboard.press('Escape');
    await focused(plain);
  }
  await page.keyboard.press('End');
  expect(await active(page)).toBe('Jupiter');
  await page.keyboard.press('ArrowDown'); // it stops there
  expect(await active(page)).toBe('Jupiter');
  await page.keyboard.press('Home');
  expect(await active(page)).toBe('Earth');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Space');
  await expect(plain).toHaveValue('1');
  await page.keyboard.type('jup');
  expect(await active(page)).toBe('Jupiter');
  expect(await changes(page)).toEqual(['1']);
  await page.keyboard.press('Enter');
  await expect(plain).toHaveValue('2');
  await focused(plain);
  await page.keyboard.press('Home');
  await page.keyboard.press('Tab');
  await expect(list(page)).toHaveCount(0);
  await expect(plain).toHaveValue('0');
  await expect(plain).not.toBeFocused();
  expect(await changes(page)).toEqual(['1', '2', '0']);
  // A long one: what the keys are at is in view.
  await long.focus();
  await page.keyboard.type('trit');
  expect(await active(page)).toBe('Triton');
  const [l, r] = [await box(list(page)), await box(option(page, 'Triton'))];
  expect(r.y).toBeGreaterThanOrEqual(l.y);
  expect(r.y + r.height).toBeLessThanOrEqual(l.y + l.height);
});

test('a long list opens at the chosen one, with its groups, and the wheel scrolls it and not the page', async ({ page }) => {
  const { long } = await open(page);
  await long.click();
  await expect(list(page).getByRole('group', { name: 'Jupiter system' })).toBeVisible();
  const [l, r] = [await box(list(page)), await box(option(page, 'Europa'))];
  expect(r.y).toBeGreaterThanOrEqual(l.y);
  expect(r.y + r.height).toBeLessThanOrEqual(l.y + l.height);
  const at = await box(long), top = await list(page).evaluate((e) => e.scrollTop);
  await page.mouse.move(...middle(l));
  await page.mouse.wheel(0, 90);
  await expect.poll(() => list(page).evaluate((e) => e.scrollTop)).toBeGreaterThan(top);
  await page.mouse.wheel(0, 5000);
  await page.mouse.wheel(0, 5000);
  await page.waitForTimeout(200);
  await expect(list(page)).toBeVisible();
  expect(await box(long)).toEqual(at);
  // A heading is no option.
  await list(page).evaluate((e) => { e.scrollTop = 0; });
  await list(page).getByText('Earth system').click();
  await expect(list(page)).toBeVisible();
  expect(await changes(page)).toEqual([]);
});

test('one that cannot be chosen is passed over, and a press on it does nothing', async ({ page }) => {
  const { some } = await open(page);
  await some.click();
  await expect(option(page, 'Mars')).toHaveAttribute('aria-disabled', 'true');
  await option(page, 'Mars').click({ force: true });
  await expect(list(page)).toBeVisible();
  await page.keyboard.press('ArrowDown');
  expect(await active(page)).toBe('Jupiter');
  await page.keyboard.press('ArrowUp');
  expect(await active(page)).toBe('Earth');
  await page.keyboard.press('Escape');
  expect(await changes(page)).toEqual([]);
  const off = page.locator('select[aria-label="Body, disabled"]');
  await off.click({ force: true });
  await expect(list(page)).toHaveCount(0);
});

test('it goes up where there is no room under it, and stays on the screen at the right', async ({ page }) => {
  const { long } = await open(page);
  const put = (style: string) => long.evaluate((e, s) => { e.style.cssText = `position: fixed; width: 90px; ${s}`; }, style);
  await put('right: 0; bottom: 10px');
  await long.click();
  const [b, l] = [await box(long), await box(list(page))];
  expect(l.y + l.height).toBeLessThanOrEqual(b.y);
  expect(l.y).toBeGreaterThanOrEqual(0);
  expect(l.x + l.width).toBeLessThanOrEqual(1280);
  await page.keyboard.press('Escape');
  await put('left: 0; top: 0');
  await long.click();
  expect((await box(list(page))).y).toBeGreaterThanOrEqual((await box(long)).height);
});

test('its options written anew while it is open: it follows, or closes when none are left', async ({ page }) => {
  const { plain } = await open(page);
  await plain.click();
  await page.keyboard.press('ArrowDown');
  await plain.evaluate((s: HTMLSelectElement) => s.replaceChildren(new Option('Moon', '9'), ...['Earth', 'Mars', 'Jupiter'].map((t, k) => new Option(t, String(k)))));
  await expect(list(page).getByRole('option')).toHaveCount(4);
  expect(await active(page)).toBe('Mars');
  await page.keyboard.press('Enter');
  await expect(plain).toHaveValue('1');
  await plain.click();
  await plain.evaluate((s: HTMLSelectElement) => s.replaceChildren());
  await expect(list(page)).toHaveCount(0);
  await plain.evaluate((s: HTMLSelectElement) => { s.replaceChildren(new Option('Moon')); s.click(); });
  await plain.click();
  await plain.evaluate((s) => s.remove());
  await expect(list(page)).toHaveCount(0);
});

test('scrolling what the dropdown is in closes it', async ({ page }) => {
  const { plain } = await open(page);
  await plain.click();
  await page.evaluate(() => { let e: Element | null = document.querySelector('select[aria-label="Body"]'); while (e && e.scrollHeight <= e.clientHeight + 1) e = e.parentElement; (e ?? document.scrollingElement!).scrollBy(0, 40); });
  await expect(list(page)).toHaveCount(0);
  await expect(plain).toHaveValue('0');
});

test('in a modal dialog it is live, and Escape or a press on the backdrop closes the list first', async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    const d = document.createElement('dialog');
    d.innerHTML = '<label>Where <select id="in-dialog"><option>Here</option><option>There</option></select></label><button>Next</button>';
    document.body.append(d);
    d.showModal();
  });
  const dialog = page.getByRole('dialog'), sel = page.locator('#in-dialog');
  await sel.click();
  await expect(list(page)).toHaveAccessibleName('Where');
  await option(page, 'There').click();
  await expect(sel).toHaveValue('There');
  await sel.click();
  await page.keyboard.press('Escape');
  await expect(list(page)).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await sel.click();
  await page.mouse.click(5, 5);
  await expect(list(page)).toHaveCount(0);
  await expect(dialog).toBeVisible();
});

test('the month in the calendar: the list is a part of the popover, which stays', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'Departure day: calendar' }).click();
  const cal = page.getByRole('dialog', { name: /calendar/ }), month = cal.locator('select');
  await month.click();
  await option(page, 'March').click();
  await expect(cal).toBeVisible();
  await expect(month).toHaveValue('3');
  await month.click();
  await page.keyboard.press('Escape');
  await expect(list(page)).toHaveCount(0);
  await expect(cal).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(cal).toHaveCount(0);
});

test.describe('in the app', () => {
  test.skip(({ browserName }) => browserName === 'firefox', 'headless Firefox has no WebGL on CI');
  const ready = (page: Page) => page.waitForFunction(() => { const s = (window as any).sendit?.store.get(); return s?.replay && s.replayStatus === 'idle' && s.loadingTarget === null; }, null, { timeout: 120_000 });

  test('an orbit line chosen from it survives a reload; Escape leaves the window open; the map does not zoom under it', async ({ page }) => {
    await page.goto(`${BASE}/`);
    await ready(page);
    const map = await openWindow(page, 'map');
    await unfold(map, 'Orbit lines');
    await map.locator('summary', { hasText: 'Around the Sun' }).click();
    const mars = windowOf(page, 'map').locator('.path-row[data-body="mars"] select');
    await mars.click();
    await page.keyboard.press('Escape');
    await expect(list(page)).toHaveCount(0);
    await expect(map).toBeVisible();
    await mars.click();
    const dist = () => page.evaluate(() => (window as any).sendit.store.get().camDist ?? (window as any).sendit.scene.camera.position.length());
    const zoom = await dist();
    await option(page, 'Show').hover();
    await page.mouse.wheel(0, 300);
    await page.waitForTimeout(200);
    expect(await dist()).toBe(zoom);
    await option(page, 'Show').click();
    await expect(mars).toHaveValue('show');
    await page.reload();
    await ready(page);
    await expect(mars).toHaveValue('show');
    // The window closed with a list open: gone, and the next one opens.
    await mars.click();
    await page.evaluate(() => (window as any).sendit.layout.windows.get('map').close());
    await expect(list(page)).toHaveCount(0);
    await openWindow(page, 'mission');
    await page.locator('select.mission-select').click();
    await expect(list(page).getByRole('option').first()).toBeVisible();
  });

  test('every dropdown of the app is a plain one: none shows the browser’s own box', async ({ page }) => {
    await page.goto(`${BASE}/`);
    await ready(page);
    await page.evaluate(() => { const { layout } = (window as any).sendit; for (const k of layout.windows.keys()) layout.openWindow(k); });
    const all = await page.locator('select').evaluateAll((xs) => xs.map((s) => [getComputedStyle(s).appearance, (s as HTMLSelectElement).multiple, (s as HTMLSelectElement).size]));
    expect(all.length).toBeGreaterThan(30);
    expect(all.filter(([a, m, n]) => a !== 'none' || m || (n as number) > 1)).toEqual([]);
  });

  test('closed, they all look the same; the quiet ones differ by their box alone', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${BASE}/`);
    await ready(page);
    await page.evaluate(() => {
      const { layout } = (window as any).sendit;
      for (const k of layout.windows.keys()) layout.openWindow(k);
      for (const d of document.querySelectorAll<HTMLDetailsElement>('.float-win details')) d.open = true;
    });
    const looks = (quiet: boolean) => page.locator('select:visible').evaluateAll((xs, q) => {
      const seen = xs.filter((s) => s.classList.contains('quiet') === q).map((s) => { const c = getComputedStyle(s); return [(s as HTMLElement).offsetHeight, c.font, c.color, c.padding, c.border, c.borderRadius, c.backgroundColor, c.backgroundPosition].join(' | '); });
      return { n: seen.length, looks: [...new Set(seen)] };
    }, quiet);
    const plain = await looks(false), quiet = await looks(true);
    expect(plain.n).toBeGreaterThan(15);
    expect(plain.looks).toHaveLength(1);
    expect(quiet.n).toBeGreaterThan(5);
    expect(quiet.looks).toHaveLength(1);
    expect(quiet.looks[0].split(' | ').slice(0, 3)).toEqual(plain.looks[0].split(' | ').slice(0, 3));
  });
});
