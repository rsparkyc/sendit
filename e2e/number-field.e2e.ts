/**
 * The one control for a number with a unit (number-field.ts): the same keys do the same in every window it stands in,
 * looking at a number never changes it, a run of steps is one step to undo, and it stops at its limits and says so.
 */
import { repeats } from './held';
import { hear } from './said';
import { expect, test, type Locator, type Page } from './test';
import { openWindow, reveal, unfold, windowOf } from './windows';

const BASE = 'http://localhost:4173';

test.skip(({ browserName }) => browserName !== 'chromium', 'UI spec runs in Chromium');
test.use({ viewport: { width: 1600, height: 1000 } });

async function settled(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const s = (window as any).sendit?.store.get();
    return s && s.replay && s.replay.plan === s.plan && s.replayStatus === 'idle' && s.replay.preview === null && s.loadingTarget === null;
  }, null, { timeout: 120_000 });
}

/**
 * Steps join one undo step while they come within history.ts's idle window. How long the browser takes between two of
 * them must not decide a test: the window is endless here, and `seal` ends a run as its passing would.
 */
const idleWindow = (page: Page, ms: number) => page.evaluate((v) => { (window as any).sendit.editor.history.windowMs = v; }, ms);

async function fresh(page: Page, mission = 'sandbox'): Promise<void> {
  await page.goto(`${BASE}/`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`${BASE}/`);
  await settled(page);
  await page.evaluate((m) => (window as any).sendit.editor.selectMission(m), mission);
  await settled(page);
  await idleWindow(page, 1e9);
}

/** By how its accessible name begins; the one on screen (the planner's tabs share some). */
const field = (page: Page, name: string): Locator => page.locator(`input[aria-label^="${name}"]:visible`);
const row = (page: Page, name: string): Locator => page.locator('.ui-number', { has: field(page, name) });
const said = (page: Page, name: string): Locator => row(page, name).locator('.ui-number-said');
const plan = <T>(page: Page, f: string): Promise<T> => page.evaluate((path) => path.split('.').reduce((o, k) => o[k], (window as any).sendit.store.get().plan), f);
const undos = (page: Page): Promise<number> => page.evaluate(() => (window as any).sendit.editor.history.past.length);
const undo = (page: Page) => page.evaluate(() => (window as any).sendit.editor.undo());
const seal = (page: Page) => page.evaluate(() => (window as any).sendit.editor.sealHistory());
const marked = (page: Page): Promise<string> => page.evaluate(() => { const e = document.activeElement as HTMLInputElement; return e.value.slice(e.selectionStart!, e.selectionEnd!); });
async function type(i: Locator, text: string): Promise<void> {
  await i.fill(text);
  await i.press('Enter');
}

interface Case {
  name: string;
  /** What a step is to begin with, and how the box shows `typed`. */
  step: number;
  unit: string;
  typed: number;
  shown: string;
  /** What the plan holds for a number in the box; none: it is not part of the plan. */
  held?: { at: string; of(v: number): number };
  compact?: boolean;
}

