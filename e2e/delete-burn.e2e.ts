/**
 * Deleting or disabling a burn (issue #134): the flight past it is gone from the map at once, not when the edited plan's replay
 * arrives, and no late result for the old plan is drawn. The replay worker's results are held back here, so what is shown
 * in between is checked whatever the machine's speed; what the click does is looked at from inside the page, as it happens.
 */
import { expect, test, type Page } from './test';
import { settled } from './flight';
import { frames } from './view';

const BASE = 'http://localhost:4173';

test.skip(({ browserName }) => browserName !== 'chromium', 'UI checks run in Chromium');
test.use({ viewport: { width: 1440, height: 900 }, windows: ['burn'] });

/** The burns are prograde ones from the sandbox's low orbit, at these mission times. */
async function open(page: Page, burns: readonly (readonly [number, number])[]): Promise<void> {
  await page.addInitScript(() => {
    // Hold the replay worker's results while __hold.on, and give them all in order on release.
    const hold = { on: false, waiting: [] as (() => void)[], release() { this.on = false; for (const f of this.waiting.splice(0)) f(); } };
    (window as any).__hold = hold;
    const setter = Object.getOwnPropertyDescriptor(Worker.prototype, 'onmessage')!.set!;
    window.Worker = class extends Worker {
      set onmessage(f: (e: MessageEvent) => void) {
        setter.call(this, (e: MessageEvent) => {
          if (hold.on && e.data?.type === 'result' && 'preview' in e.data) hold.waiting.push(() => f(e));
          else f(e);
        });
      }
    };
  });
  await page.goto(`${BASE}/`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`${BASE}/`);
  await settled(page);
  await page.evaluate(() => { const e = (window as any).sendit.editor; e.selectMission('sandbox'); e.setDuration(10 * 86400); });
  await settled(page);
  for (const [t, dv] of burns) {
    await page.evaluate(([x, v]) => (window as any).sendit.editor.addNode(x, { kind: 'orbital', body: 'earth' }, [v, 0, 0]), [t, dv]);
    await settled(page);
  }
  // Each replay put on the page from here on: whether it was the plan's of that moment.
  await page.evaluate(() => {
    const w = window as any;
    w.__seen = [];
    w.sendit.store.subscribe((s: any, p: any) => { if (s.replay && s.replay !== p.replay) w.__seen.push(s.replay.plan === s.plan); });
  });
}

const samplesOf = (page: Page): Promise<number[][]> => page.evaluate(() => {
  const r = (window as any).sendit.store.get().replay, out: number[][] = [];
  for (let i = 0; r && i < r.samples.length; i += 8) out.push(Array.from(r.samples.subarray(i, i + 8)));
  return out;
});

/** Select burn i and click a button of its line with the mouse; what the page shows as soon as the click has been handled. */
async function click(page: Page, i: number, name: RegExp): Promise<{ current: boolean; burns: number; status: string; samples: number[][] }> {
  await page.evaluate((k) => (window as any).sendit.store.set({ selectedNode: k }), i);
  const button = page.getByRole('button', { name });
  await button.scrollIntoViewIfNeeded();
  await page.evaluate(() => {
    // The last subscriber: it sees the edit once the page is through with it, before anything can arrive or be drawn.
    const w = window as any;
    const stop = w.sendit.store.subscribe((s: any, p: any) => {
      if (s.plan === p.plan) return;
      stop();
      const r = s.replay, samples: number[][] = [];
      for (let k = 0; r && k < r.samples.length; k += 8) samples.push(Array.from(r.samples.subarray(k, k + 8)));
      w.__clicked = { current: r?.plan === s.plan, burns: s.plan.burns.length, status: s.replayStatus, samples };
    });
  });
  await button.click();
  return page.evaluate(() => (window as any).__clicked);
}

