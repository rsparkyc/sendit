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

  /** Every step a row can have, from the least to the largest there is in its number: its text keeps clear of − and +, and they stay. */
  async function everyStep(page: Page, rows: Locator): Promise<Set<string>> {
    const said = new Set<string>();
    for (const row of await rows.all()) {
      if (!(await row.isVisible())) continue;
      const input = row.locator('input'), amount = row.locator('.ui-step-amount');
      const look = () => amount.evaluate((a) => {
        const r = document.createRange(), x = (e: Element) => e.getBoundingClientRect();
        r.selectNodeContents(a);
        const t = r.getBoundingClientRect(), dec = x(a.previousElementSibling!), inc = x(a.parentElement!.querySelector('.inc')!);
        return { text: a.textContent!, clear: t.left >= dec.right && t.right <= inc.left, at: [dec.left, inc.left] };
      });
      await input.press('End');
      for (let k = 0; k < 12; k++) await input.press('ArrowRight');
      const first = await look();
      for (let k = 0; k < 12; k++) {
        const now = await look();
        expect(now, now.text).toEqual({ text: now.text, clear: true, at: first.at });
        said.add(now.text);
        await input.press('ArrowLeft');
      }
    }
    return said;
  }

  // The columns hold in whatever font the system has: its own, and a wide one.
  for (const font of ['', 'Verdana, "DejaVu Sans", sans-serif']) {
    const named = font ? 'in a wide font' : 'in the system’s font';
    const sandbox = async (page: Page) => {
      await open(page);
      if (font) await page.addStyleTag({ content: `* { font-family: ${font} !important; }` });
      await page.evaluate(() => (window as any).sendit.editor.selectMission('sandbox'));
      await settled(page);
    };
    test(`Launch and Burns: boxes, − and + are under each other, on every clock, ${named}`, async ({ page }) => {
      await sandbox(page);
      await page.evaluate(() => (window as any).sendit.editor.addNode(4000, { kind: 'orbital', body: 'earth' }, [600, 0, 0]));
      await settled(page);
      for (const mode of ['met', 'utc', 'tdb']) {
        await page.evaluate((m) => (window as any).sendit.setTimeMode(m), mode);
        await openWindow(page, 'launch');
        expect(await columns(page.locator('.launch-box')), mode).toEqual({ rows: 4, box: ONE, dec: ONE, inc: ONE });
        await openWindow(page, 'burn');
        expect(await columns(page.locator('.node-detail')), mode).toEqual({ rows: 4, box: ONE, dec: ONE, inc: ONE });
        // All of the time is in its box.
        expect(await page.locator('.node-detail .met-input').evaluate((i: HTMLInputElement) => i.scrollWidth - i.clientWidth)).toBeLessThanOrEqual(0);
      }
      expect(await everyStep(page, page.locator('.node-detail .ui-step:has(.met-input)'))).toContain('1 month');
      const sizes = await page.locator('.node-detail .ui-seg > button').all();
      expect(sizes.length).toBeGreaterThan(2);
      for (const size of sizes) {
        await size.click();
        await everyStep(page, page.locator('.node-detail .ui-step:has(.dv)').first());
        expect(await columns(page.locator('.node-detail'))).toEqual({ rows: 4, box: ONE, dec: ONE, inc: ONE });
      }
    });

    test(`a start in orbit and the spacecraft: boxes, − and + are under each other, ${named}`, async ({ page }) => {
      await sandbox(page);
      await openWindow(page, 'launch');
      await page.locator('select[title="How the flight starts"]').selectOption('state');
      const orbit = page.locator('.orbit-box');
      await expect(orbit).toBeVisible();
      const far = orbit.locator('.ui-step', { hasText: 'Ap alt' });
      await far.locator('input').fill('357860');
      await far.locator('input').press('Enter');
      const node = orbit.locator('.ui-step', { hasText: 'LAN' }).locator('input');
      await node.fill('200');
      await node.press('Enter');
      expect(await columns(orbit)).toEqual({ rows: 7, box: ONE, dec: ONE, inc: ONE });
      const steps = await everyStep(page, orbit.locator('.ui-step'));
      for (const s of ['1 month', '10k km', '100k km', '100°']) expect(steps).toContain(s);
      expect(await columns(orbit)).toEqual({ rows: 7, box: ONE, dec: ONE, inc: ONE });
      // (To a screen reader it is the whole number.)
      await expect(far.getByRole('button', { name: /\+100000 km$/ })).toBeVisible();

      const vehicle = await openWindow(page, 'vehicle');
      const wet = vehicle.locator('.craft-edit .ui-step', { hasText: 'Wet mass' });
      if (!(await wet.isVisible())) await unfold(vehicle, 'Spacecraft');
      await wet.locator('input').fill('1234567');
      await wet.locator('input').press('Enter');
      expect(await everyStep(page, wet)).toContain('1M kg');
    });
  }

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

    const own = map.getByRole('slider', { name: 'View window background opacity' });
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
    // (The timeline's playhead, not a range input: timeline.ts. It says where it is along the flight.)
    const along = () => time.evaluate((e) => Number(e.getAttribute('aria-valuenow')) / Number(e.getAttribute('aria-valuemax')));
    expect(await along()).toBeCloseTo(0.6, 1);
    await time.focus();
    await page.keyboard.press('ArrowRight');
    expect(await t()).toBeGreaterThan(t1);
  });
});
