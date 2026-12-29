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
  await settled(page);
  // (The spacecraft is where the last frame drew it: one that began before the line was done may still be under way.)
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  expect((await line(page)).turn, `day ${day}`).toBeLessThan(1.5);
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
    expect(x.count - x.samples).toBeGreaterThan(7000);
    expect(x.count - x.samples).toBeLessThanOrEqual(10_000);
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

test('dragging the last burn of a long flight works out only what comes after it, and stays smooth before it', async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto(`${BASE}/`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`${BASE}/`);
  await settled(page);
  // 50 days in a low orbit, a burn, and a few more hours.
  await page.evaluate(() => {
    const w = (window as any).sendit, e = w.editor, burn = 50 * 86400;
    e.selectMission('sandbox');
    e.setDuration(burn + 20_000);
    e.addNode(burn, { kind: 'orbital', body: 'earth' }, [50, 0, 0]);
    e.setIgnition(0, burn);
    w.store.set({ paused: true, selectedNode: 0, focus: -1, t: w.store.get().plan.epoch + burn });
    w.camera.setDistance(3e7, true);
  });
  await settled(page);
  const handle = page.getByTestId('gizmo-prograde-plus'), grip = page.getByTestId('gizmo-time');
  await expect(async () => {
    if (!(await handle.isVisible())) await page.evaluate(() => { (window as any).sendit.camera.azimuth += 0.8; });
    await expect(handle).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 60_000 });
  await page.waitForTimeout(1000);
  const samples = (await line(page)).samples;
  expect(samples).toBeGreaterThan(15_000);
  // How often the ephemeris is asked for each line that is made: for all the bodies (the line, the events), and for some (the crossings of the equator).
  expect(await page.evaluate(() => (window as any).sendit.crossings().length)).toBeGreaterThan(500);
  await page.evaluate(() => {
    const w = (window as any).sendit, ask = w.eph.evaluate, some = w.eph.evaluateBodies;
    const made = ((window as any).made = { lines: 0, asked: 0, some: 0 });
    let last = w.lines.path();
    w.eph.evaluate = function (...a: unknown[]) { made.asked++; return ask.apply(this, a); };
    w.eph.evaluateBodies = function (...a: unknown[]) { made.some++; return some.apply(this, a); };
    const look = () => { const now = w.lines.path(); if (now !== last) made.lines++; last = now; requestAnimationFrame(look); };
    look();
  });
  const box = async (l: typeof handle) => { const b = (await l.boundingBox())!; return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
  const h = await box(handle), g = await box(grip), far = Math.hypot(h.x - g.x, h.y - g.y);
  await page.mouse.move(h.x, h.y);
  await page.mouse.down();
  for (let i = 1; i <= 15; i++) {
    const r = 20 + i;
    await page.mouse.move(h.x + ((h.x - g.x) / far) * r, h.y + ((h.y - g.y) / far) * r);
    await page.waitForTimeout(30);
  }
  await expect.poll(() => page.evaluate(() => (window as any).made.lines)).toBeGreaterThan(3);
  const made = await page.evaluate(() => ({ ...(window as any).made }));
  const during = await line(page);
  await page.mouse.up();
  console.log(`Drag: ${made.lines} lines of ${samples} samples, the ephemeris asked ${Math.round(made.asked / made.lines)} + ${Math.round(made.some / made.lines)} times for each; largest turn ${during.turn.toFixed(2)} degrees`);
  expect(made.asked / made.lines).toBeLessThan(0.2 * samples);
  expect(made.some / made.lines).toBeLessThan(0.2 * samples);
  expect(during.turn).toBeLessThan(1.5);
  await settled(page);
  expect((await line(page)).turn).toBeLessThan(1.5);
});
