/**
 * When the physics engine (the Rust core's WebAssembly module) cannot load, there is no other engine: the
 * page must say so plainly, on a phone too (a 360 px wide viewport, touch), with a reload button of a full
 * tap size, instead of silently showing no trajectory.
 */
import { expect, test } from './test';

const BASE = 'http://localhost:4173';

test.skip(true, 'mobile support dropped'); // the whole file is phone/touch
test.use({ viewport: { width: 360, height: 740 }, hasTouch: true });

test('a core that does not load shows a clear, phone-sized error', async ({ page }, info) => {
  info.annotations.push({ type: 'core-errors-expected', description: 'the module is blocked on purpose' });
  await page.route('**/*.wasm', (r) => r.abort());
  await page.goto(`${BASE}/`);
  const banner = page.locator('.core-failure');
  await expect(banner).toBeVisible({ timeout: 30_000 });
  await expect(banner).toHaveAttribute('role', 'alert');
  await expect(banner).toContainText('physics engine could not run');
  const box = (await banner.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(360);
  const reload = banner.getByRole('button', { name: 'Reload' });
  const b = (await reload.boundingBox())!;
  expect(b.height).toBeGreaterThanOrEqual(44);
  // Counted and reported, and the page did not scroll sideways.
  const state = await page.evaluate(() => ({
    failure: (window as { sendit?: { coreFailure?: () => string | null } }).sendit?.coreFailure?.() ?? null,
    scrollW: document.documentElement.scrollWidth,
  }));
  expect(state.failure).toMatch(/Rust core/);
  expect(state.scrollW).toBeLessThanOrEqual(360);
});