async function sameKeys(page: Page, c: Case): Promise<void> {
  const i = field(page, c.name), base = c.typed;
  const box = async () => Number(await i.inputValue());
  const check = async (v: number, what: string) => {
    await expect.poll(box, { message: `${c.name}: ${what}` }).toBeCloseTo(v, 6);
    if (c.held) expect(await plan<number>(page, c.held.at), `${c.name}: ${what}, in the plan`).toBeCloseTo(c.held.of(v), 6);
  };
  /** f makes n steps to undo (none in the planner, whose numbers are not the plan's). */
  const steps = async (n: number, what: string, f: () => Promise<void>) => {
    await seal(page);
    const was = await undos(page);
    await f();
    expect(await undos(page), `${c.name}: ${what}, undo`).toBe(was + (c.held ? n : 0));
  };
  // Typed: with or without the unit, to the bit.
  await steps(1, 'typed', async () => {
    await type(i, String(c.typed));
    await expect(i).toHaveValue(c.shown);
  });
  if (c.held) expect(await plan<number>(page, c.held.at), `${c.name}: to the bit`).toBe(c.held.of(c.typed));
  await steps(0, 'the same again, looked at only', async () => {
    await i.focus();
    expect(await marked(page), `${c.name}: all of it, to be typed over`).toBe(c.shown);
    await i.press('Enter');
    await i.click();
    await i.blur();
  });
  await steps(1, 'typed with its unit', async () => {
    await type(i, `${base + c.step} ${c.unit}`);
    await check(base + c.step, 'with its unit');
  });
  await type(i, String(base));
  // Keys.
  await steps(1, 'keys', async () => {
    await i.focus();
    await i.press('ArrowUp');
    await check(base + c.step, 'up');
    await i.press('Shift+ArrowUp');
    await check(base + 11 * c.step, 'ten with Shift');
    await i.press('Shift+ArrowDown');
    await i.press('ArrowDown');
    await check(base, 'and back');
  });
  // The wheel: only while it has the focus.
  await steps(1, 'the wheel', async () => {
    await i.hover();
    await page.mouse.wheel(0, -120);
    await page.mouse.wheel(0, -120);
    await check(base + 2 * c.step, 'the wheel');
  });
  await i.blur();
  await steps(0, 'the wheel without the focus', async () => {
    await i.hover();
    await page.mouse.wheel(0, -120);
    await page.waitForTimeout(150);
    await check(base + 2 * c.step, 'the wheel without the focus');
  });
  await type(i, String(base));
  if (!c.compact) {
    await idleWindow(page, -1); // (a button held and a name dragged are one step however slow)
    await steps(1, 'a held button', async () => {
      const plus = row(page, c.name).locator('.ui-step-btn.inc');
      await plus.hover();
      await page.mouse.down();
      await repeats(plus, 4);
      await page.mouse.up();
      expect(await box(), `${c.name}: held`).toBeGreaterThanOrEqual(base + 4 * c.step);
    });
    await type(i, String(base));
    await steps(1, 'its name dragged', async () => {
      const b = (await row(page, c.name).locator('.ui-step-label').boundingBox())!;
      await page.mouse.move(b.x + 5, b.y + 8);
      await page.mouse.down();
      await page.mouse.move(b.x + 41, b.y + 8, { steps: 6 });
      await page.mouse.up();
      await check(base + 3 * c.step, 'dragged');
    });
    await idleWindow(page, 1e9);
    await type(i, String(base));
  }
  // Junk says so and changes nothing; Escape takes it back.
  await steps(0, 'junk', async () => {
    await type(i, 'soon');
    await expect(said(page, c.name), c.name).toContainText('Not a number. Type one such as');
    await expect(i).toHaveAttribute('aria-invalid', 'true');
    await i.press('Escape');
    await expect(i).toHaveValue(c.shown);
    await expect(said(page, c.name)).toBeHidden();
  });
}

const param = (k: number, of: (v: number) => number) => ({ at: `start.params.${k}`, of });
const same = (v: number) => v;

// (One test per number: what a number goes through takes 20 to 35 s on a slow runner.)
for (const c of [
  { name: 'Inertial launch azimuth', step: 1, unit: '°', typed: 62.5, shown: '62.5', held: param(1, (v) => ((v % 360) + 360) % 360) },
  { name: 'Parking orbit', step: 1, unit: 'km', typed: 250, shown: '250', held: param(2, (v) => v * 1000) },
  { name: 'Target inclination', step: 1, unit: '°', typed: 51.6, shown: '51.6' },
] satisfies Case[]) {
  test(`Launch: the same keys in every field: ${c.name}`, async ({ page }) => {
    await fresh(page);
    await openWindow(page, 'launch');
    await sameKeys(page, c);
  });
}

