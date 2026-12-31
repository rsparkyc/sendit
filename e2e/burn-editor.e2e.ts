/**
 * The selected burn's exact values (editor-ui.ts NodesPanel, tuner.ts): typing, − and + with the shared step size and
 * the modifier keys, dragging a label, the wheel and arrow keys in the field that has the focus, 0 and ±; one
 * gesture is one undo step. Then the burn list: disable, enable, delete, and how a flown burn, a separation and a
 * plan with errors look.
 */
import { expect, test, type Locator, type Page } from './test';
import { openWindow } from './windows';

const BASE = 'http://localhost:4173';
const SHOTS = 'test-results/burn-editor';

test.skip(({ browserName }) => browserName !== 'chromium', 'UI checks run in Chromium');
test.use({ viewport: { width: 1440, height: 900 } });

const EARTH = { kind: 'orbital', body: 'earth' };

async function settled(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const s = (window as any).sendit?.store.get();
    return s && s.replay && s.replay.plan === s.plan && s.replayStatus === 'idle' && s.replay.preview === null && s.loadingTarget === null;
  }, null, { timeout: 120_000 });
}

/** Burns at these times and prograde delta-vs, the last one selected. */
async function open(page: Page, burns: [number, number][], mission = 'geo-from-leo'): Promise<void> {
  await page.goto(`${BASE}/`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`${BASE}/`);
  await settled(page);
  await page.evaluate((m) => (window as any).sendit.editor.selectMission(m), mission);
  await settled(page);
  await page.evaluate(([list, frame]) => { for (const [t, dv] of list as [number, number][]) (window as any).sendit.editor.addNode(t, frame, [dv, 0, 0]); }, [burns, EARTH] as const);
  await settled(page);
  await idleWindow(page, 1e9);
  await openWindow(page, 'burn');
}

const dv = (page: Page, i = 0): Promise<number[]> => page.evaluate((k) => [...(window as any).sendit.nodesOf()[k].node.dv], i);
/** When burn 1 ignites. */
const time = (page: Page): Promise<number> => page.evaluate(() => (window as any).sendit.store.get().plan.burns[0].start);
const undos = (page: Page): Promise<number> => page.evaluate(() => (window as any).sendit.editor.history.past.length);
const row = (page: Page, title: RegExp | string): Locator => page.locator('.node-detail .ui-step', { has: page.locator(`input[aria-label^="${title}"]`) });
const size = (page: Page, name: string) => page.locator('.node-detail').getByRole('button', { name, exact: true }).click();
/**
 * An edit of the same value within history.ts's idle window joins the undo step before it. How long the browser takes
 * between two events must not decide a test: the window is endless here, and `idle` ends a run as its passing would.
 */
const idle = (page: Page) => page.evaluate(() => (window as any).sendit.editor.sealHistory());
const idleWindow = (page: Page, ms: number) => page.evaluate((v) => { (window as any).sendit.editor.history.windowMs = v; }, ms);

test('typing: Enter and leaving the field commit once, Escape takes the text back, junk is refused', async ({ page }) => {
  await open(page, [[4000, 600]]);
  const field = row(page, 'Prograde').locator('input');
  const n0 = await undos(page);
  await field.fill('612.5');
  await field.press('Enter');
  expect((await dv(page))[0]).toBeCloseTo(612.5, 9);
  expect(await undos(page), 'one undo step').toBe(n0 + 1);
  await field.fill('613');
  await page.locator('.node-detail input.met-input').focus();
  expect((await dv(page))[0]).toBeCloseTo(613, 9);
  expect(await undos(page)).toBe(n0 + 2);
  await field.fill('99');
  await field.press('Escape');
  await expect(field).toHaveValue('613');
  await field.press('Enter');
  await field.fill('fast');
  await field.press('Enter');
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  expect((await dv(page))[0]).toBeCloseTo(613, 9);
  expect(await undos(page), 'nothing changed').toBe(n0 + 2);
  // The field shows four decimals; typing what it shows makes it exactly that.
  await page.evaluate(() => (window as any).sendit.editor.setDv(0, [613, 0.00001, 0]));
  const normal = row(page, 'Normal').locator('input');
  await expect(normal).toHaveValue('0');
  await normal.fill('0');
  await normal.press('Enter');
  expect((await dv(page))[1]).toBe(0);
  // A time that cannot be read says what can, until it is changed.
  const t = page.locator('.node-detail input.met-input');
  await t.fill('soon');
  await t.press('Enter');
  await expect(page.locator('.node-detail .ui-time-said')).toContainText('T+1d 02:03:04.5');
  await expect(t, 'Enter leaves the player in the field to put it right').toBeFocused();
  await t.fill('1h 10m');
  await expect(page.locator('.node-detail .ui-time-said')).toBeHidden();
  await t.press('Enter');
  expect(await time(page)).toBeCloseTo(4200, 6);
});

