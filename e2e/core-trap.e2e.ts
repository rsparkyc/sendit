/**
 * The Rust core stopping in the replay worker of the built site (#331): that flight fails with a message, and the next
 * one is flown by a new instance, without a reload and without the notice that asks for one. The panic is a real one: the
 * worker is handed an ephemeris chunk of the wrong size before its first flight.
 */
import { expect, test } from './test';

test.skip(({ browserName }) => browserName !== 'chromium', 'one browser: the unit tests cover the workers (src/app/core-trap.test.ts)');

test('a flight whose core stops fails alone: the next one is flown without a reload', async ({ page }, info) => {
  info.annotations.push({ type: 'core-errors-expected', description: 'the core is made to panic on purpose' });
  await page.addInitScript(() => {
    const post = Worker.prototype.postMessage as (...a: any[]) => void;
    let armed = true;
    Worker.prototype.postMessage = function (this: Worker, ...a: any[]) {
      if (armed && a[0]?.type === 'run') {
        armed = false;
        const k = (window as any).sendit.eph.chunkIndex(a[0].plan.epoch - 3600);
        post.call(this, { type: 'chunks', chunks: [{ k, coeffs: new Float64Array(3) }] });
      }
      post.apply(this, a);
    };
  });
  await page.goto('http://localhost:4173/');
  const state = () => page.evaluate(() => {
    const s = (window as any).sendit;
    return { errors: s.coreStats.errors, coreRuns: s.coreStats.coreRuns, failure: s.coreFailure(), notice: s.store.get().notice };
  });
  await page.waitForFunction(() => (window as any).sendit?.metrics.errors.length > 0, null, { timeout: 60_000 });
  const failed = await state();
  expect(failed.notice).toMatch(/^The replay failed: the physics engine \(Rust core\) stopped: .*chunk size does not match layout/);
  expect(failed).toMatchObject({ errors: 1, coreRuns: 0, failure: null });
  // (It asks for the same plan again.)
  await page.evaluate(() => (window as any).sendit.setExact(false));
  await page.waitForFunction(() => { const s = (window as any).sendit.store.get(); return s.replay && s.replay.plan === s.plan && s.replayStatus === 'idle' && s.replay.preview === null; }, null, { timeout: 60_000 });
  expect(await state()).toMatchObject({ errors: 1, failure: null });
  await expect(page.locator('.core-failure')).toHaveCount(0);
});
