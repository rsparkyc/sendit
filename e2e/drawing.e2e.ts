/**
 * Specs run without the map's drawing and the blur under the windows unless they ask for it (`drawing` in test.ts; README, "Browser tests
 * without drawing"). Here: that this is really so, and that a page is otherwise the same with and without. That the drawing and the blur are
 * there where they are asked for, smoke.e2e.ts checks too, on every engine.
 */
import { expect, openContext, test, type Drawing, type Page } from './test';
import { settled } from './flight';
import { countDraws, drawnAndBlurred, settleCamera } from './view';
import { toolButton } from './windows';

const BASE = 'http://localhost:4173';

test.skip(({ browserName }) => browserName === 'firefox', 'Firefox: CI Linux Firefox has no WebGL without a screen, and runs smoke.e2e.ts alone, drawn in full');
test.use({ viewport: { width: 1280, height: 800 } });

async function open(page: Page): Promise<void> {
  await page.goto(`${BASE}/#t=0&frame=in:earth&focus=earth&dist=4e7`);
  await settled(page);
}

test('a spec that does not ask for it has no map drawn and nothing blurred, in windows opened later too', async ({ page }) => {
  test.skip(process.env.SENDIT_DRAWING === 'full', 'SENDIT_DRAWING=full draws everywhere');
  await countDraws(page);
  await open(page);
  await toolButton(page, 'planner').click();
  await expect(page.locator('.planner')).toBeVisible();
  await settleCamera(page);
  const seen = await drawnAndBlurred(page);
  expect(seen.draws, 'drawn by WebGL').toBe(0);
  expect(seen.blur).toEqual(['none']);
  expect(seen.frames, 'the loop runs as ever').toBeGreaterThan(0);
});

test('the flight, the names, the places on the map and what is under the pointer are the same with the map drawn and not', async ({ browser }) => {
  const look = async (drawing: Drawing) => {
    const ctx = await openContext(browser, { viewport: { width: 1280, height: 800 } }, drawing);
    await countDraws(ctx);
    const page = await ctx.newPage();
    await open(page);
    await page.evaluate(() => {
      const w = (window as any).sendit;
      w.editor.selectMission('lunar-flyby');
      w.store.set({ paused: true, t: w.store.get().plan.epoch + 1800 });
    });
    await settled(page);
    await settleCamera(page);
    const seen = await page.evaluate(() => {
      const w = (window as any).sendit, s = w.store.get();
      const at = [600, 1200, 1800, 2400, 3000, 3600].map((t) => w.screenAt(t));
      return {
        places: [...at, ...w.bodies.map((_: string, i: number) => w.labelAt(String(i)))].map((q: any) => q && [q.x, q.y]),
        same: {
          digest: s.replay.result.digest, outcome: s.replay.result.outcome, link: w.shareUrl(),
          names: [...document.querySelectorAll('#labels .label .text')].filter((e) => (e as HTMLElement).offsetParent !== null).map((e) => e.textContent).sort(),
          picked: at.map((q: any) => q && w.pickAt(q.x, q.y).winner?.key),
        },
      };
    });
    const { draws } = await drawnAndBlurred(page);
    await ctx.close();
    return { ...seen, draws };
  };
  const off = await look('off'), full = await look('full');
  expect(off.draws).toBe(0);
  expect(full.draws).toBeGreaterThan(0);
  expect(full.same.digest).toBeTruthy();
  expect(off.same).toEqual(full.same);
  expect(full.places.filter(Boolean).length, 'places on the map').toBeGreaterThan(5);
  expect(off.places.map((q) => q !== null)).toEqual(full.places.map((q) => q !== null));
  off.places.forEach((q, i) => q?.forEach((x: number, k: number) => expect(Math.abs(x - full.places[i][k]), `place ${i}`).toBeLessThan(0.5)));
});
