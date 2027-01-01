/**
 * A Sandbox flight of 160 years (docs/long-missions.md): flown whole, on planet positions past 2100, whose file is loaded for it and for
 * no ordinary mission. Nothing here depends on how long the positions take to build. Times are printed.
 */
import { expect, test } from './test';
import { settled } from './flight';
import { openFlightLength } from './windows';

const BASE = 'http://localhost:4173';
const YEAR = 365.25 * 86400;
const LATER = /checkpoints-2100-2500/;

test.skip(({ browserName }) => browserName !== 'chromium', 'UI checks run in Chromium');
test.use({ viewport: { width: 1440, height: 900 } });

test('a flight from 2027 to 2188, and back to a short one', async ({ page }) => {
  test.setTimeout(600_000);
  const errors: string[] = [], later: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('request', (r) => { if (LATER.test(r.url())) later.push(r.url()); });
  await page.goto(`${BASE}/`);
  await settled(page);
  await page.evaluate((year) => {
    const w = (window as any).sendit;
    w.editor.selectMission('sandbox');
    w.editor.setDuration(2 * year);
    w.editor.addNode(4000, { kind: 'orbital', body: 'earth' }, [6300, 0, 0]);
  }, YEAR);
  await settled(page);
  expect(later).toEqual([]);

  const chip = page.locator('.chip').first();
  const a = await page.evaluate((year) => { (window as any).sendit.editor.setDuration(161 * year); return performance.now(); }, YEAR);
  await expect(chip).toContainText(/Loading planet positions: \d+%/, { timeout: 60_000 });
  const flown = await page.waitForFunction(() => {
    const s = (window as any).sendit.store.get(), r = s.replay;
    return r && r.plan === s.plan && r.preview === null && s.replayStatus === 'idle' && { outcome: r.result.outcome, end: 2000 + r.result.finalT / 31557600, ms: r.replayMs, at: performance.now() };
  }, null, { timeout: 500_000 }).then((h) => h.jsonValue() as Promise<{ outcome: string; end: number; ms: number; at: number }>);
  console.log(`161 years: there after ${((flown.at - a) / 1000).toFixed(1)} s, flown in ${flown.ms.toFixed(0)} ms`);
  expect(flown.outcome).toBe('completed');
  expect(flown.end).toBeGreaterThan(2188);
  expect(later.length).toBeGreaterThan(0);
  await expect(chip).not.toContainText('Loading');

  // An edit flies it again with the positions it has: none is built anew.
  const built = () => page.evaluate(() => (window as any).sendit.pool.stats.built as number);
  const was = await built();
  await page.evaluate((year) => (window as any).sendit.editor.setDuration(160 * year), YEAR);
  await settled(page);
  expect(await built()).toBe(was);

  // The longest it can be comes from the positions there are.
  const length = await openFlightLength(page);
  await expect(length.locator('.flight-length-note:not(.early)')).toContainText('ends before 2500');
  await page.keyboard.press('Escape');
  await page.evaluate((year) => (window as any).sendit.editor.setDuration(2 * year), YEAR);
  await settled(page);
  expect(errors).toEqual([]);
});

test('a flight that leaves in 2152, when Jupiter to Neptune line up again', async ({ page }) => {
  await page.goto(`${BASE}/`);
  await settled(page);
  await page.evaluate((year) => {
    const w = (window as any).sendit;
    w.editor.selectMission('sandbox');
    w.editor.setStateStart('earth', 152 * year, [6.678e6, 0, 0, 0, 7725.8, 0]);
    w.editor.setDuration(2 * year);
    w.editor.addNode(4000, { kind: 'orbital', body: 'earth' }, [3600, 0, 0]);
  }, YEAR);
  await settled(page);
  const r = await page.evaluate(() => { const s = (window as any).sendit.store.get(); return { same: s.replay.plan === s.plan, outcome: s.replay.result.outcome, end: 2000 + s.replay.result.finalT / 31557600, notice: s.notice }; });
  expect(r).toEqual({ same: true, outcome: 'completed', end: expect.closeTo(2154, 3), notice: null });
});
