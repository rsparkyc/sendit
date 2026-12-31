/**
 * "Aim for a flyby…" in the nodes panel (aim-tool.ts), the planner closed: folded away by default, a burn aimed with one
 * undo step, a result that says when the plan has changed since, cancel, and another burn selected while one is being
 * worked out. (planner.e2e.ts aims a lunar and a Mercury flyby with it.)
 */
import { expect, test, type Page } from './test';
import { openWindow } from './windows';

const BASE = 'http://localhost:4173';
const SHOTS = 'test-results/aim-flyby';

test.skip(({ browserName }) => browserName !== 'chromium', 'UI checks run in Chromium');
test.use({ viewport: { width: 1440, height: 900 } });

async function settled(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const s = (window as any).sendit?.store.get();
    return s && s.replay && s.replay.plan === s.plan && s.replayStatus === 'idle' && s.replay.preview === null && s.loadingTarget === null;
  }, null, { timeout: 120_000 });
}

/** A lunar transfer burn that passes the Moon wide, and a small burn a day after it; the first is selected. */
async function open(page: Page): Promise<void> {
  await page.goto(`${BASE}/`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`${BASE}/`);
  await settled(page);
  await page.evaluate(() => {
    const w = (window as any).sendit;
    w.setExact(true);
    const t = Date.UTC(2027, 0, 10, 20, 23, 4) / 1000 - Date.UTC(2000, 0, 1, 12) / 1000;
    w.editor.setLaunch({ site: 'kourou', time: t, azimuthDeg: 62.7669, altitudeM: 200e3 });
    w.editor.addNode(3019.5, { kind: 'orbital', body: 'earth' }, [3100, 0, 0]);
    w.editor.addNode(600000, { kind: 'orbital', body: 'earth' }, [1, 0, 0]);
    w.store.set({ selectedNode: 0 });
  });
  await settled(page);
  await openWindow(page, 'burn');
}

const nodes = (page: Page): Promise<{ t: number; dv: number[] }[]> => page.evaluate(() => (window as any).sendit.nodesOf().map((x: any) => ({ t: x.node.t, dv: [...x.node.dv] })));
const selected = (page: Page) => page.evaluate(() => (window as any).sendit.store.get().selectedNode);
const undos = (page: Page) => page.evaluate(() => (window as any).sendit.editor.history.past.length);
const toggle = (page: Page) => page.getByRole('button', { name: 'Aim for a flyby…' });
const fill = (page: Page) => toggle(page).evaluate((e) => getComputedStyle(e).backgroundColor);
const go = (page: Page) => page.locator('.aim-tool').getByRole('button', { name: 'Aim this burn' });
const applied = (page: Page) => page.waitForFunction(() => document.querySelector('.aim-tool .pl-result')?.getAttribute('data-applied') === 'true', null, { timeout: 120_000 });