test('Launch: the digit picked is the step, finer digits are kept, and it stops at the corridor', async ({ page }) => {
  await fresh(page);
  await openWindow(page, 'launch');
  const name = 'Inertial launch azimuth', i = field(page, name), amount = row(page, name).locator('.ui-step-amount');
  const az = () => plan<number>(page, 'start.params.1');
  await expect(amount).toHaveText('1°');
  await type(i, '90.12345');
  await expect(i).toHaveValue('90.12');
  // (The value stands at the right: its last digits are at the end of the box.)
  await i.focus();
  await i.press('ArrowRight');
  expect(await marked(page)).toBe('1');
  await expect(amount).toHaveText('0.1°');
  await i.press('ArrowUp');
  expect(await az()).toBe(90.22345);
  await i.press('ArrowLeft');
  await i.press('ArrowLeft');
  await expect(amount).toHaveText('10°');
  await row(page, name).locator('.ui-step-btn.inc').click();
  expect(await az()).toBe(100.22345);
  await expect(i, 'the button leaves the focus where the digit shows').toBeFocused();
  await i.press('Alt+ArrowUp');
  expect(await az(), 'Alt: a tenth of it').toBe(101.22345);
  // A click on the last digit.
  await i.blur();
  const b = (await i.boundingBox())!;
  await page.mouse.click(b.x + b.width - 4, b.y + b.height / 2);
  await expect(amount).toHaveText('0.01°');
  expect(await marked(page)).toBe('2');
  // A click in the empty part of the box is for the whole number, and leaves the step.
  await i.blur();
  await page.mouse.click(b.x + 12, b.y + b.height / 2);
  expect(await marked(page)).toBe('101.22');
  await expect(amount).toHaveText('0.01°');
  // Cape Canaveral's corridor, 35° to 120°.
  await type(i, '119.5');
  await i.focus();
  await i.press('ArrowLeft');
  await i.press('ArrowLeft');
  await expect(amount).toHaveText('1°');
  await i.press('ArrowUp');
  await expect(i).toHaveValue('120.0');
  await expect(said(page, name)).toContainText('Azimuth kept within');
  await seal(page);
  const n = await undos(page);
  await i.press('ArrowUp');
  expect(await undos(page), 'nothing changed').toBe(n);
  await type(i, '90');
  const heard = await hear(said(page, name));
  await type(i, '200');
  await expect(i).toHaveValue('120.0');
  await heard('Azimuth kept within', 'said also once Enter has left the field', true);
  await undo(page);
  await expect(i).toHaveValue('90.0');
});

test('Launch: an empty target starts from what the launch gives, and can be emptied again', async ({ page }) => {
  await fresh(page);
  await openWindow(page, 'launch');
  const i = field(page, 'Target inclination');
  const now = Math.round(parseFloat((await page.locator('.inc-value').textContent())!) * 10) / 10;
  await expect(i).toHaveValue('');
  await row(page, 'Target inclination').locator('.ui-step-btn.inc').click();
  await expect(i).toHaveValue((now + 1).toFixed(1));
  await expect(page.getByRole('button', { name: /Northerly/ })).toBeVisible();
  const heard = await hear(said(page, 'Target inclination'));
  await type(i, '181');
  await expect(i).toHaveValue('180.0');
  await heard(/^180\.0° is the most it can be\.$/);
  await type(i, '');
  await expect(i).toHaveValue('');
  await expect(page.getByRole('button', { name: /Northerly/ })).toHaveCount(0);
});