test('− and + take the chosen step; Shift and Alt go over it; a burst on one button is one undo step', async ({ page }) => {
  await open(page, [[4000, 600]]);
  const pro = row(page, 'Prograde'), t = row(page, 'Ignition time');
  const plus = pro.locator('.ui-step-btn.inc'), minus = pro.locator('.ui-step-btn.dec');
  const n0 = await undos(page);
  await plus.click();
  await plus.click();
  await plus.click({ modifiers: ['Shift'] });
  await plus.click({ modifiers: ['Alt'] });
  expect((await dv(page))[0]).toBeCloseTo(612.1, 9);
  expect(await undos(page)).toBe(n0 + 1);
  // One choice for the three delta-vs, said in each; a time's step is the part picked in it.
  await size(page, '10');
  await expect(page.locator('.node-detail .ui-step-amount')).toHaveText(['1 min', '10 m/s', '10 m/s', '10 m/s']);
  await expect(page.locator('.node-detail .ui-seg [aria-pressed="true"]')).toHaveText('10');
  await expect(minus).toHaveAccessibleName('Prograde: −10 m/s');
  await minus.click();
  expect((await dv(page))[0]).toBeCloseTo(602.1, 9);
  const t0 = await time(page);
  await t.locator('.ui-step-btn.inc').click();
  expect(await time(page)).toBeCloseTo(t0 + 60, 6);
  await size(page, '0.1');
  await t.locator('.ui-step-btn.dec').click();
  expect(await time(page)).toBeCloseTo(t0, 6);
  await minus.click();
  expect((await dv(page))[0]).toBeCloseTo(602, 9);
  // Held down, it repeats, as one step.
  const n1 = await undos(page);
  await row(page, 'Normal').locator('.ui-step-btn.inc').hover();
  await page.mouse.down();
  await page.waitForFunction(() => (window as any).sendit.nodesOf()[0].node.dv[1] > 0.25);
  await page.mouse.up();
  expect(await undos(page)).toBe(n1 + 1);
  // The keys on the map keep their own steps: 1 m/s, and 10 with Shift, whatever is chosen here.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const v2 = (await dv(page))[0];
  await page.keyboard.press('w');
  await page.keyboard.press('Shift+W');
  expect((await dv(page))[0]).toBeCloseTo(v2 + 11, 9);
});