test('closed by default, one click opens and closes it; aims the burn with the planner closed, as one undo step', async ({ page }) => {
  await open(page);
  const tool = page.locator('.aim-tool');
  const panel = page.locator('.panel.nodes');
  await expect(toggle(page)).toHaveAttribute('aria-expanded', 'false');
  await expect(tool).toBeHidden();
  const closed = (await panel.boundingBox())!.height;
  await panel.screenshot({ path: `${SHOTS}/closed.png` });
  const [at, dark] = [await toggle(page).boundingBox(), await fill(page)];
  await toggle(page).click();
  await expect(tool).toBeVisible();
  // Light while its form is open, and no larger.
  await expect(toggle(page)).toHaveAttribute('aria-expanded', 'true');
  await page.mouse.move(0, 0);
  expect(await fill(page)).not.toBe(dark);
  const now = (await toggle(page).boundingBox())!;
  expect([now.width, now.height]).toEqual([at!.width, at!.height]);
  expect((await panel.boundingBox())!.height - closed).toBeLessThan(150);
  await panel.screenshot({ path: `${SHOTS}/open.png` });
  await toggle(page).click();
  await expect(tool).toBeHidden();
  expect((await panel.boundingBox())!.height).toBe(closed);

  await toggle(page).click();
  // A pass that cannot be read is refused, and nothing changes.
  const was = await nodes(page);
  await tool.locator('select[title="Pass side"]').selectOption('angle');
  await tool.locator('input[title^="Pass side angle"]').fill('');
  await go(page).click();
  await expect(tool.locator('.ui-note.error')).toContainText('pass side angle');
  await tool.locator('select[title="Pass side"]').selectOption('keep');
  await tool.locator('input[aria-label="Closest-approach altitude, km"]').fill('-5');
  await go(page).click();
  await expect(tool.locator('.ui-note.error')).toContainText('0 km or more');
  expect(await nodes(page)).toEqual(was);

  await tool.locator('input[aria-label="Closest-approach altitude, km"]').fill('300');
  const n = await undos(page);
  await go(page).click();
  await applied(page);
  await expect(page.locator('.planner')).toHaveCount(0);
  await expect(tool.locator('.pl-result')).toContainText('Burn designed');
  await expect(tool.locator('.pl-result')).toHaveAttribute('data-ok', 'true');
  expect(await undos(page)).toBe(n + 1);
  expect(await selected(page)).toBe(0);
  const aimed = await nodes(page);
  expect(aimed[0].dv).not.toEqual(was[0].dv);
  expect(aimed[1].dv[0]).toBeCloseTo(was[1].dv[0], 3);
  await settled(page);
  await panel.screenshot({ path: `${SHOTS}/result.png` });
  // An edit marks the result, undo makes it current again, and it is still about this burn alone.
  await page.evaluate(() => (window as any).sendit.editor.nudgeDv(0, 0, 1));
  await expect(tool.locator('.pl-stale')).toContainText('The plan has changed since.');
  await expect(tool.getByRole('button', { name: 'Recalculate' })).toBeVisible();
  await page.evaluate(() => (window as any).sendit.editor.undo());
  await expect(tool.locator('.pl-stale')).toHaveCount(0);
  await page.locator('.node-row .nidx').nth(1).click();
  await expect(tool).toBeVisible();
  await expect(tool.locator('.pl-result')).toBeHidden();
  await page.locator('.node-row .nidx').first().click();
  await expect(tool.locator('.pl-result')).toBeVisible();
  await page.evaluate(() => (window as any).sendit.editor.undo());
  expect((await nodes(page))[0].dv).toEqual(was[0].dv);
});

test('another burn selected while one is being worked out: the result lands on the burn it was for, and the selection stays', async ({ page }) => {
  await open(page);
  const tool = page.locator('.aim-tool');
  const was = await nodes(page);
  await toggle(page).click();
  // Pressed and the selection moved in one task: a slow runner can take longer to get from one to the other than the work does.
  await expect(go(page)).toBeEnabled();
  await page.evaluate(() => {
    const w = (window as any).sendit;
    const press = document.querySelector<HTMLButtonElement>('.aim-tool .aim-form > button')!;
    press.click();
    if (!press.disabled) throw new Error('not running when the selection moved');
    w.store.set({ selectedNode: 1 });
  });
  await expect(tool.locator('.aim-elsewhere')).toContainText('Burn 1');
  await expect(tool.locator('.pl-result')).toBeHidden();
  await page.waitForFunction((dv) => (window as any).sendit.nodesOf()[0].node.dv[0] !== dv, was[0].dv[0], { timeout: 120_000 });
  await expect(tool.locator('.aim-elsewhere')).toContainText('Burn 1: aimed.');
  expect(await selected(page)).toBe(1);
  const now = await nodes(page);
  expect(now[1].t).toBeCloseTo(was[1].t, 3);
  now[1].dv.forEach((v, k) => expect(v).toBeCloseTo(was[1].dv[k], 3));
  await expect(tool.locator('.pl-result')).toBeHidden();
  await tool.getByRole('button', { name: 'Show' }).click();
  expect(await selected(page)).toBe(0);
  await expect(tool.locator('.pl-result')).toContainText('Burn designed');
  await expect(tool.locator('.aim-elsewhere')).toBeHidden();
});

