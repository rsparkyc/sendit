/**
 * The shared controls where the app uses them: rows under each other have one label column, and their − and + stand
 * under each other, whatever kinds of field they are; and every slider works by mouse and by keyboard.
 */
import { expect, test, type Locator, type Page } from './test';
import { openWindow, unfold } from './windows';

const BASE = 'http://localhost:4173';

test.use({ viewport: { width: 1440, height: 1000 } });

async function settled(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const s = (window as any).sendit?.store.get();
    return s && s.replay && s.replay.plan === s.plan && s.replayStatus === 'idle' && s.replay.preview === null && s.loadingTarget === null;
  }, null, { timeout: 120_000 });
}

async function open(page: Page): Promise<void> {
  await page.goto(`${BASE}/`);
  await settled(page);
}

/** Where the boxes, the − and the + of the rows in view begin, each once. */
const columns = (group: Locator) => group.evaluate((g) => {
  const at = (sel: string) => [...new Set([...g.querySelectorAll<HTMLElement>(sel)].filter((e) => e.offsetWidth > 0).map((e) => Math.round(e.getBoundingClientRect().left)))];
  return { rows: [...g.querySelectorAll<HTMLElement>(':scope > .ui-step')].filter((e) => e.offsetWidth > 0).length, box: at(':scope > .ui-step > :is(.ui-time-box, .ui-input), :scope > .frow > select'), dec: at(':scope > .ui-step > .dec'), inc: at(':scope > .ui-step > .inc') };
});

const ONE = [expect.any(Number)];

test.describe('stacked rows', () => {
  test.skip(({ browserName }) => browserName !== 'chromium', 'layout is checked in Chromium');

  test('Launch and Burns: boxes, − and + are under each other, on every clock', async ({ page }) => {
    await open(page);
    await page.evaluate(() => (window as any).sendit.editor.selectMission('sandbox'));
    await settled(page);
    await page.evaluate(() => (window as any).sendit.editor.addNode(4000, { kind: 'orbital', body: 'earth' }, [600, 0, 0]));
    await settled(page);
    for (const mode of ['met', 'utc']) {
      await page.evaluate((m) => (window as any).sendit.setTimeMode(m), mode);
      await openWindow(page, 'launch');
      expect(await columns(page.locator('.launch-box')), mode).toEqual({ rows: 4, box: ONE, dec: ONE, inc: ONE });
      await openWindow(page, 'burn');
      expect(await columns(page.locator('.node-detail')), mode).toEqual({ rows: 4, box: ONE, dec: ONE, inc: ONE });
      // All of the time is in its box.
      expect(await page.locator('.node-detail .met-input').evaluate((i: HTMLInputElement) => i.scrollWidth - i.clientWidth)).toBeLessThanOrEqual(0);
    }
    await openWindow(page, 'launch');
    await page.locator('select[title="How the flight starts"]').selectOption('state');
    await expect(page.locator('.orbit-box')).toBeVisible();
    expect(await columns(page.locator('.orbit-box'))).toEqual({ rows: 7, box: ONE, dec: ONE, inc: ONE });
    // A step of many digits moves nothing, and keeps clear of its buttons.
    const row = page.locator('.orbit-box .ui-step', { hasText: 'Ap alt' }), i = row.locator('input');
    await i.fill('35786');
    await i.press('Enter');
    for (let k = 0; k < 5; k++) await i.press('ArrowLeft');
    await expect(row.locator('.ui-step-amount')).toHaveText('10000');
    await expect(row.getByRole('button', { name: /\+10000 km$/ })).toBeVisible();
    expect(await columns(page.locator('.orbit-box'))).toEqual({ rows: 7, box: ONE, dec: ONE, inc: ONE });
    expect(await row.locator('.ui-step-amount').evaluate((a) => {
      const r = document.createRange();
      r.selectNodeContents(a);
      const text = r.getBoundingClientRect();
      return text.left >= a.previousElementSibling!.getBoundingClientRect().right && text.right <= a.nextElementSibling!.getBoundingClientRect().left;
    })).toBe(true);
  });

  test('the controls page: a time, two numbers and a length', async ({ page }) => {
    await page.goto(`${BASE}/controls.html`);
    const rows = page.locator('#together .ui-rows');
    expect(await columns(rows)).toEqual({ rows: 4, box: ONE, dec: ONE, inc: ONE });
    // Picking another digit makes the step a longer text, and moves nothing.
    const alt = rows.getByRole('textbox', { name: 'Parking altitude, km' }), before = await columns(rows);
    await alt.press('ArrowLeft');
    await alt.press('ArrowLeft');
    await expect(rows.getByRole('button', { name: 'Parking altitude: +100 km' })).toBeVisible();
    expect(await columns(rows)).toEqual(before);
  });

  test('a disabled text box is dimmed; a field out of reach shows its value as it is', async ({ page }) => {
    await page.goto(`${BASE}/controls.html`);
    const opacity = (l: Locator) => l.evaluate((e) => getComputedStyle(e).opacity);
    expect(await opacity(page.getByRole('textbox', { name: 'Burn name, disabled' }))).toBe('0.4');
    expect(await opacity(page.locator('.ui-step[inert] input').first())).toBe('1');
  });
});

