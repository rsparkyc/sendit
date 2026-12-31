/**
 * The flight's drawn line is a smooth curve in a low orbit (smooth-path.ts): also on a flight of years, whose samples lie some 12
 * degrees apart there, wherever the time cursor goes, and in frames that turn. And what dragging a burn costs for each line drawn.
 */
import { expect, test, type Page } from './test';
import { settled } from './flight';
import { holdResults, installHold, releaseHeld, releaseOne, releaseResults } from './hold-results';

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
    expect(x.count - x.samples).toBeLessThanOrEqual(13_500);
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

/** Vertices and the largest corner, degrees, of each line as it is on the graphics card. */
const cornersOf = (page: Page): Promise<Record<string, [number, number]>> => page.evaluate(() => {
  const { scene } = (window as any).sendit, out: Record<string, [number, number]> = {};
  for (const part of ['trajectory', 'planned', 'plannedFaint', 'coast', 'coastFaint']) {
    let most = 0, count = 0;
    for (const s of scene[part].segs) {
      const v = s.line.geometry.getAttribute('position').array;
      for (let i = 3; i + 3 < v.length; i += 3) {
        const x = [0, 1, 2].map((k) => v[i + k] - v[i - 3 + k]), y = [0, 1, 2].map((k) => v[i + 3 + k] - v[i + k]);
        count++;
        most = Math.max(most, Math.acos(Math.max(-1, Math.min(1, (x[0] * y[0] + x[1] * y[1] + x[2] * y[2]) / Math.hypot(...x) / Math.hypot(...y)))));
      }
    }
    out[part] = [count, (most * 180) / Math.PI];
  }
  return out;
});

test('every revolution of a long flight and of the coast past its next burn is drawn without corners, not only those near the cursor', async ({ page }) => {
  await page.goto(`${BASE}/`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`${BASE}/`);
  await settled(page);
  // 18 hours in a low orbit, a burn to a high one and 100 days there; the coast without that burn is some 9 days of the low one.
  await page.evaluate(() => {
    const e = (window as any).sendit.editor, burn = 0.77 * 86400;
    e.selectMission('sandbox');
    e.setDuration(100 * 86400);
    e.addNode(burn, { kind: 'orbital', body: 'earth' }, [2820, 0, 0]);
    e.setIgnition(0, burn);
  });
  await settled(page);
  const corners = await cornersOf(page);
  console.log(`Vertices and largest corner: ${JSON.stringify(corners)}`);
  expect(corners.plannedFaint[0]).toBeGreaterThan(5000);
  expect(corners.coastFaint[0]).toBeGreaterThan(20_000);
  // (With points around the burn only, the coast's is 14 degrees.)
  for (const part of Object.keys(corners)) expect(corners[part][1], part).toBeLessThan(4);
});