test('canceled, or the plan edited meanwhile: nothing is applied; not offered on a flown burn', async ({ page }) => {
  await open(page);
  const tool = page.locator('.aim-tool');
  const was = await nodes(page);
  await toggle(page).click();
  // The bar and its Cancel show for work that takes a while; pressed here before that, the same way.
  const cancel = () => page.evaluate(() => {
    document.querySelector<HTMLButtonElement>('.aim-tool .aim-form > button')!.click();
    return new Promise<void>((r) => setTimeout(() => { document.querySelector<HTMLButtonElement>('.aim-tool .pl-progress button')!.click(); r(); }, 0));
  });
  await cancel();
  await expect(tool.locator('.pl-result')).toContainText('Canceled; the plan is unchanged.');
  await expect(go(page)).toBeEnabled();
  expect(await nodes(page)).toEqual(was);
  // The plan is edited while it runs.
  await page.evaluate(() => {
    document.querySelector<HTMLButtonElement>('.aim-tool .aim-form > button')!.click();
    (window as any).sendit.editor.nudgeDv(1, 0, 1);
  });
  await expect(tool.locator('.pl-result')).toContainText('not applied: the plan changed', { timeout: 120_000 });
  const now = await nodes(page);
  expect(now[0].dv).toEqual(was[0].dv);
  // Flown: Correct course is offered instead.
  await page.evaluate(() => { const w = (window as any).sendit; w.setSeeds(['1111111111111111']); w.flyTo(8000); });
  await settled(page);
  await page.evaluate(() => (window as any).sendit.store.set({ selectedNode: 0 }));
  await expect(toggle(page)).toBeHidden();
  await expect(tool).toBeHidden();
  await expect(page.locator('.node-detail').getByRole('button', { name: 'Correct course…' })).toBeVisible();
});

test('a pass that is too low: never the altitude offered, and one typed or saved is kept and said to be too low (#342)', async ({ page }) => {
  await open(page);
  const tool = page.locator('.aim-tool');
  await toggle(page).click();
  const body = tool.locator('select[title="Flyby body"]');
  const alt = tool.locator('input[aria-label="Closest-approach altitude, km"]');
  const low = tool.locator('.aim-form ~ .pl-lowpass');
  // What is offered is safe at each body.
  await expect(alt).toHaveValue('300');
  await body.selectOption('titan');
  await expect(alt).toHaveValue('1525');
  await body.selectOption('moon');
  await expect(alt).toHaveValue('300');
  await expect(low).toBeHidden();
  // What is typed stays, also at another body, and is said to be too low.
  await body.selectOption('titan');
  await alt.fill('1000');
  await alt.press('Tab');
  await expect(low).toHaveText('Too low: 1,000 km alt is inside the atmosphere of Titan, where the flight ends. The lowest safe pass at Titan is 1,525 km alt.');
  await expect(alt).toHaveValue('1000');
  await tool.screenshot({ path: `${SHOTS}/too-low.png` });
  await body.selectOption('moon');
  await expect(low).toBeHidden();
  await expect(alt).toHaveValue('1000');
  await alt.fill('20');
  await alt.press('Tab');
  await expect(low).toContainText('the lowest safe pass at Moon is 35 km alt, and this is 20 km alt');

  // A pass remembered from an older plan, too.
  await page.evaluate(() => {
    const w = (window as any).sendit;
    w.store.set({ aims: [{ body: 'titan', altitude: 1000e3, theta: null, t: w.store.get().plan.epoch + 1e8 }] });
  });
  const pl = await openWindow(page, 'planner');
  await pl.getByRole('tab', { name: 'Correct course' }).click();
  await expect(pl.locator('.pl-course select[title="The pass to aim for"]')).toContainText('Titan, 1,000 km alt');
  await expect(pl.locator('.pl-course > * .pl-lowpass, .pl-course > .pl-lowpass').first()).toContainText('Too low: 1,000 km alt is inside the atmosphere of Titan');
  await pl.screenshot({ path: `${SHOTS}/too-low-saved.png` });
});