test('a start in orbit: the same keys, and undo brings the elements back', async ({ page }) => {
  await fresh(page);
  await openWindow(page, 'launch');
  await page.locator('select[title="How the flight starts"]').selectOption('state');
  const height = (page: Page) => page.evaluate(() => { const s = (window as any).sendit.store.get().plan.start.state; return Math.hypot(s[0], s[1], s[2]); });
  await expect(field(page, 'Periapsis altitude')).toHaveValue('300');
  const r0 = await height(page);
  // (The state follows from the elements, so what is compared is the box, and its undo.)
  for (const c of [
    { name: 'Periapsis altitude', unit: 'km', typed: 250, shown: '250' }, { name: 'Inclination to the body equator', unit: '°', typed: 28.5, shown: '28.5' },
    { name: 'True anomaly at start', unit: '°', typed: 40, shown: '40.0' },
  ]) {
    const i = field(page, c.name);
    await seal(page);
    const was = await i.inputValue(), n = await undos(page);
    await type(i, c.shown);
    await seal(page);
    await i.focus();
    await i.press('ArrowUp');
    await i.press('Shift+ArrowUp');
    await expect(i).toHaveValue(c.shown.replace(String(Math.trunc(c.typed)), String(Math.trunc(c.typed) + 11)));
    expect(await undos(page), c.name).toBe(n + 2);
    await undo(page);
    await expect(i).toHaveValue(c.shown);
    await undo(page);
    await expect(i).toHaveValue(was);
  }
  expect(await height(page)).toBe(r0);
  // An angle goes round.
  const lan = field(page, 'Longitude of ascending node');
  await lan.focus();
  await lan.press('ArrowDown');
  await expect(lan).toHaveValue('359.0');
  await type(field(page, 'Periapsis altitude'), '-7000');
  await expect(said(page, 'Periapsis altitude')).toHaveText('It cannot be below the center of Earth.');
});

/** One stage under a craft with two engines, in the Vehicle window. */
async function craft(page: Page): Promise<void> {
  await fresh(page);
  await page.evaluate(() => {
    const { editor } = (window as any).sendit;
    editor.setStages([{ wetMass: 420000, dryMass: 26000, engines: [{ thrust: 8200e3, isp: 311 }] }]);
    editor.setSpacecraft({ wetMass: 8450, dryMass: 3000, engines: [{ thrust: 30e3, isp: 315 }, { thrust: 440, isp: 300 }] });
  });
  await openWindow(page, 'vehicle');
}

for (const c of [
  { name: 'Wet (fuelled) mass', step: 100, unit: 'kg', typed: 9000, shown: '9000', held: { at: 'spacecraft.wetMass', of: same } },
  { name: 'Dry mass', step: 100, unit: 'kg', typed: 2500.5, shown: '2500.5', held: { at: 'spacecraft.dryMass', of: same } },
  { name: 'Engine E1 thrust', step: 1, unit: 'kN', typed: 25, shown: '25', held: { at: 'spacecraft.engines.0.thrust', of: (v) => v * 1000 }, compact: true },
  { name: 'Engine E2 specific impulse', step: 1, unit: 's', typed: 290, shown: '290', held: { at: 'spacecraft.engines.1.isp', of: same }, compact: true },
  { name: 'S1 dry mass', step: 100, unit: 'kg', typed: 25000, shown: '25000', held: { at: 'lowerStages.0.dryMass', of: same }, compact: true },
  { name: 'S1 engine E1 vacuum thrust', step: 1, unit: 'kN', typed: 8000, shown: '8000', held: { at: 'lowerStages.0.engines.0.thrust', of: (v) => v * 1000 }, compact: true },
] satisfies Case[]) {
  test(`Vehicle: the same keys and one step to undo each: ${c.name}`, async ({ page }) => {
    await craft(page);
    await sameKeys(page, c);
  });
}

test('Vehicle: propellant is what is not dry, the wet mass stops at the dry one, and an engine takes its fields along', async ({ page }) => {
  await craft(page);
  await type(field(page, 'S1 dry mass'), '25000');
  await type(field(page, 'Wet (fuelled) mass'), '9000');
  // The propellant is what is not dry; the card's own figures follow while the field has the focus.
  const prop = field(page, 'S1 propellant');
  await prop.fill('300000');
  await prop.press('ArrowUp');
  expect(await plan<number>(page, 'lowerStages.0.wetMass')).toBe(25000 + 300100);
  await expect(page.locator('.stage-card[data-stage="0"] .stage-figs')).toContainText('300.1 t');
  await expect(prop).toBeFocused();
  // A step does not take the wet mass below the dry one.
  const wet = field(page, 'Wet (fuelled) mass');
  await type(field(page, 'Dry mass'), '8950');
  await wet.focus();
  await wet.press('ArrowDown');
  await expect(wet).toHaveValue('8950');
  await expect(said(page, 'Wet (fuelled) mass')).toHaveText('8950 kg is the dry mass.');
  await type(wet, '0');
  await expect(said(page, 'Wet (fuelled) mass')).toHaveText('It has to be more than 0 kg.');
  expect(await plan<number>(page, 'spacecraft.wetMass')).toBe(8950);
  // An engine taken away takes its fields along.
  await windowOf(page, 'vehicle').locator('.craft-edit').getByTitle('Remove engine').first().click();
  await expect(field(page, 'Engine E1 thrust')).toHaveValue('0.44');
  await expect(field(page, 'Engine E2 thrust')).toHaveCount(0);
});