/** How far (m) the shown samples are from flight `x` at most, x interpolated (cubic Hermite) at their times. */
function apart(shown: readonly number[][], x: readonly number[][]): number {
  let j = 0, worst = 0;
  for (const p of shown) {
    while (j < x.length - 2 && x[j + 1][0] <= p[0]) j++;
    const a = x[j], b = x[j + 1], h = b[0] - a[0], s = Math.min(1, (p[0] - a[0]) / h), s2 = s * s, s3 = s2 * s;
    const d = [1, 2, 3].map((c) => (2 * s3 - 3 * s2 + 1) * a[c] + (s3 - 2 * s2 + s) * h * a[c + 3] + (3 * s2 - 2 * s3) * b[c] + (s3 - s2) * h * b[c + 3] - p[c]);
    worst = Math.max(worst, Math.hypot(d[0], d[1], d[2]));
  }
  return worst;
}

/** How many times the timeline marks (with no burn left: events and plane crossings), and those that are not the shown flight's. */
const timelineMarks = (page: Page): Promise<{ count: number; foreign: number[] }> => page.evaluate(() => {
  const w = (window as any).sendit;
  const own = new Set<number>([...w.store.get().replay.result.events, ...w.crossings()].map((x: any) => x.t));
  const marked = [...document.querySelectorAll<HTMLElement>('.scrubber .tick')].flatMap((e) => e.dataset.times!.split(',').map(Number));
  return { count: marked.length, foreign: marked.filter((t) => !own.has(t)) };
});

const release = (page: Page) => page.evaluate(() => (window as any).__hold.release());
const seen = (page: Page): Promise<boolean[]> => page.evaluate(() => (window as any).__seen);

test('a deleted departure burn takes its flight with it at once; undo brings it back', async ({ page }) => {
  await open(page, [[4000, 3300]]);
  const before = await samplesOf(page);
  await page.waitForFunction(() => (window as any).sendit.band() !== null, null, { timeout: 60_000 });
  await page.evaluate(() => { (window as any).__hold.on = true; });
  const now = await click(page, 0, /^Delete burn 1$/);
  expect(now).toMatchObject({ current: true, burns: 0, status: 'running' });
  await frames(page);
  // Drawn without the burn's error band, and still so while the new replay is out.
  expect(await page.evaluate(() => (window as any).sendit.band())).toBeNull();
  expect((await samplesOf(page)).length).toBe(now.samples.length);
  expect((await timelineMarks(page)).foreign).toEqual([]);
  await release(page);
  await settled(page);
  await frames(page);
  // The timeline's marks are the new flight's too.
  const marks = await timelineMarks(page);
  expect(marks.count).toBeGreaterThan(0);
  expect(marks.foreign).toEqual([]);
  const after = await samplesOf(page);
  expect(apart(now.samples, after)).toBeLessThan(1000);
  // (The old flight is nowhere near: the check above can tell.)
  expect(apart(before, after)).toBeGreaterThan(1e8);
  expect(await seen(page)).not.toContain(false);

  await page.evaluate(() => (window as any).sendit.editor.undo());
  await settled(page);
  expect(await samplesOf(page)).toEqual(before);
});

test('a replay of the old plan still out when the burn is deleted is never drawn', async ({ page }) => {
  await open(page, [[4000, 3300]]);
  await page.evaluate(() => {
    const w = window as any;
    w.__hold.on = true;
    w.sendit.editor.updateNode(0, { dv: [3200, 0, 0] });
  });
  await page.waitForFunction(() => (window as any).__hold.waiting.length > 0);
  const now = await click(page, 0, /^Delete burn 1$/);
  expect(now).toMatchObject({ current: true, burns: 0 });
  await release(page);
  await settled(page);
  expect(apart(now.samples, await samplesOf(page))).toBeLessThan(1000);
  expect(await seen(page)).not.toContain(false);
});

test('a disabled second burn leaves the flight through the first one', async ({ page }) => {
  await open(page, [[4000, 1500], [40_000, 1500]]);
  await page.evaluate(() => { (window as any).__hold.on = true; });
  const now = await click(page, 1, /^Disable burn 2$/);
  expect(now).toMatchObject({ current: true, burns: 1, status: 'running' });
  const [first, second] = [4000, 40_000].map((t) => t + now.samples[0][0]);
  expect(now.samples.at(-1)![0]).toBeGreaterThan(first + 1000);
  expect(now.samples.at(-1)![0]).toBeLessThan(second);
  await release(page);
  await settled(page);
  expect(apart(now.samples, await samplesOf(page))).toBeLessThan(1000);
  expect(await seen(page)).not.toContain(false);
});
