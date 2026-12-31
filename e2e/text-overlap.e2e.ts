/**
 * No text is painted over another, or ends at the edge of a window, on flights of months and years, whose times are twice as long
 * as an hour's (T+1174d 03:14:37, 2030-03-29 14:10:07 UTC): the events of the Results window above all, and the other places
 * where it once was. Measured by overlap.ts, in every form of the clock, at the windows' own widths and the narrowest.
 */
import { CHAIN_LINK } from '../src/app/owner-chain-fixture';
import { expect, test, type Locator, type Page } from './test';
import { settled } from './flight';
import { textProblems } from './overlap';
import { openWindow, unfold, type WindowId } from './windows';

const BASE = 'http://localhost:4173';
const DAY = 86400;

test.skip(({ browserName }) => browserName !== 'chromium', 'UI checks run in Chromium');
test.use({ viewport: { width: 1440, height: 900 } });

/** A sandbox flight of `days`, with a burn of `dv` m/s in its first parking orbits. */
async function fly(page: Page, days: number, dv: number): Promise<void> {
  await page.goto(`${BASE}/`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`${BASE}/`);
  await settled(page);
  await page.evaluate(([d, dv]) => {
    const w = (window as any).sendit;
    w.editor.selectMission('sandbox');
    w.editor.setDuration(d);
    w.editor.addNode(6000, { kind: 'orbital', body: 'earth' }, [dv, 0, 0]);
    w.store.set({ selectedNode: null });
  }, [days * DAY, dv]);
  await settled(page);
}
const clock = (page: Page, m: 'met' | 'utc' | 'tdb') => page.evaluate((x) => (window as any).sendit.setTimeMode(x), m);
/** Give a window this width, or the least it takes. */
async function resize(page: Page, id: WindowId, win: Locator, width: number): Promise<void> {
  await page.evaluate(([id, w]) => { const x = (window as any).sendit.layout.windows.get(id); x.state.w = w; x.win.clamp(); }, [id, width] as const);
  if (width >= 320) await expect.poll(async () => (await win.boundingBox())!.width).toBe(width);
}
/** Text over text, or cut off. (An ellipsis is the other specs' business.) */
const problems = async (l: Locator) => {
  expect((await l.innerText()).trim(), `text to look at in ${l}`).not.toBe('');
  return (await textProblems(l)).filter((x) => x.kind !== 'short');
};

for (const { name, days, dv, longest } of [
  { name: 'months about the Earth', days: 150, dv: 2900, longest: /^T\+\d\dd / },
  { name: 'years about the Sun', days: 1500, dv: 4500, longest: /^T\+1\d{3}d / },
]) {
  test(`Results: no time runs under the name of its event, ${name}`, async ({ page }) => {
    test.setTimeout(240_000);
    await fly(page, days, dv);
    const win = await openWindow(page, 'results');
    const rows = win.locator('.event-list:not(.plane-list) .event-row');
    await expect(rows.locator('.emet').filter({ hasText: longest }).first()).toBeAttached();
    await expect(win.locator('.plane-list .event-row').first()).toBeAttached();
    /** Where the names begin, in both lists. */
    const names = () => win.locator('.event-row .ename').evaluateAll((all) => [...new Set(all.map((e) => Math.round(e.getBoundingClientRect().left)))]);
    for (const width of [510, 360, 240]) {
      await resize(page, 'results', win, width);
      let met: number[] = [];
      for (const m of ['met', 'utc', 'tdb', 'met'] as const) {
        await clock(page, m);
        // The lists scroll: what is seen at their start and at their end.
        for (const end of [false, true]) {
          await win.locator('.event-list').evaluateAll((all, end) => all.forEach((e) => { e.scrollIntoView(); e.scrollTop = end ? e.scrollHeight : 0; }), end);
          expect(await problems(win), `${width} px, ${m}`).toEqual([]);
        }
        const x = await names();
        expect(x, `the names' column, ${width} px, ${m}`).toHaveLength(1);
        if (m === 'met') { if (met.length) expect(x).toEqual(met); met = x; }
      }
    }
  });
}