/** Press on a slider at a part of its width, and drag to another. */
async function drag(page: Page, s: Locator, from: number, to: number): Promise<void> {
  await s.scrollIntoViewIfNeeded();
  const r = (await s.boundingBox())!, x = (f: number) => r.x + 8 + (r.width - 16) * f;
  await page.mouse.move(x(from), r.y + r.height / 2);
  await page.mouse.down();
  await page.mouse.move(x(to), r.y + r.height / 2, { steps: 6 });
  await page.mouse.up();
}
const value = (s: Locator) => s.evaluate((e: HTMLInputElement) => Number(e.value));

test.describe('sliders', () => {
  test.skip(({ browserName }) => browserName === 'firefox', 'the app itself needs WebGL, which CI’s Firefox has not');

  test('the disc’s opacity, a window’s and the time cursor: by mouse and by keyboard', async ({ page }) => {
    await open(page);
    const map = await openWindow(page, 'map');
    await unfold(map, 'Axes and planes');
    const opacity = map.locator('.disc-opacity');
    await drag(page, opacity, 0.2, 0.8);
    expect(await value(opacity)).toBeCloseTo(0.65, 1);
    await expect(opacity.locator('xpath=following-sibling::*')).toHaveText(`${Math.round((await value(opacity)) * 100)}%`);
    const was = await value(opacity);
    await opacity.focus();
    await page.keyboard.press('ArrowLeft');
    expect(await value(opacity)).toBeCloseTo(was - 0.05, 5);
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('sendit.view.v1')!).discOpacity)).toBeCloseTo(was - 0.05, 5);

    const own = map.getByRole('slider', { name: 'Map window background opacity' });
    await drag(page, own, 0.9, 0.1);
    const low = await value(own);
    expect(low).toBeLessThan(70);
    await expect.poll(() => map.evaluate((w) => Number((w as HTMLElement).style.getPropertyValue('--fw-alpha')))).toBeCloseTo(low / 100, 5);
    await own.focus();
    await page.keyboard.press('ArrowRight');
    expect(await value(own)).toBe(low + 5);

    const time = page.getByRole('slider', { name: 'Time cursor' }), t = () => page.evaluate(() => (window as any).sendit.store.get().t);
    const t0 = await t();
    await drag(page, time, 0.1, 0.6);
    const t1 = await t();
    expect(t1).not.toBe(t0);
    expect((await value(time)) / 1e5).toBeCloseTo(0.6, 1);
    await time.focus();
    await page.keyboard.press('ArrowRight');
    expect(await t()).toBeGreaterThan(t1);
  });
});
