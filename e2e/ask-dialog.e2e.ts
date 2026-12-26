/**
 * The app's own questions in place of the browser's confirm and prompt (src/app/ask-dialog.ts): Reset plan, choosing a
 * mission with a plan made, and the share link when the clipboard is refused. The leaderboard's, on top of its own
 * dialog, are in leaderboard.e2e.ts. Screenshots go to test-results/ask/.
 */
import { answer, question } from './ask';
import { settled } from './flight';
import { expect, test, type Page } from './test';

const SHOTS = 'test-results/ask';

test.skip(({ browserName }) => browserName === 'firefox', 'Firefox has the smaller smoke.e2e.ts');
test.use({ windows: ['results', 'mission'], viewport: { width: 1440, height: 900 } });

const state = (page: Page) => page.evaluate(() => { const s = (window as any).sendit.store.get(); return { mission: s.missionId as string, burns: s.plan.burns.length as number, now: s.now as number | null, paused: s.paused as boolean, node: s.selectedNode as number | null, t: s.t as number }; });
const reset = (page: Page) => page.getByRole('button', { name: 'Reset plan' });
const select = (page: Page) => page.locator('select.mission-select');

/** The lunar flyby with one burn in the plan, selected. */
async function planned(page: Page): Promise<string[]> {
  const native: string[] = [];
  page.on('dialog', (d) => { native.push(d.message()); void d.dismiss(); });
  await page.goto('http://localhost:4173/');
  await settled(page);
  await select(page).selectOption('lunar-flyby'); // nothing planned: nothing to ask
  await expect(question(page)).toHaveCount(0);
  await settled(page);
  await page.evaluate(() => { const w = (window as any).sendit; w.editor.addNode(3000, { kind: 'orbital', body: 'earth' }, [100, 0, 0]); w.store.set({ selectedNode: 0 }); });
  await settled(page);
  expect(await state(page)).toMatchObject({ mission: 'lunar-flyby', burns: 1, node: 0 });
  return native;
}

test('Reset plan asks in a modal: Cancel, Escape and the backdrop keep the plan, the action discards it', async ({ page }) => {
  const native = await planned(page);
  const before = await state(page);
  await reset(page).click();
  const q = question(page);
  await expect(q).toBeVisible();
  await expect(q).toHaveAttribute('role', 'alertdialog');
  await expect(q.locator('p')).toContainText('share link');
  await expect(q.getByRole('button')).toHaveText(['Cancel', 'Discard plan']);
  await page.screenshot({ path: `${SHOTS}/reset-plan.png` });
  // Keys do not reach the page behind it, even after a click on its text; Tab stays inside.
  await q.locator('p').click();
  for (const k of ['Delete', 'Space', 'n', 'j', 'Tab', 'Tab', 'Tab']) await page.keyboard.press(k);
  expect(await page.evaluate(() => !!document.activeElement?.closest('dialog.ask'))).toBe(true);
  await expect(q).toHaveCount(1);
  expect(await state(page)).toEqual(before);
  await answer(page, false);
  await expect(reset(page)).toBeFocused();

  // Escape closes it and does nothing else: the burn stays selected.
  await reset(page).click();
  await expect(q).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(q).toHaveCount(0);
  await expect(reset(page)).toBeFocused();
  await reset(page).click();
  await expect(q).toBeVisible();
  await page.mouse.click(300, 700);
  await expect(q).toHaveCount(0);
  expect(await state(page)).toEqual(before);

  // By keyboard: Enter opens it, Enter again answers yes.
  await reset(page).focus();
  await page.keyboard.press('Enter');
  await expect(q.getByRole('button', { name: 'Discard plan' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(q).toHaveCount(0);
  await expect.poll(() => state(page)).toMatchObject({ mission: 'lunar-flyby', burns: 0 });
  expect(native).toEqual([]);
});

test('the flight stands still while the question is open, and goes on after a no', async ({ page }) => {
  await planned(page);
  const now = async () => (await state(page)).now ?? 0;
  // In real time (warp 1x) the burn is over half an hour ahead: however slow the runner, the flight cannot reach it
  // and stop there by itself, so what holds the clock below is the question.
  await page.evaluate(() => (window as any).sendit.store.set({ paused: false, warpIndex: 0 }));
  const t0 = await now();
  await expect.poll(now).toBeGreaterThan(t0);
  await reset(page).click();
  await expect(question(page)).toBeVisible();
  const held = await now();
  await page.waitForTimeout(500);
  expect(await state(page)).toMatchObject({ now: held, paused: false });
  await answer(page, false);
  await expect.poll(now).toBeGreaterThan(held);
});

test('choosing a mission: the list shows the one flown until the answer is yes', async ({ page }) => {
  const native = await planned(page);
  await select(page).selectOption('plane-change');
  await expect(question(page)).toBeVisible();
  await expect(select(page)).toHaveValue('lunar-flyby');
  await page.screenshot({ path: `${SHOTS}/mission.png` });
  expect(await answer(page, false)).toMatch(/^Start “.+” with a fresh plan\?$/);
  await expect(select(page)).toHaveValue('lunar-flyby');
  expect(await state(page)).toMatchObject({ mission: 'lunar-flyby', burns: 1 });

  await select(page).selectOption('plane-change');
  await answer(page, true);
  await expect.poll(() => state(page)).toMatchObject({ mission: 'plane-change', burns: 0 });
  await expect(select(page)).toHaveValue('plane-change');
  expect(native).toEqual([]);
});

test('a refused clipboard: the share link in a modal, selected, with a Copy button', async ({ page }) => {
  await page.addInitScript(() => {
    (window as any).refuse = true;
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t: string) => { if ((window as any).refuse) throw new Error('refused'); (window as any).copied = t; } } });
  });
  const native = await planned(page);
  const copy = page.getByRole('button', { name: 'Copy share link' });
  await copy.click();
  const q = question(page), field = q.getByRole('textbox', { name: 'Share link' });
  await expect(field).toHaveValue(/#m=lunar-flyby&/);
  await expect(field).toBeFocused();
  expect(await field.evaluate((i: HTMLInputElement) => i.selectionEnd! - i.selectionStart! === i.value.length)).toBe(true);
  await page.screenshot({ path: `${SHOTS}/share-link.png` });
  await page.evaluate(() => { (window as any).refuse = false; });
  await q.getByRole('button', { name: 'Copy' }).click();
  await expect(q.getByRole('status')).toHaveText('Copied.');
  expect(await page.evaluate(() => (window as any).copied)).toBe(await field.inputValue());
  await q.getByRole('button', { name: 'Close' }).click();
  await expect(q).toHaveCount(0);
  await expect(copy).toBeFocused();
  expect(native).toEqual([]);
});