test('the coast past a dragged burn is as smooth after the release as before the drag', async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto(`${BASE}/`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`${BASE}/`);
  await settled(page);
  // 18 hours in a low orbit, a burn, and 30 days in a high one: the purple coast goes on past the burn in the low one, 3 revolutions of it bright.
  await page.evaluate(() => {
    const w = (window as any).sendit, e = w.editor, burn = 0.77 * 86400;
    e.selectMission('sandbox');
    e.setDuration(30 * 86400);
    e.addNode(burn, { kind: 'orbital', body: 'earth' }, [2820, 0, 0]);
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
  const before = await cornersOf(page);
  expect(before.coast[1], 'before the drag').toBeLessThan(1.1);
  const dv = () => page.evaluate(() => JSON.stringify((window as any).sendit.store.get().plan.burns[0]));
  const was = await dv();
  const box = async (l: typeof handle) => { const b = (await l.boundingBox())!; return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
  const h = await box(handle), g = await box(grip), far = Math.hypot(h.x - g.x, h.y - g.y);
  await page.mouse.move(h.x, h.y);
  await page.mouse.down();
  await page.mouse.move(h.x + ((h.x - g.x) / far) * 25, h.y + ((h.y - g.y) / far) * 25, { steps: 15 });
  await expect.poll(dv).not.toBe(was);
  await page.mouse.up();
  await settled(page);
  // (It was drawn with the few points a drag allows, two revolutions, and stayed so: 14 degrees in the third.)
  await expect.poll(async () => (await cornersOf(page)).coast[1], { timeout: 30_000 }).toBeLessThan(1.1);
  const after = await cornersOf(page);
  console.log(`Coast before the drag ${JSON.stringify(before.coast)}, after ${JSON.stringify(after.coast)}, faint ${JSON.stringify(after.coastFaint)}`);
  expect(after.coast[0]).toBeGreaterThan(1000);
  expect(after.coastFaint[1]).toBeLessThan(4);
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

test('dragging a burn with a long flight after it works out only what the preview has newly flown, and ends as a flight worked out whole', async ({ page }) => {
  test.setTimeout(400_000);
  await page.goto(`${BASE}/`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`${BASE}/`);
  await settled(page);
  // 5 days in a low orbit, a burn to a high one, and 120 days there; the cursor is near the launch (#378: a burn at 300 days of 509).
  await page.evaluate(() => {
    const w = (window as any).sendit, e = w.editor, burn = 5 * 86400;
    e.selectMission('sandbox');
    e.setDuration(burn + 120 * 86400);
    e.addNode(burn, { kind: 'orbital', body: 'earth' }, [2600, 0, 0]);
    e.setIgnition(0, burn);
    w.store.set({ paused: true, selectedNode: 0, focus: w.bodies.indexOf('earth'), t: w.store.get().plan.epoch + 4600 });
    w.camera.setDistance(1.2e8, true);
  });
  await settled(page);
  const handle = page.getByTestId('gizmo-prograde-plus'), grip = page.getByTestId('gizmo-time');
  await expect(async () => {
    if (!(await handle.isVisible())) await page.evaluate(() => { (window as any).sendit.camera.azimuth += 0.8; });
    await expect(handle).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 60_000 });
  await page.waitForTimeout(1000);
  const after = await page.evaluate(() => { const s = (window as any).sendit.store.get(), x = s.replay.samples, from = s.plan.epoch + s.plan.burns[0].start; let n = 0; for (let i = 0; i < x.length; i += 8) if (x[i] > from) n++; return n; });
  expect(after).toBeGreaterThan(10_000);
  // Bodies looked up in the ephemeris, and vertices sent to the graphics card, for each line that is made.
  await page.evaluate(() => {
    const w = (window as any).sendit, ask = w.eph.evaluate, some = w.eph.evaluateBodies, sent = w.lines.sent(), flown = w.replayStats.previewSamples;
    const made = ((window as any).made = { lines: 0, placed: 0, sent: 0, flown: 0 });
    let last = w.lines.path(), inside = false;
    w.eph.evaluate = function (...a: unknown[]) { made.placed += w.bodies.length; inside = true; try { return ask.apply(this, a); } finally { inside = false; } };
    w.eph.evaluateBodies = function (...a: any[]) { if (!inside) made.placed += a[1].length; return some.apply(this, a); };
    const look = () => { const now = w.lines.path(); if (now !== last) made.lines++; last = now; made.sent = w.lines.sent() - sent; made.flown = w.replayStats.previewSamples - flown; requestAnimationFrame(look); };
    look();
  });
  const box = async (l: typeof handle) => { const b = (await l.boundingBox())!; return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
  const h = await box(handle), g = await box(grip), far = Math.hypot(h.x - g.x, h.y - g.y);
  await page.mouse.move(h.x, h.y);
  await page.mouse.down();
  for (let i = 1; i <= 15; i++) {
    const r = 10 + i;
    await page.mouse.move(h.x + ((h.x - g.x) / far) * r, h.y + ((h.y - g.y) / far) * r);
    await page.waitForTimeout(30);
  }
  await expect.poll(() => page.evaluate(() => (window as any).made.lines)).toBeGreaterThan(8);
  const made = await page.evaluate(() => ({ ...(window as any).made }));
  await page.mouse.up();
  console.log(`Drag: ${made.lines} lines, each with ${after} samples after the burn; ${made.flown} samples flown; for each of these ${(made.placed / made.flown).toFixed(1)} bodies looked up, ${(made.sent / made.flown).toFixed(1)} vertices sent`);
  // (Each sample flown is looked at for the line, the crossings and the events; what is not flown anew costs next to nothing. All of it worked out for every line was 36 bodies.)
  expect(made.placed).toBeLessThan(10 * made.flown);
  expect(made.sent).toBeLessThan(5 * made.flown);

  // What has been taken over from line to line is what a page that opens the plan works out from nothing.
  await settled(page);
  const all = (q: Page) => q.evaluate(() => {
    const w = (window as any).sendit, r = w.store.get().replay, path = w.lines.path();
    const at = new Map<number, number>();
    path.times.forEach((t: number, i: number) => at.set(t, i));
    const line: number[] = [];
    for (let i = 0; i < r.samples.length; i += 8) { const k = at.get(r.samples[i])!; line.push(path.points[3 * k], path.points[3 * k + 1], path.points[3 * k + 2]); }
    const hash = (x: Iterable<number>) => { let a = 0; for (const v of x) a = (a * 31 + v) % 1e15; return a; };
    return {
      plan: JSON.stringify(r.plan.burns), samples: r.samples.length, flight: hash(r.samples), line: hash(line), digest: r.result.digest,
      crossings: w.crossings().map((c: any) => [c.t, c.ascending, c.inclinationDeg]), events: w.listedEvents().map((x: any) => [x.index, x.role, x.ev.kind, x.ev.t, x.ev.altitude]),
      panel: document.querySelectorAll('.event-row').length,
    };
  });
  const url = await page.evaluate(() => (window as any).sendit.shareUrl()), dragged = await all(page);
  // (A new page, not only a new hash.)
  await page.goto('about:blank');
  await page.goto(url.replace(/^https?:\/\/[^/]+/, BASE));
  await settled(page);
  expect(dragged).toEqual(await all(page));
});

test('the orbit after a dragged burn follows the handle, however long the flight after it', async ({ page }) => {
  test.setTimeout(300_000);
  await page.goto(`${BASE}/`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`${BASE}/`);
  await settled(page);
  // A day in a low orbit, a small burn, and 200 days there: some 3,000 revolutions, which take many frames to fly.
  await page.evaluate(() => {
    const w = (window as any).sendit, e = w.editor, burn = 86400;
    e.selectMission('sandbox');
    e.setDuration(burn + 200 * 86400);
    e.addNode(burn, { kind: 'orbital', body: 'earth' }, [300, 0, 0]);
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
  // Without the graphics, which are slow in software: with fewer frames than previews any way of flying these would do.
  await page.evaluate(() => { (window as any).sendit.scene.renderer.render = () => {}; });
  // The values the burn is given, and those whose orbit after it is drawn: the first is what the hand does, the second what the eye sees. (Redrawing
  // the line as more of the same one comes in is no new value.)
  await page.evaluate(() => {
    const w = (window as any).sendit, given = new Set<unknown>(), drawn = new Set<unknown>(), before = w.store.get().plan;
    (window as any).values = () => ({ given: given.size, drawn: [...drawn].filter((x) => given.has(x)).length });
    w.store.subscribe((s: any) => { if (s.plan !== before) given.add(s.plan); });
    const set = w.scene.setPlanned;
    w.scene.setPlanned = function (...a: unknown[]) { drawn.add(w.store.get().replay?.plan); return set.apply(this, a); };
  });
  const box = async (l: typeof handle) => { const b = (await l.boundingBox())!; return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
  const h = await box(handle), g = await box(grip), far = Math.hypot(h.x - g.x, h.y - g.y);
  await page.mouse.move(h.x, h.y);
  await page.mouse.down();
  await page.mouse.move(h.x + ((h.x - g.x) / far) * 25, h.y + ((h.y - g.y) / far) * 25, { steps: 5 });
  // (The value goes on changing while the handle is held off its place.)
  await expect.poll(() => page.evaluate(() => (window as any).values().given), { timeout: 60_000 }).toBeGreaterThan(40);
  const values = await page.evaluate(() => (window as any).values());
  await page.mouse.up();
  console.log(`Drag: ${values.given} values given, the orbit of ${values.drawn} of them drawn`);
  // Nearly every one, not one for each time a long preview is started over (one in eight, #379).
  expect(values.drawn).toBeGreaterThan(0.6 * values.given);
  await settled(page);
});

/** Of the flight's line as it is on the graphics card, in all its parts: the corners sharper than 1 rad, and its vertices. */
const onScreen = (page: Page): Promise<{ corners: number; vertices: number; seams: number }> => page.evaluate(() => {
  const w = (window as any).sendit, scene = w.scene;
  let corners = 0, vertices = 0;
  for (const part of ['trajectory', 'planned', 'plannedFaint', 'plannedOld']) {
    // The segments of a line follow each other: one that starts where the last one ended goes on from it.
    let last: number[][] = [];
    for (const s of scene[part].segs) {
      const v = s.line.geometry.getAttribute('position').array;
      for (let i = 0; i < v.length; i += 3) {
        const p = [0, 1, 2].map((k) => s.anchor[k] / 1000 + v[i + k]), q = last[last.length - 1];
        if (!i && q) {
          if (Math.hypot(...p.map((x, k) => x - q[k])) < 0.01) continue;
          last = [];
        }
        vertices++;
        last = [...last.slice(-2), p];
        if (last.length < 3) continue;
        const [a, b, c] = last, x = b.map((y, k) => y - a[k]), y = c.map((z, k) => z - b[k]), l = Math.hypot(...x) * Math.hypot(...y);
        if (l > 0 && Math.acos(Math.max(-1, Math.min(1, (x[0] * y[0] + x[1] * y[1] + x[2] * y[2]) / l))) > 1) corners++;
      }
    }
  }
  return { corners, vertices, seams: w.store.get().replay?.seams?.length ?? 0 };
});

test('the line drawn during a drag has no corner where one edit\'s flight ends and another\'s begins', async ({ page }) => {
  test.setTimeout(300_000);
  await installHold(page);
  await page.goto(`${BASE}/`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`${BASE}/`);
  await settled(page);
  // A day in a low orbit, a small burn, and 60 days there.
  await page.evaluate(() => {
    const w = (window as any).sendit, e = w.editor, burn = 86400;
    e.selectMission('sandbox');
    e.setDuration(burn + 60 * 86400);
    e.addNode(burn, { kind: 'orbital', body: 'earth' }, [100, 0, 0]);
    e.setIgnition(0, burn);
    w.viewSettings.brightAll = true;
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
  const before = await onScreen(page);
  expect(before.vertices).toBeGreaterThan(20_000);
  expect(before.corners, 'before the drag').toBe(0);
  const box = async (l: typeof handle) => { const b = (await l.boundingBox())!; return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
  const h = await box(handle), g = await box(grip), far = Math.hypot(h.x - g.x, h.y - g.y);
  // (Without the graphics, which are slow in software.)
  await page.evaluate(() => { (window as any).sendit.scene.renderer.render = () => {}; });
  const was = await page.evaluate(() => (window as any).sendit.store.get().plan.burns[0].duration);
  // What has been flown comes in a piece at a time, so that the line is seen in each of its states, however fast this runs.
  await holdResults(page, true);
  await page.mouse.move(h.x, h.y);
  await page.mouse.down();
  await page.mouse.move(h.x + ((h.x - g.x) / far) * 40, h.y + ((h.y - g.y) / far) * 40, { steps: 5 });
  // The orbit after the burn is another one by now: some revolutions on, the craft is far from where the flight that was grabbed has it.
  await expect.poll(() => page.evaluate(() => (window as any).sendit.store.get().plan.burns[0].duration), { timeout: 120_000 }).toBeGreaterThan(1.8 * was);
  await releaseHeld(page);
  let views = 0, most = 0, corners = 0, worst = 0;
  for (let k = 0; k < 40; k++) {
    await releaseOne(page);
    await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
    const x = await onScreen(page);
    if (x.seams) views++;
    most = Math.max(most, x.seams);
    if (x.corners) corners++;
    worst = Math.max(worst, x.corners);
    expect(x.vertices, 'the line is there').toBeGreaterThan(20_000);
  }
  await page.mouse.up();
  await releaseResults(page);
  await settled(page);
  console.log(`Of 40 views of the line ${views} had flights of several edits, up to ${most + 1}; ${corners} had corners, up to ${worst}`);
  expect(corners, 'views with corners').toBe(0);
  // (Else there was nothing to see.)
  expect(views).toBeGreaterThan(20);
  expect(most, 'several at once').toBeGreaterThan(1);
  expect((await onScreen(page)).corners, 'after the release').toBe(0);
});