test('Burn and planner: the same keys in the flyby tools', async ({ page }) => {
  await fresh(page);
  await page.evaluate(() => {
    const w = (window as any).sendit;
    w.editor.addNode(4000, { kind: 'orbital', body: 'earth' }, [3100, 0, 0]);
    w.store.set({ selectedNode: 0 });
  });
  await settled(page);
  const burn = await openWindow(page, 'burn');
  await burn.getByRole('button', { name: 'Aim for a flyby…' }).click();
  await burn.locator('select[title="Pass side"]').selectOption('angle');
  const altitude: Case = { name: 'Closest-approach altitude', step: 10, unit: 'km', typed: 400, shown: '400', compact: true };
  const side: Case = { name: 'Pass side angle', step: 1, unit: '°', typed: 90, shown: '90.0', compact: true };
  await sameKeys(page, altitude);
  await sameKeys(page, side);
  await type(field(page, altitude.name), '20');
  await field(page, altitude.name).focus();
  await page.keyboard.press('Shift+ArrowDown');
  await expect(field(page, altitude.name)).toHaveValue('0');
  await expect(said(page, altitude.name)).toHaveText('0 km is the surface.');
  await burn.locator('.fw-close').click();

  const pl = await openWindow(page, 'planner');
  await pl.getByRole('button', { name: 'Compute porkchop' }).click();
  await expect(pl.locator('.pl-status')).toContainText('transfers in', { timeout: 60_000 });
  await pl.getByRole('button', { name: 'Select minimum' }).click();
  await unfold(pl.locator('.pl-transfer'), 'Launch');
  await sameKeys(page, { name: 'Parking orbit inclination', step: 1, unit: '°', typed: 30, shown: '30.0' });
  await pl.getByRole('tab', { name: 'Correct course' }).click();
  await pl.locator('select[title="The pass to aim for"]').selectOption('other');
  await pl.locator('.pl-course select[title="Pass side"]').selectOption('angle');
  await sameKeys(page, altitude);
  await sameKeys(page, side);
});

/** Pointer down on a field's + (steps of 1) until `until` more than it began with. */
async function hold(page: Page, name: string, until: number): Promise<{ box(): Promise<number>; x: number; y: number }> {
  const i = field(page, name), box = async () => Number(await i.inputValue());
  const plus = row(page, name).locator('.ui-step-btn.inc'), was = await box(), b = (await plus.boundingBox())!;
  const x = b.x + b.width / 2, y = b.y + b.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await repeats(plus, until);
  expect(await box()).toBeGreaterThanOrEqual(was + until);
  return { box, x, y };
}
/** Nothing holds it any more: the number stays for as long as many repeats take. */
async function rests(page: Page, box: () => Promise<number>): Promise<void> {
  const v = await box();
  await page.waitForTimeout(2500);
  expect(await box()).toBe(v);
}

test('a button held twice, or a name dragged twice, is two steps to undo once the idle window is over (#250)', async ({ page }) => {
  await fresh(page);
  await openWindow(page, 'launch');
  const name = 'Parking orbit', i = field(page, name);
  const twice = async (once: () => Promise<void>) => {
    const values = [await i.inputValue()], n = await undos(page);
    for (let k = 0; k < 2; k++) {
      await once();
      values.push(await i.inputValue());
    }
    expect(new Set(values).size, 'each of them changed it').toBe(3);
    expect(await undos(page)).toBe(n + 2);
    await undo(page);
    await expect(i).toHaveValue(values[1]);
    await undo(page);
    await expect(i).toHaveValue(values[0]);
  };
  await idleWindow(page, -1); // as if longer than the idle time between any two edits
  await twice(async () => {
    await hold(page, name, 3);
    await page.mouse.up();
    await page.mouse.move(5, 500);
  });
  await twice(async () => {
    const b = (await row(page, name).locator('.ui-step-label').boundingBox())!;
    await page.mouse.move(b.x + 5, b.y + 8);
    await page.mouse.down();
    await page.mouse.move(b.x + 41, b.y + 8, { steps: 6 });
    await page.mouse.up();
  });
});

