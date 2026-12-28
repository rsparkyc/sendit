/**
 * An edit of a burn in a long flight (#321). Before the edited flight there is a first look at its first days; the line on the map must not shrink
 * to that. What was drawn past it stays, dimmed, until the whole new flight is here, and no number is taken from it. The worker's results are held
 * back and given one at a time, so each state is looked at whatever the machine's speed.
 */
import { expect, test, type Page } from './test';
import { settled } from './flight';
import { holdResults, installHold, releaseOne, releaseResults } from './hold-results';
import { frames } from './view';

const BASE = 'http://localhost:4173';
const DAYS = 60;

test.skip(({ browserName }) => browserName !== 'chromium', 'UI checks run in Chromium');
test.use({ viewport: { width: 1440, height: 900 }, windows: ['burn', 'results'] });

interface Shown {
  /** The flight is the current plan's; a first look: how many days of it were flown. */
  current: boolean; look: number | null;
  /** The line on the map: where it ends (days), and a hash of its points. */
  end: number; hash: number;
  /** Days past which it is of the edit before (null: nowhere). */
  old: number | null;
  /** The scene's line of that part, and the event markers past the first look (all; those not dimmed). */
  dimmed: number; late: number; bright: string[];
  /** Where the flight's own result ends (days), the last event it has, and the last one the Events window lists. */
  finalT: number; lastEvent: number; listed: number;
  /** The timeline's marks past the first look that are not dimmed. */
  ticks: number;
}

const shown = (page: Page): Promise<Shown> => page.evaluate(() => {
  const app = (window as any).sendit, s = app.store.get(), r = s.replay, e = s.plan.epoch, path = app.lines.path(), day = (t: number) => (t - e) / 86400;
  let hash = 0;
  for (const x of path.points) hash = (hash * 31 + x) % 1e15;
  const past = r.preview === null ? Infinity : r.preview / 86400;
  const kept = r.kept?.from ?? Infinity;
  const late = app.listedEvents().filter((x: any) => day(x.ev.t) > past);
  const keys = new Set(late.map((x: any) => `ev:${x.index}`));
  const rows = [...document.querySelectorAll<HTMLElement>('.event-list .event-row[data-index]')].map((x) => Number(x.dataset.index));
  return {
    current: r.plan === s.plan, look: r.preview === null ? null : past, end: day(path.times.at(-1)), hash, old: kept < Infinity ? day(kept) : null,
    dimmed: app.scene.plannedOld?.group.children.length ?? 0, late: late.length,
    bright: [...document.querySelectorAll<HTMLElement>('.label.marker.ev')].filter((x) => x.style.display !== 'none' && keys.has(x.dataset.key!) && !x.classList.contains('old')).map((x) => x.textContent!),
    finalT: day(r.result.finalT), lastEvent: day(Math.max(...r.result.events.map((x: any) => x.t))), listed: Math.max(...rows, 0) - r.result.events.length,
    ticks: [...document.querySelectorAll<HTMLElement>('.scrubber .tick.event:not(.old)')].filter((x) => x.dataset.times!.split(',').every((t) => day(Number(t)) > past)).length,
  };
});

/** 60 days on the geostationary mission's transfer orbit, all of it drawn bright, burn 1 selected; the cursor at `day`. */
async function open(page: Page, day = 0.1): Promise<void> {
  await installHold(page);
  await page.goto(`${BASE}/`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`${BASE}/`);
  await settled(page);
  await page.evaluate(() => (window as any).sendit.editor.selectMission('geo-from-leo'));
  await settled(page);
  await page.evaluate((d) => (window as any).sendit.editor.setDuration(d * 86400), DAYS);
  await settled(page);
  await page.evaluate(() => (window as any).sendit.editor.addNode(1566, { kind: 'orbital', body: 'earth' }, [1500, 0, 0]));
  await settled(page);
  await page.evaluate((d) => {
    const w = (window as any).sendit, t = w.store.get().plan.epoch + d * 86400;
    w.viewSettings.span = 'all';
    w.store.set({ frame: { kind: 'inertial', center: w.bodies.indexOf('earth') }, selectedNode: 0, t, paused: true, loadingTarget: t, focus: w.bodies.indexOf('earth') });
    w.camera.setDistance(1.5e8, true);
  }, day);
  await settled(page);
  await page.waitForFunction(() => (window as any).sendit.camera.settled());
}

const prograde = (page: Page) => page.locator('.node-detail .ui-step', { has: page.locator('input[aria-label^="Prograde"]') });
/** The first look has come and its line is drawn. */
async function firstLook(page: Page): Promise<Shown> {
  await releaseOne(page);
  await page.waitForFunction(() => { const w = (window as any).sendit, s = w.store.get(); return s.replay.plan === s.plan && s.replay.preview !== null && !w.lines.pending(); }, null, { timeout: 60_000 });
  await frames(page);
  return shown(page);
}