test('steps of 0.01 and 0.001 m/s: buttons, keys, wheel and drag, with the other digits kept', async ({ page }) => {
  await open(page, [[4000, 600]]);
  const radial = row(page, 'Radial out'), field = radial.locator('input'), plus = radial.locator('.ui-step-btn.inc');
  await field.fill('-11.6803');
  await field.press('Enter');
  await size(page, '0.01');
  await expect(radial.locator('.ui-step-amount')).toHaveText('0.01 m/s');
  const n0 = await undos(page);
  await plus.click();
  await expect(field).toHaveValue('-11.6703');
  await plus.click({ modifiers: ['Alt'] }); // one size finer
  await expect(field).toHaveValue('-11.6693');
  await plus.click({ modifiers: ['Shift'] }); // one size coarser
  await expect(field).toHaveValue('-11.5693');
  expect((await dv(page))[2]).toBeCloseTo(-11.5693, 8);
  expect(await undos(page), 'one burst, one undo step').toBe(n0 + 1);
  // The smallest: Alt has no finer one.
  await size(page, '0.001');
  await field.click();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Alt+ArrowUp');
  await expect(field).toHaveValue('-11.5673');
  await page.mouse.wheel(0, 100);
  await expect(field).toHaveValue('-11.5683');
  const b = (await radial.locator('.ui-step-label').boundingBox())!;
  await page.mouse.move(b.x + 20, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + 20 + 36, b.y + b.height / 2, { steps: 6 });
  await page.mouse.up();
  await expect(field).toHaveValue('-11.5653');
  expect((await dv(page))[2]).toBeCloseTo(-11.5653, 8);
  // Steps finer than the burn is flown say so; the coarse ones do not.
  const button = (n: string) => page.locator('.node-detail .ui-seg').getByRole('button', { name: n, exact: true });
  await expect(button('0.001')).toHaveAttribute('title', /projection.*±/);
  await expect(button('10')).toHaveAttribute('title', 'Steps of 10 m/s');
  // The time's − and + are above those of the delta-vs, and the longest size fits between them, also in a wider system font.
  const amounts = page.locator('.node-detail .ui-step-amount');
  for (const font of ['', '14px monospace']) {
    await amounts.evaluateAll((es, f) => es.forEach((e) => { (e as HTMLElement).style.font = f; }), font);
    for (const b of ['dec', 'inc']) expect(new Set(await page.locator(`.node-detail .ui-step-btn.${b}`).evaluateAll((es) => es.map((e) => Math.round(e.getBoundingClientRect().x)))).size, `${b} ${font}`).toBe(1);
    expect(await amounts.evaluateAll((es) => es.filter((e) => e.scrollWidth > e.clientWidth).length), font).toBe(0);
  }
  await amounts.evaluateAll((es) => es.forEach((e) => { (e as HTMLElement).style.font = ''; }));
  // Everything is inside the row, also in a window as narrow as it gets.
  for (const width of [null, 300]) {
    if (width) await page.locator('.node-detail').evaluate((e, w) => { (e as HTMLElement).style.width = `${w}px`; }, width);
    const out = await page.locator('.node-detail').evaluate((e) => [...e.querySelectorAll('.burn-head, .ui-step, .ui-step-amount')].filter((x) => x.scrollWidth > x.clientWidth + 1).map((x) => x.className));
    expect(out).toEqual([]);
  }
});

test('dragging a label steps by the distance, as one undo step however long it takes', async ({ page }) => {
  await open(page, [[4000, 600]]);
  const label = row(page, 'Normal').locator('.ui-step-label');
  const b = (await label.boundingBox())!;
  const [x, y] = [b.x + 20, b.y + b.height / 2];
  const n0 = await undos(page);
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let k = 1; k <= 10; k++) await page.mouse.move(x + k * 12, y);
  await expect.poll(async () => (await dv(page))[1]).toBeCloseTo(10, 9);
  await idleWindow(page, -1); // as if longer than the idle time that ends a burst without a gesture
  await page.keyboard.down('Shift');
  await page.mouse.move(x + 120 - 48, y, { steps: 4 });
  await page.mouse.up();
  await page.keyboard.up('Shift');
  expect((await dv(page))[1]).toBeCloseTo(-30, 9);
  expect(await undos(page)).toBe(n0 + 1);
  await page.locator('.topbar').getByRole('button', { name: /^Undo\b/ }).click();
  expect((await dv(page))[1]).toBeCloseTo(0, 9);
  // Without moving, it is the field's label.
  await label.click();
  await expect(row(page, 'Normal').locator('input')).toBeFocused();
  expect(await undos(page)).toBe(n0);
});

