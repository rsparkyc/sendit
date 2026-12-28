/**
 * The page holds ephemeris for a limited stretch of time: chunks of a long flight are dropped while the player looks at
 * another date, and come back later. What the map worked out along the flight without them (its nodes, events and markers, how
 * much of the line is drawn) is worked out again once they are back (#128). The checks wait for the chunks to be gone and
 * to be back, so none of this depends on how fast they are built.
 */
import { expect, test, type Page } from './test';
import { settled } from './flight';
import { openWindow, reveal } from './windows';

const BASE = 'http://localhost:4173';
const YEAR = 365.25 * 86400;

test.skip(({ browserName }) => browserName !== 'chromium', 'UI checks run in Chromium');
test.use({ viewport: { width: 1440, height: 900 } });

/** What the map has worked out along the flight, to the last bit. */
const worked = (page: Page) => page.evaluate(() => {
  const w = (window as any).sendit;
  return {
    of: w.crossingLabel(), nodes: w.crossings().map((c: any) => c.t), events: w.listedEvents().map((x: any) => x.ev.t),
    rows: [...document.querySelectorAll('.event-list .event-row')].map((e) => e.textContent), drawn: w.drawn(), pending: w.lines.pending(),
  };
});

/** Whether every one of the flight's chunks is here ('all'), or that of mission time `t` is gone. */
const chunks = (page: Page, what: 'all' | number) => page.waitForFunction((x) => {
  const w = (window as any).sendit, p = w.store.get().plan, at = (t: number) => w.eph.chunkIndex(p.epoch + t);
  if (x !== 'all') return !w.eph.has(at(x));
  for (let k = at(0); k <= at(p.duration); k++) if (!w.eph.has(k)) return false;
  return true;
}, what, { timeout: 60_000 });

/** Put the time cursor at a date, years from liftoff. */
async function lookAt(page: Page, years: number): Promise<void> {
  await page.evaluate((t) => { const s = (window as any).sendit.store; s.set({ loadingTarget: s.get().plan.epoch + t, paused: true }); }, years * YEAR);
  await page.waitForFunction(() => (window as any).sendit.store.get().loadingTarget === null, null, { timeout: 60_000 });
}
/** Look at dates farther and farther away until the chunk of mission time `t` has been dropped. */
async function dropChunk(page: Page, t: number, dates: readonly number[]): Promise<void> {
  for (const y of dates) {
    await lookAt(page, y);
    // All that is wanted around this date is here: seven chunks.
    await page.waitForFunction(() => { const w = (window as any).sendit, k = w.eph.chunkIndex(w.store.get().t); return [-3, -2, -1, 0, 1, 2, 3].every((d) => w.eph.has(k + d)); }, null, { timeout: 60_000 });
  }
  await chunks(page, t);
}

for (const { part, gone, dates, back } of [
  { part: 'end', gone: 11.9 * YEAR, dates: [-10, -20, -30, -40], back: [6, 11] },
  { part: 'start', gone: YEAR, dates: [22, 32, 42, 52], back: [6, 1] },
]) {
  test(`what was worked out without the ephemeris of the flight's ${part} is worked out again when that is back`, async ({ page }) => {
    // A small device's budget (chunk-pool.ts): 48 chunks, 17 years, of which this flight takes 12.
    await page.addInitScript(() => Object.defineProperty(navigator, 'hardwareConcurrency', { get: () => 4 }));
    await page.goto(`${BASE}/`);
    await page.evaluate(() => localStorage.clear());
    await page.goto(`${BASE}/`);
    await settled(page);
    await page.evaluate((year) => {
      const w = (window as any).sendit;
      w.editor.selectMission('sandbox');
      w.editor.setDuration(12 * year);
      w.editor.addNode(4000, { kind: 'orbital', body: 'earth' }, [4500, 0, 0]);
      w.editor.addNode(year, { kind: 'orbital', body: 'sun' }, [50, 0, 0]);
      w.store.set({ frame: { kind: 'inertial', center: w.bodies.indexOf('sun') } });
    }, YEAR);
    await settled(page);
    await chunks(page, 'all');
    await openWindow(page, 'results');
    const plane = async (id: string) => {
      await (await reveal(page, '.plane-sel')).selectOption(id);
      await page.waitForFunction((of) => { const w = (window as any).sendit; return !w.lines.pending() && w.crossingLabel().includes(of); }, id, { timeout: 60_000 });
    };
    await plane('ecliptic');
    const whole = await worked(page);
    expect(whole.nodes.length).toBeGreaterThan(8);
    expect(whole.rows.length, 'the Events list is there').toBeGreaterThan(8);
    await plane('equator');

    await dropChunk(page, gone, dates);
    await plane('ecliptic');
    const without = await worked(page);
    expect(without.nodes.length, 'nodes found without a part of the ephemeris').toBeLessThan(whole.nodes.length);

    for (const y of back) await lookAt(page, y);
    await chunks(page, 'all');
    await expect.poll(() => worked(page), { message: 'the same as with all of it from the start', timeout: 30_000 }).toEqual(whole);
  });
}
