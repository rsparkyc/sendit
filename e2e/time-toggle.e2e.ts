/**
 * Switching the time display (MET/UTC) or the distance display is display only:
 * it must not replace the replay (which rebuilt the whole drawn trajectory and
 * every panel: multi-second stalls on a long mission) nor fly the plan again.
 * Checked structurally (replay identity, store notifications), not by wall clock.
 */
import { expect, test } from './test';

const BASE = 'http://localhost:4173';

test.skip(({ browserName }) => browserName !== 'chromium', 'runs in Chromium');

test('the MET/UTC toggle re-renders times without touching the replay', async ({ page }) => {
  await page.goto(`${BASE}/`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`${BASE}/`);
  const settled = () => page.waitForFunction(() => {
    const s = (window as any).sendit?.store.get();
    return s && s.replay && s.replay.plan === s.plan && s.replayStatus === 'idle' && s.replay.preview === null;
  }, null, { timeout: 120_000 });
  await settled();
  await page.evaluate(() => (window as any).sendit.editor.selectMission('venus-to-mercury'));
  await settled();
  const clock = page.locator('.tb-met');
  const before = await clock.textContent();
  await page.evaluate(() => {
    const w = window as any;
    w.__tt = { replay: w.sendit.store.get().replay, replayChanges: 0, running: 0 };
    w.sendit.store.subscribe((s: any, p: any) => {
      if (s.replay !== p.replay) w.__tt.replayChanges++;
      if (s.replayStatus !== 'idle' && s.replayStatus !== p.replayStatus) w.__tt.running++;
    });
  });
  const ms = await page.evaluate(() => { const a = performance.now(); (document.querySelector('.tb-met') as HTMLElement).click(); return performance.now() - a; });
  console.log(`toggle click handled in ${ms.toFixed(1)} ms`);
  await expect(clock).not.toHaveText(before ?? '');
  await page.evaluate(() => (window as any).sendit.setDistanceMode('radius'));
  await page.waitForTimeout(300);
  const r = await page.evaluate(() => { const w = window as any; return { same: w.sendit.store.get().replay === w.__tt.replay, changes: w.__tt.replayChanges, running: w.__tt.running }; });
  expect(r).toEqual({ same: true, changes: 0, running: 0 });
});