test('the wheel and the arrow keys step the field with the focus, and never one that is only under the pointer', async ({ page }) => {
  await open(page, [[4000, 600]]);
  const field = row(page, 'Prograde').locator('input');
  await field.hover();
  const before = await page.evaluate(() => JSON.stringify((window as any).sendit.store.get().plan));
  await page.mouse.wheel(0, -100);
  await page.mouse.wheel(0, 100);
  // Nor with the focus in another field.
  await row(page, 'Normal').locator('input').focus();
  await page.mouse.wheel(0, -100);
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => JSON.stringify((window as any).sendit.store.get().plan))).toBe(before);

  await field.click();
  const n0 = await undos(page);
  for (let k = 0; k < 3; k++) await page.mouse.wheel(0, -100);
  await expect.poll(async () => (await dv(page))[0]).toBeCloseTo(603, 9);
  await expect(field).toHaveValue('603');
  await page.mouse.wheel(0, 100);
  await expect.poll(async () => (await dv(page))[0]).toBeCloseTo(602, 9);
  expect(await undos(page), 'one turn of the wheel, one undo step').toBe(n0 + 1);
  await idle(page);
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Shift+ArrowUp');
  await page.keyboard.press('Alt+ArrowDown');
  expect((await dv(page))[0]).toBeCloseTo(612.9, 9);
  await expect(field).toHaveValue('612.9');
  expect(await undos(page)).toBe(n0 + 2);
  // What was typed counts first.
  await field.fill('700');
  await field.press('ArrowDown');
  expect((await dv(page))[0]).toBeCloseTo(699, 9);
  await expect(field).toBeFocused();
});

test('0 and ± show on hover and on keyboard focus, and work', async ({ page }) => {
  await open(page, [[4000, 600]]);
  const pro = row(page, 'Prograde');
  const shown = () => pro.locator('.ui-step-quiet').evaluate((e) => getComputedStyle(e).opacity);
  await page.mouse.move(300, 300);
  await expect.poll(shown).toBe('0');
  await pro.hover();
  await expect.poll(shown).toBe('1');
  await pro.getByRole('button', { name: 'Prograde: flip sign' }).click();
  expect((await dv(page))[0]).toBeCloseTo(-600, 6);
  await page.mouse.move(300, 300);
  await pro.locator('input').focus();
  await expect.poll(shown).toBe('1');
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Shift+Tab');
  await expect(pro.getByRole('button', { name: 'Prograde: set to zero' })).toBeFocused();
  await page.keyboard.press('Enter');
  expect((await dv(page))[0]).toBeCloseTo(0, 9);
});

