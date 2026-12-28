/**
 * Ephemeris scheduling in the viewer, measured in the built site (Chromium):
 *  - jump 40 years ahead (2027 -> 2067) and time until the view shows that date;
 *  - warp at one year per second for 8 s: simulated time actually covered, and
 *    the share of frames spent waiting for chunks;
 *  - jump back to the middle of 1955 (near the start of the checkpoint asset, 1950-2100).
 * The flight is flown to its end first: playing then moves the time cursor alone, from where it is. Before that it
 * runs the flight's clock, and brings the cursor back to it (#237).
 * Numbers are printed; screenshots go to test-results/scheduling/.
 */
import { expect, test, type Page } from './test';

const BASE = 'http://localhost:4173';
const SHOTS = 'test-results/scheduling';
const YEAR = 365.25 * 86400;
/** One year per second, as an index into the app's WARP_RATES (store.ts). */
const YEAR_WARP = 10;

test.skip(({ browserName }) => browserName === 'firefox', 'Firefox: these flows run in Chromium and WebKit; Firefox has the smaller smoke.e2e.ts (and CI Linux Firefox has no WebGL)');
test.describe.configure({ mode: 'serial' });

const errors: string[] = [];

async function open(page: Page): Promise<void> {
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${BASE}/`);
  await page.evaluate(() => localStorage.clear());
  await page.waitForFunction(() => (window as any).sendit?.store.get().replay != null, null, { timeout: 120_000 }); // WebKit reports the outgoing page's in-flight worker fetches as errors if it is reloaded mid-load
  await page.goto(`${BASE}/`);
  await page.waitForFunction(() => {
    const s = (window as any).sendit?.store.get();
    return s && s.loadingTarget === null && s.replay !== null;
  }, null, { timeout: 120_000 });
}

/** The time cursor, as a year. */
const shownYear = (page: Page): Promise<number> => page.evaluate((Y) => 2000 + (window as any).sendit.store.get().t / Y, YEAR);

/** Jump to a date (as a year, 1955.5) and wait until the view shows it: how long that took, ms. */
async function jumpTo(page: Page, year: number): Promise<number> {
  return page.evaluate(async (target) => {
    const w = window as any;
    const t0 = performance.now();
    w.sendit.store.set({ loadingTarget: target, paused: true });
    await new Promise<void>((res) => {
      const f = () => (w.sendit.store.get().loadingTarget === null ? res() : requestAnimationFrame(f));
      f();
    });
    return performance.now() - t0;
  }, (year - 2000) * YEAR);
}

test('jump 40 years and warp at one year per second', async ({ page }) => {
  await open(page);
  // Play the flight to its end: there the clock stops by itself.
  await page.evaluate((warpIndex) => (window as any).sendit.store.set({ warpIndex, paused: false }), YEAR_WARP);
  await page.waitForFunction(() => { const s = (window as any).sendit.store.get(); return s.paused && s.now !== null; }, null, { timeout: 60_000 });
  expect(await page.evaluate(() => (window as any).sendit.warpRate())).toBe(YEAR);
  const jumpMs = await jumpTo(page, 2067);
  expect(await shownYear(page)).toBeCloseTo(2067, 6);
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${SHOTS}/1-after-jump-40y.png` });
  const warp = await page.evaluate(async ([YEAR, warpIndex]) => {
    const w = window as any;
    const st = w.sendit.store;
    const tStart = st.get().t;
    let frames = 0;
    let waiting = 0;
    st.set({ warpIndex, paused: false });
    const t0 = performance.now();
    await new Promise<void>((res) => {
      const f = () => {
        frames++;
        if (st.get().loadingTarget !== null) waiting++;
        if (performance.now() - t0 > 8000) res();
        else requestAnimationFrame(f);
      };
      requestAnimationFrame(f);
    });
    const wall = (performance.now() - t0) / 1000;
    st.set({ paused: true });
    return { simYears: (st.get().t - tStart) / YEAR, wall, frames, waiting, chunks: w.sendit.eph.chunks().length };
  }, [YEAR, YEAR_WARP] as const);
  await page.screenshot({ path: `${SHOTS}/2-after-warp.png` });
  // Forward from where it was: at most a year per second (a frame counts for at most 0.25 s, so a slow machine covers less).
  expect(warp.simYears).toBeGreaterThan(0);
  expect(warp.simYears).toBeLessThan(warp.wall + 1);
  const backMs = await jumpTo(page, 1955.5);
  expect(await shownYear(page)).toBeCloseTo(1955.5, 6);
  const chunks = await page.evaluate(() => (window as any).sendit.eph.chunks().length);
  console.log(
    `jump +40 y: ${jumpMs.toFixed(0)} ms; warp 1 y/s for ${warp.wall.toFixed(1)} s: covered ${warp.simYears.toFixed(2)} y ` +
      `(${(warp.simYears / warp.wall).toFixed(2)} y/s), ${warp.waiting}/${warp.frames} frames waiting, ${warp.chunks} chunks held; ` +
      `jump to 1955: ${backMs.toFixed(0)} ms, ${chunks} chunks held`,
  );
  expect(errors).toEqual([]);
});
