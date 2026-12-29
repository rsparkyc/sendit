/**
 * The flight's drawn line is a smooth curve in a low orbit (smooth-path.ts): also on a flight of years, whose samples lie some 12
 * degrees apart there, wherever the time cursor goes, and in frames that turn.
 */
import { expect, test, type Page } from './test';
import { settled } from './flight';

const BASE = 'http://localhost:4173';

test.skip(({ browserName }) => browserName !== 'chromium', 'UI checks run in Chromium');
test.use({ viewport: { width: 1440, height: 900 } });

interface Line { count: number; samples: number; turn: number; off: number }
/** The line within 50 minutes of the time cursor: the largest turn between chords (degrees), and how far the spacecraft is from it (m). */
const line = (page: Page): Promise<Line> => page.evaluate(() => {
  const w = (window as any).sendit, s = w.store.get(), { times, points: p } = w.lines.path();
  let turn = 0, off = Infinity;
  const at: number[] = [...w.lines.craft()];
  for (let i = 1; i < times.length - 1; i++) {
    if (Math.abs(times[i] - s.t) > 3000) continue;
    const u = [0, 1, 2].map((k) => p[3 * i + k] - p[3 * i - 3 + k]), v = [0, 1, 2].map((k) => p[3 * i + 3 + k] - p[3 * i + k]), c = at.map((x, k) => x - p[3 * i + k]);
    const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    turn = Math.max(turn, Math.acos(Math.min(1, dot(u, v) / Math.sqrt(dot(u, u) * dot(v, v)))));
    const f = Math.max(0, Math.min(1, dot(c, v) / dot(v, v)));
    off = Math.min(off, Math.hypot(...c.map((x, k) => x - f * v[k])));
  }
  return { count: times.length, samples: s.replay.samples.length / 8, turn: (turn * 180) / Math.PI, off };
});
const lookAt = async (page: Page, day: number) => {
  await page.evaluate((d) => { const w = (window as any).sendit, e = w.store.get().plan.epoch; w.store.set({ paused: true, t: e + d * 86400 }); }, day);
  await expect.poll(async () => (await line(page)).turn).toBeLessThan(1.5);
  await settled(page);
};

test('a low orbit is drawn as a curve around the cursor on a flight of many revolutions, in every frame', async ({ page }) => {
  await page.goto(`${BASE}/`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`${BASE}/`);
  await settled(page);
  await page.evaluate(() => { const e = (window as any).sendit.editor; e.selectMission('sandbox'); e.setDuration(150 * 86400); });
  await settled(page);
  for (const day of [0.1, 90, 40]) {
    await lookAt(page, day);
    const x = await line(page);
    // Some 2,400 revolutions: the points between the samples are capped.
    expect(x.samples).toBeGreaterThan(50_000);
    expect(x.count - x.samples).toBeGreaterThan(20_000);
    expect(x.count - x.samples).toBeLessThanOrEqual(30_000);
    // The spacecraft is on the line.
    expect(x.off).toBeLessThan(400);
  }
  for (const frame of ['surface', 'rotating']) {
    await page.evaluate((kind) => { const w = (window as any).sendit, i = (b: string) => w.bodies.indexOf(b); w.store.set({ frame: { kind, center: i('earth'), ...(kind === 'rotating' ? { secondary: i('moon') } : {}) } }); }, frame);
    await settled(page);
    const x = await line(page);
    expect(x.turn, frame).toBeLessThan(1.5);
    expect(x.off, frame).toBeLessThan(400);
  }
});