test('the burn list: disable, enable and delete once per burn; a flown burn and a separation keep the same rows', async ({ page }) => {
  test.setTimeout(240_000);
  await open(page, [[4000, 600], [20000, 100]]);
  await page.evaluate(() => (window as any).sendit.store.set({ selectedNode: 0 }));
  await expect(page.locator('.node-row')).toHaveCount(2);
  await expect(page.getByRole('button', { name: /^Delete / })).toHaveCount(2);
  // The box of a burn does not select it (disabling one selects none).
  const boxes = page.getByRole('checkbox', { name: /^Burn \d enabled$/ });
  await expect(boxes).toHaveCount(2);
  await page.evaluate(() => {
    const w = window as any;
    w.__picked = [];
    w.sendit.store.subscribe((s: any, p: any) => { if (s.selectedNode !== p.selectedNode) w.__picked.push(s.selectedNode); });
  });
  await boxes.nth(1).click();
  expect(await page.evaluate(() => (window as any).__picked)).not.toContain(1);
  const off = page.locator('.parked-row');
  await expect(off).toContainText(/100\.0 m\/s\s*off/);
  await off.getByRole('checkbox', { name: /^Enable the disabled node/ }).press('Space');
  await expect(page.locator('.node-row')).toHaveCount(2);
  expect((await dv(page, 1))[0]).toBeCloseTo(100, 6);

  // A separation has the same row for its time; a step into a burn goes past it.
  await page.evaluate(() => (window as any).sendit.editor.separateAfter(0));
  await settled(page);
  const sep = page.locator('.sep-detail');
  await expect(sep).toBeVisible();
  await expect(page.locator('.node-detail')).toBeHidden();
  const at = () => page.evaluate(() => (window as any).sendit.store.get().plan.separations[0].time as number);
  const t0 = await at();
  await sep.getByRole('button', { name: 'Separation: +1 min', exact: true }).click();
  expect(await at()).toBeCloseTo(t0 + 60, 1);
  await sep.locator('input').focus();
  await page.keyboard.press('ArrowRight'); // from the minute to the second
  await page.keyboard.press('ArrowUp');
  expect(await at()).toBeCloseTo(t0 + 61, 1);
  await expect(sep.locator('.ui-facts')).toContainText('Then active');
  await settled(page);
  await page.locator('.panel.nodes').screenshot({ path: `${SHOTS}/separation.png` });

  // Flown: its values stay to be read, with nothing left to press.
  await page.evaluate(() => { const w = (window as any).sendit; w.setSeeds(['1111111111111111']); w.flyTo(4600); });
  await settled(page);
  await page.evaluate(() => (window as any).sendit.store.set({ selectedNode: 0, selectedSeparation: null }));
  await expect(page.locator('.node-row').first()).toContainText('estimated');
  await expect(page.getByRole('checkbox', { name: 'Burn 1 enabled' })).toBeHidden();
  await expect(page.getByRole('button', { name: 'Delete burn 1' })).toBeHidden();
  await expect(page.locator('.node-detail .ui-step button:visible:not(.ui-time-clock)')).toHaveCount(0); // (the clock's name stays, to be read)
  await expect(page.locator('.node-detail .ui-seg')).toBeHidden();
  await expect(row(page, 'Prograde').locator('input')).toHaveValue('600');
  await expect(page.locator('.node-detail').getByRole('button', { name: 'Correct course…' })).toBeVisible();
  await page.locator('.panel.nodes').screenshot({ path: `${SHOTS}/flown.png` });
  await page.evaluate(() => (window as any).sendit.store.set({ selectedNode: 1 }));
  await page.getByRole('button', { name: 'Delete burn 2' }).click();
  await expect(page.locator('.node-row:not(.sep-row)')).toHaveCount(1);
});

test('one burn is a small panel at every width, with its warnings in view', async ({ page }) => {
  await open(page, [[4000, 600]], 'sandbox');
  for (const w of [320, 400, 480]) {
    await page.evaluate((px) => { document.querySelector<HTMLElement>('.float-win[data-panel="burn"]')!.style.width = `${px}px`; }, w);
    const panel = page.locator('.panel.nodes');
    const box = (await panel.boundingBox())!;
    expect(box.height, `${w} px wide`).toBeLessThan(370);
    const over = await panel.evaluate((p) => {
      const right = p.getBoundingClientRect().right;
      return [...p.querySelectorAll('.sec-body *')].filter((e) => e.checkVisibility() && e.getBoundingClientRect().right > right).map((e) => e.className);
    });
    expect(over, `${w} px wide`).toEqual([]);
  }
  // What the stage has left, in m/s; its kilograms are in the tooltip and under Details.
  const left = page.locator('.node-detail .ui-fact', { hasText: 'Δv left' });
  await expect(left).toHaveText(/^Δv left\s*[\d,]+ m\/s$/);
  await expect(left).toHaveAttribute('title', /after this burn.* kg of propellant left, .* kg used$/);
  const kg = (await left.getAttribute('title'))!.match(/([\d,.]+ kg) of propellant left/)![1];
  await page.locator('.node-detail summary', { hasText: 'Details' }).click();
  await expect(page.locator('.node-readout .ui-kv', { hasText: 'Propellant left after burn' })).toContainText(kg);
  await page.locator('.node-detail summary', { hasText: 'Details' }).click();
  // More than the tanks hold: said with the values, Details closed.
  const field = row(page, 'Prograde').locator('input');
  await field.fill('90000');
  await field.press('Enter');
  await expect(page.locator('.node-detail .ui-note.error')).toContainText('Not enough propellant');
  await expect(page.locator('.node-detail .ui-fact.warn')).toHaveText(/^Δv left\s*0 m\/s$/);
  await expect(page.locator('.node-readout').first()).toBeHidden();
});