/** The whole line is there, what is of the edit before dimmed; and what is said of the flight is the first look's own. */
function expectKept(x: Shown): void {
  expect(x.look, 'a first look').not.toBeNull();
  expect(x.look!).toBeLessThan(DAYS * 0.8);
  expect(x.end).toBeCloseTo(DAYS, 2);
  expect(x.old).toBeCloseTo(x.look!, 2);
  expect(x.dimmed).toBeGreaterThan(0);
  expect(x.late, 'events past the first look').toBeGreaterThan(0);
  expect(x.bright, 'old markers not dimmed').toEqual([]);
  expect(x.ticks, 'old timeline marks not dimmed').toBe(0);
  expect(x.finalT).toBeCloseTo(x.look!, 2);
  expect(x.lastEvent).toBeLessThanOrEqual(x.look!);
  expect(x.listed, 'events listed that are not the new flight\'s').toBeLessThan(0);
}
/** Nothing of an earlier edit is left. */
function expectNew(x: Shown, before: Shown): void {
  expect(x).toMatchObject({ current: true, look: null, old: null, dimmed: 0, bright: [], late: 0 });
  expect(x.end).toBeCloseTo(DAYS, 2);
  expect(x.finalT).toBeCloseTo(DAYS, 2);
  expect(x.hash).not.toBe(before.hash);
}

test('a value typed, a step and another before the flight is here: the line stays whole, the old part dimmed', async ({ page }) => {
  await open(page);
  const before = await shown(page);
  expect(before).toMatchObject({ look: null, old: null, dimmed: 0 });

  await holdResults(page);
  const field = prograde(page).locator('input');
  await field.fill('1510');
  await field.press('Enter');
  expectKept(await firstLook(page));
  await releaseResults(page);
  await settled(page);
  await frames(page);
  const typed = await shown(page);
  expectNew(typed, before);

  await holdResults(page);
  await prograde(page).locator('.ui-step-btn.inc').click();
  expectKept(await firstLook(page));
  // Another edit while the whole flight of the last one is still out.
  await field.fill('1530');
  await field.press('Enter');
  // (The run of the last one is given up; the next worker may fly the new plan with no first look. The line is whole at each step.)
  for (let now: Shown | null = null; !now?.current; ) {
    await releaseOne(page);
    await page.waitForFunction(() => !(window as any).sendit.lines.pending());
    await frames(page);
    now = await shown(page);
    expect(now.end).toBeCloseTo(DAYS, 2);
    if (now.current && now.look !== null) expectKept(now);
  }
  await releaseResults(page);
  await settled(page);
  await frames(page);
  expectNew(await shown(page), typed);
});

test('undo keeps the line too; a burn deleted meanwhile takes all that was kept with it', async ({ page }) => {
  await open(page);
  const before = await shown(page);
  await prograde(page).locator('.ui-step-btn.inc').click();
  await settled(page);
  await holdResults(page);
  await page.evaluate(() => (window as any).sendit.editor.undo());
  expectKept(await firstLook(page));
  await releaseResults(page);
  await settled(page);
  await frames(page);
  expect((await shown(page)).hash).toBe(before.hash);

  await holdResults(page);
  await page.evaluate(() => (window as any).sendit.editor.redo());
  expectKept(await firstLook(page));
  const gone = await page.evaluate(() => new Promise<{ kept: boolean; dimmed: number; highest: number }>((done) => {
    const w = (window as any).sendit;
    requestAnimationFrame(() => {
      w.editor.removeNode(0);
      requestAnimationFrame(() => {
        const p = w.lines.path()?.points ?? [];
        let highest = 0;
        for (let i = 0; i < p.length; i += 3) highest = Math.max(highest, Math.hypot(p[i], p[i + 1], p[i + 2]));
        done({ kept: !!w.store.get().replay.kept, dimmed: w.scene.plannedOld.group.children.length, highest });
      });
    });
  }));
  // What is left is the low orbit the burn began on, at 200 km.
  expect(gone).toMatchObject({ kept: false, dimmed: 0 });
  expect(gone.highest).toBeLessThan(6.7e6);
  await releaseResults(page);
  await settled(page);
});

test('a cursor past the first look: the craft stays on the map, its numbers wait for the flight', async ({ page }) => {
  await open(page, 40);
  // Close to it, so that the Earth is not in between.
  await page.evaluate(() => { const w = (window as any).sendit; w.store.set({ focus: -1 }); w.camera.setDistance(2e6, true); });
  await page.waitForFunction(() => (window as any).sendit.camera.settled());
  await frames(page);
  const craft = page.locator('.label[data-key="sc"]');
  await expect(craft.locator('.dot')).toBeVisible();
  await expect(craft).not.toHaveClass(/old/);
  const orbit = () => page.evaluate(() => (window as any).sendit.orbit());
  expect(await orbit()).not.toBeNull();
  await holdResults(page);
  await prograde(page).locator('.ui-step-btn.inc').click();
  expectKept(await firstLook(page));
  await expect(craft.locator('.dot')).toBeVisible();
  await expect(craft).toHaveClass(/old/);
  await expect.poll(orbit).toBeNull();
  await releaseResults(page);
  await settled(page);
  await frames(page);
  await expect(craft).not.toHaveClass(/old/);
  await expect.poll(orbit).not.toBeNull();
});