test('Orbit, Δv, Launch, the number fields, the status bar and the timeline: no text is cut off or over another in a narrow place', async ({ page }) => {
  test.setTimeout(240_000);
  await fly(page, 4383, 4500);
  await page.evaluate(() => { const w = (window as any).sendit; w.store.set({ t: w.store.get().plan.epoch + 3000 * 86400, paused: true }); });
  // The last label of the scale ends before the box after it.
  await expect(page.locator('.scrub-axis .ax').last()).toHaveText('4383.0d');
  expect(await problems(page.locator('.scrubber'))).toEqual([]);
  await clock(page, 'utc');
  /** Every row of a window, scrolled to, in the narrowest it gets. `rows`: what its rows are, and there must be some of each. */
  const narrow = async (id: WindowId, rows: string[], ...folds: string[]) => {
    const win = await openWindow(page, id);
    for (const f of folds) await unfold(win, f);
    await resize(page, id, win, 200);
    for (const kind of rows) {
      const all = win.locator(kind).filter({ visible: true });
      await expect(all, `${kind} in ${id}`).not.toHaveCount(0);
      for (const row of await all.all()) {
        await row.evaluate((e) => e.scrollIntoView({ block: 'center' }));
        expect(await problems(row), id).toEqual([]); // (what the ascent leaves stays at the top of Launch, over the rows that scroll)
      }
    }
    await win.locator('.fw-close').click();
  };
  await narrow('orbit', ['.orbit-grid .ui-kv', '.orbit-grid .time-toggle']);
  await narrow('results', ['.budget .ui-kv', 'table'], 'Δv and propellant');
  await narrow('vehicle', ['.ui-kv', '.ui-step']);
  // A label longer than its column takes of the field, instead of running into it.
  await page.evaluate(() => (window as any).sendit.planner.open('chain'));
  await unfold(page.locator('.planner'), 'Budget, colors and search');
  const range = page.locator('.planner .ui-step', { hasText: 'Search range' });
  await range.scrollIntoViewIfNeeded();
  expect(await problems(range)).toEqual([]);
  // The planner at its narrowest: its dates whole.
  await page.evaluate(() => (window as any).sendit.planner.open('transfer'));
  const pl = page.locator('.planner');
  await unfold(pl, 'Dates');
  await pl.evaluate((e) => { (e as HTMLElement).style.width = '340px'; });
  const dates = pl.locator('.pl-days > .ui-step').filter({ visible: true });
  await expect(dates).toHaveCount(4);
  for (const row of await dates.all()) expect(await problems(row), 'dates').toEqual([]);
  await page.evaluate(() => (window as any).sendit.planner.close());
  // A mission that begins on a launcher: what its ascent leaves, with the name of the stage that reaches orbit.
  await page.evaluate(() => (window as any).sendit.editor.selectMission('lunar-flyby'));
  await settled(page);
  await narrow('launch', ['.ui-kv', '.ui-step'], 'Ascent breakdown');

  await page.setViewportSize({ width: 800, height: 700 });
  await page.evaluate(() => { document.querySelector('.topbar .chip')!.textContent = '✗ Projected: atmospheric entry'; });
  expect(await problems(page.locator('.topbar'))).toEqual([]);
});

test('A pass as planned and as expected now: its two dates stay in the popup of its mark, and in a narrow Correct course', async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto(`${BASE}/${CHAIN_LINK}&v=1~venus~in:venus~884092232.252~6~1~1.1837~1.1891~27.2568~0~`);
  await page.waitForFunction(() => {
    const s = (window as any).sendit?.store.get();
    return s && s.plannedState === 'ready' && s.replay?.plan === s.plan && s.replay.preview === null && s.replayStatus === 'idle';
  }, null, { timeout: 120_000 });
  await page.evaluate(() => (window as any).sendit.camera.setDistance(1.6e9, true));
  const pop = page.locator('.tap-pop');
  for (const m of ['met', 'utc', 'tdb'] as const) {
    await clock(page, m);
    // (Two clicks soon after each other are a double click, which looks at the pass and shows no popup.)
    await expect(async () => {
      await page.locator('.label.planned-pass .text').filter({ hasText: 'Planned Venus' }).click();
      await expect(pop.locator('.pass-now')).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 20_000 });
    // (Nothing cuts it off there: it would run out over the map.)
    const past = await pop.evaluate((e) => e.querySelector('.pass-now table')!.getBoundingClientRect().right - (e.getBoundingClientRect().right - parseFloat(getComputedStyle(e).paddingRight)));
    expect(past, m).toBeLessThanOrEqual(1);
    expect(await problems(pop), m).toEqual([]);
    await pop.getByRole('button', { name: 'Dismiss' }).click();
  }
  await page.locator('.cb-course').click();
  const pl = page.locator('.planner');
  await unfold(pl, 'The flight as planned');
  for (const width of [460, 340]) {
    await pl.evaluate((e, w) => { (e as HTMLElement).style.width = `${w}px`; }, width);
    for (const m of ['met', 'utc', 'tdb'] as const) {
      await clock(page, m);
      expect(await problems(pl.locator('.pl-course')), `${width} px, ${m}`).toEqual([]);
    }
  }
});
