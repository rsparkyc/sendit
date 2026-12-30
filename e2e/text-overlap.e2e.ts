/**
 * No text is painted over another, or ends at the edge of a window, on flights of months and years, whose times are twice as long
 * as an hour's (T+1174d 03:14:37, 2030-03-29 14:10:07 UTC): the events of the Results window above all, and the other places
 * where it once was. Measured by overlap.ts, in every form of the clock, at the windows' own widths and the narrowest.
 */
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
const problems = async (l: Locator) => (await textProblems(l)).filter((x) => x.kind !== 'short');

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

test('Orbit, Δv, Launch, the status bar and the timeline: no text is cut off or over another in a narrow place', async ({ page }) => {
  test.setTimeout(240_000);
  await fly(page, 4383, 4500);
  await page.evaluate(() => { const w = (window as any).sendit; w.store.set({ t: w.store.get().plan.epoch + 3000 * 86400, paused: true }); });
  // The last label of the scale ends before the box after it.
  expect(await problems(page.locator('.scrubber'))).toEqual([]);
  await clock(page, 'utc');
  for (const id of ['orbit', 'results', 'launch'] as const) {
    const win = await openWindow(page, id);
    if (id === 'results') await unfold(win, 'Δv and propellant');
    if (id === 'launch') await unfold(win, 'Altitude and azimuth charts');
    await resize(page, id, win, 240);
    for (const box of await win.locator('.kv, table, .ui-step, .chart').all()) {
      await box.evaluate((e) => e.scrollIntoView({ block: 'center' }));
      expect(await problems(win), id).toEqual([]);
    }
    await win.locator('.fw-close').click();
  }
  await page.setViewportSize({ width: 800, height: 700 });
  await page.evaluate(() => { document.querySelector('.topbar .chip')!.textContent = '✗ Projected: atmospheric entry'; });
  expect(await problems(page.locator('.topbar'))).toEqual([]);
});
