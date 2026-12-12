/**
 * Deleting a burn (a departure burn, say) must not leave the old trajectory on screen until the new replay
 * arrives: the flight past the deleted burn is cut away at once, and no late result for the old plan is drawn
 * (replay-trim.ts, ReplayClient.invalidate). Desktop and a 360 px phone.
 */
import { expect, test, type Page } from './test';

const BASE = 'http://localhost:4173';
const SHOTS = 'test-results/delete-node';

test.skip(({ browserName }) => browserName === 'firefox', 'Firefox: these flows run in Chromium and WebKit; Firefox has the smaller smoke.e2e.ts (and CI Linux Firefox has no WebGL)');

async function settled(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const s = (window as any).sendit?.store.get();
    return s && s.replay && s.replay.plan === s.plan && s.replayStatus === 'idle' && s.replay.preview === null && s.loadingTarget === null;
  }, null, { timeout: 120_000 });
}

async function fresh(page: Page): Promise<void> {
  await page.goto(`${BASE}/`);
  await page.evaluate(() => localStorage.clear());
  await settled(page);
  await page.goto(`${BASE}/`);
  await settled(page);
  await page.locator('select.mission-select').selectOption('geo-from-leo', { force: true });
  await settled(page);
}

for (const [name, viewport] of [['desktop', { width: 1280, height: 800 }], ['phone', { width: 360, height: 740 }]] as const) {
  test(`${name}: deleting a departure burn drops its trajectory at once`, async ({ page }) => {
    test.setTimeout(240_000);
    await page.setViewportSize(viewport);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await fresh(page);
    // A departure burn (an escape from low orbit), selected.
    await page.evaluate(() => {
      const w = (window as any).sendit;
      w.editor.addNode(4000, { kind: 'orbital', body: 'earth' }, [3300, 0, 0]);
      w.store.set({ paused: true });
    });
    await settled(page);
    await page.evaluate(() => (window as any).sendit.store.set({ selectedNode: 0 }));
    const del = page.getByRole('button', { name: /^Delete this node/ });
    await del.scrollIntoViewIfNeeded();
    const cut = await page.evaluate(() => {
      const s = (window as any).sendit.store.get();
      return s.plan.epoch + s.plan.burns[0].start;
    });
    // Record every replay the page shows from the deletion on.
    await page.evaluate(() => {
      const w = (window as any).sendit;
      const seen: { current: boolean; last: number }[] = [];
      (window as any).__seen = seen;
      w.store.subscribe((s: any, p: any) => {
        if (s.replay === p.replay || !s.replay) return;
        const S = 8, x = s.replay.samples;
        seen.push({ current: s.replay.plan === s.plan, last: x.length ? x[x.length - S] : NaN });
      });
    });
    await del.click();
    // Right after the click (no waiting): what is drawn is the new plan's, and stops before the deleted burn.
    const now = await page.evaluate(() => {
      const s = (window as any).sendit.store.get();
      const r = s.replay;
      const x: Float64Array | undefined = r?.samples;
      return { burns: s.plan.burns.length, current: !r || r.plan === s.plan, last: x && x.length ? x[x.length - 8] : null, status: s.replayStatus };
    });
    expect(now.burns).toBe(0);
    expect(now.current).toBe(true);
    if (now.last !== null) expect(now.last).toBeLessThan(cut);
    expect(now.status).not.toBe('idle');
    await page.screenshot({ path: `${SHOTS}/${name}-just-deleted.png` });
    await settled(page);
    await page.screenshot({ path: `${SHOTS}/${name}-replayed.png` });
    // No replay of the old plan was drawn after the deletion.
    const seen = await page.evaluate(() => (window as any).__seen as { current: boolean; last: number }[]);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((e) => e.current)).toBe(true);
    expect(errors).toEqual([]);
  });
}