test('a button held goes on when its step moves it away from under the pointer (#304), and ends when it is let go there', async ({ page }) => {
  test.setTimeout(120_000);
  await fresh(page, 'plane-change');
  await openWindow(page, 'launch');
  // As wide as that the summary's text takes one more line after the first step.
  await page.evaluate(() => { const w = (window as any).sendit.layout.windows.get('launch'); w.state.w = 370; w.win.render(); });
  const name = 'Inertial launch azimuth', plus = row(page, name).locator('.ui-step-btn.inc');
  await seal(page);
  const liftoff = () => plan<number>(page, 'start.params.0');
  const n = await undos(page), top = (await plus.boundingBox())!.y, lifts = await liftoff();
  const { box, x, y } = await hold(page, name, 6);
  // (The first step away from the reference launch adds a line to the summary above.)
  expect((await plus.boundingBox())!.y - top).toBeGreaterThan(8);
  // (The held button itself: the + of the row above, Liftoff's, may have come under the pointer instead.)
  expect(await plus.evaluate((b, [px, py]) => b.contains(document.elementFromPoint(px, py)), [x, y]), 'the pointer is not on it any more').toBe(false);
  // A hand is never quite still.
  await page.mouse.move(x + 1, y + 1);
  await repeats(plus, 1);
  expect(await liftoff(), 'the row above is not stepped by the hold').toBe(lifts);
  await page.mouse.up();
  await rests(page, box);
  expect(await liftoff(), 'nor by letting go').toBe(lifts);
  expect(await undos(page)).toBe(n + 1);
});

test('a button held ends when the pointer slides off it, wherever it is let go, and with its window', async ({ page }) => {
  test.setTimeout(180_000);
  await fresh(page);
  await openWindow(page, 'launch');
  const name = 'Parking orbit';
  const a = await hold(page, name, 3);
  await page.mouse.move(a.x - 200, a.y + 150, { steps: 3 });
  await rests(page, a.box);
  await page.mouse.move(a.x, a.y); // (back on it: it is over)
  await rests(page, a.box);
  await page.mouse.up();
  await rests(page, a.box);
  // Let go outside, in one go.
  const b = await hold(page, name, 3);
  await page.mouse.move(b.x + 400, b.y);
  await page.mouse.up();
  await rests(page, b.box);
  // The window it stands in is closed, or the browser goes to the back.
  const km = () => plan<number>(page, 'start.params.2');
  await hold(page, name, 3);
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await rests(page, km);
  await page.mouse.up();
  await hold(page, name, 3);
  await page.evaluate(() => (window as any).sendit.layout.windows.get('launch').close());
  await rests(page, km);
  await page.mouse.up();
});

test('every row fits its window, and the units stand in the boxes', async ({ page }) => {
  await fresh(page);
  await reveal(page, 'select.vehicle-preset');
  await page.locator('select.vehicle-preset').selectOption('falcon-9');
  await openWindow(page, 'launch');
  const cut = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.ui-number')].filter((r) => r.offsetParent).flatMap((r) => {
    const w = r.closest('.fw-body')!.getBoundingClientRect(), b = r.getBoundingClientRect(), i = r.querySelector('input')!;
    return b.left >= w.left && b.right <= w.right && i.scrollWidth <= i.clientWidth ? [] : [i.getAttribute('aria-label')];
  }));
  expect(cut).toEqual([]);
  expect(await page.locator('.ui-number:visible .ui-unit').count()).toBeGreaterThan(8);
});
