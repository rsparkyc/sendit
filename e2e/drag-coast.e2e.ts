/**
 * Dragging a burn later in time slides it along the flight without that burn (the purple coast), not along the flight with it
 * (the blue line): once the burn is moved, the ship does not take the blue line. The way without the burn is read off
 * the map beforehand, from the same plan without the burn, so nothing here relies on what the drag itself works with.
 */
import { expect, test, type Page } from './test';
import { settled } from './flight';

const BASE = 'http://localhost:4173';

test.skip(({ browserName }) => browserName !== 'chromium', 'UI checks run in Chromium');
test.use({ viewport: { width: 1440, height: 900 } });

type Pt = { x: number; y: number };
/** Screen places of the drawn line, each `STEP` s from mission time `from`. */
interface Track { from: number; at: (Pt | null)[] }
const STEP = 20;
async function track(page: Page, from: number, to: number): Promise<Track> {
  await drawn(page);
  return page.evaluate(({ from, to, step }) => {
    const w = (window as any).sendit, at = [];
    for (let t = from; t <= to; t += step) at.push(w.screenAt(t, false, true));
    return { from, at };
  }, { from, to, step: STEP });
}
/** Two frames: places, and the axes of the frame, are those of the last frame drawn, not of what was set since. */
const drawn = (page: Page) => page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
const on = (k: Track, t: number): Pt => {
  const f = (t - k.from) / STEP, i = Math.min(k.at.length - 2, Math.max(0, Math.floor(f)));
  const a = k.at[i]!, b = k.at[i + 1]!;
  return { x: a.x + (f - i) * (b.x - a.x), y: a.y + (f - i) * (b.y - a.y) };
};
const apart = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);
/** How far p is from the nearest place on a track. */
const off = (k: Track, p: Pt) => Math.min(...k.at.map((_, i) => (i + 1 < k.at.length ? [0, 0.25, 0.5, 0.75].map((u) => apart(on(k, k.from + (i + u) * STEP), p)) : [Infinity])).flat());

const T0 = 13_000; // some two revolutions after launch
type Burn = [ignition: number, dv: number];
/** The sandbox from Cape Canaveral into a parking orbit of about 200 km, seen straight from above its plane, with these burns. */
async function start(page: Page, burns: Burn[], duration = 2 * 86400, frame = 'inertial', distance = 5.5e7): Promise<void> {
  await page.goto(`${BASE}/`);
  await settled(page);
  await page.evaluate(({ duration, frame }) => {
    const w = (window as any).sendit, earth = w.bodies.indexOf('earth');
    w.editor.selectMission('sandbox');
    w.editor.setLaunch({ site: 'cape-canaveral', time: w.store.get().plan.epoch, azimuthDeg: 90, altitudeM: 200e3 });
    w.editor.setDuration(duration);
    w.store.set({ frame: { kind: frame, center: earth }, focus: earth, paused: true });
  }, { duration, frame });
  await above(page, distance);
  await burn(page, ...burns);
}
/** Look at Earth from above the plane of the orbit, with the cursor at T0; or `tilt` degrees toward where the ship is then: at 90 it is seen edge-on. */
async function above(page: Page, distance: number, tilt = 0): Promise<void> {
  await settled(page); // (the first flight of a mission sets the cursor)
  await page.evaluate((t) => { const s = (window as any).sendit.store; s.set({ t: s.get().plan.epoch + t }); }, T0);
  await settled(page);
  await drawn(page);
  await page.evaluate(({ t, distance, tilt }) => {
    const w = (window as any).sendit, s = w.store.get(), x = s.replay.samples, i = 8 * Math.floor(x.findIndex((v: number, j: number) => j % 8 === 0 && v > s.plan.epoch + t) / 8);
    // The normal of the orbit, from two places along it, in the frame's axes.
    const earth = w.bodies.indexOf('earth'), at = (j: number) => { const p = new Float64Array(3 * w.bodies.length); w.eph.evaluate(x[j], p, null); return [1, 2, 3].map((k) => x[j + k] - p[3 * earth + k - 1]); };
    const [a, b] = [at(i), at(i + 40)], h = [0, 1, 2].map((k) => a[(k + 1) % 3] * b[(k + 2) % 3] - a[(k + 2) % 3] * b[(k + 1) % 3]);
    const m = w.frameAxes(), u = tilt * Math.PI / 180, v = [0, 1, 2].map((k) => (Math.cos(u) * h[k]) / Math.hypot(...h) + (Math.sin(u) * a[k]) / Math.hypot(...a));
    const q = [0, 1, 2].map((k) => m[3 * k] * v[0] + m[3 * k + 1] * v[1] + m[3 * k + 2] * v[2]);
    w.camera.azimuth = Math.atan2(q[1], q[0]);
    w.camera.elevation = Math.asin(q[2] / Math.hypot(...q));
    w.camera.setDistance(distance, true);
  }, { t: T0, distance, tilt });
  await settled(page);
}
async function burn(page: Page, ...burns: Burn[]): Promise<void> {
  await page.evaluate((burns) => {
    const e = (window as any).sendit.editor;
    for (const [t, dv] of burns) e.setIgnition(e.addNode(t, { kind: 'orbital', body: 'earth' }, [dv, 0, 0]), t);
  }, burns);
  await settled(page);
}
const burnAt = (page: Page, i: number) => page.evaluate((i) => { const w = (window as any).sendit, b = w.store.get().plan.burns[i]; return { t: w.nodesOf()[i].node.t, start: b.start, end: b.start + b.duration }; }, i);
const grip = async (page: Page): Promise<Pt> => { const b = (await page.getByTestId('gizmo-time').boundingBox())!; return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
/** Select burn i, with the cursor at its ignition (the line is smoothest there), and press on its grip. */
async function press(page: Page, i: number): Promise<Pt> {
  await page.evaluate((i) => { const w = (window as any).sendit, s = w.store.get(); w.store.set({ selectedNode: i, t: s.plan.epoch + s.plan.burns[i].start }); }, i);
  await settled(page);
  await expect(page.getByTestId('gizmo-time')).toBeVisible();
  await drawn(page);
  const g = await grip(page);
  await page.evaluate(() => addEventListener('pointerdown', (e) => { (window as any).__pressed = e.pointerId; }, { capture: true, once: true }));
  await page.mouse.move(g.x, g.y);
  await page.mouse.down();
  return g;
}
/** Take the pointer along the track from mission time a to b. (A step takes half a second on a CI runner, one on a slow one.) */
async function follow(page: Page, k: Track, a: number, b: number, steps = 24): Promise<void> {
  for (let i = 1; i <= steps; i++) {
    const p = on(k, a + ((b - a) * i) / steps);
    await page.mouse.move(p.x, p.y);
  }
}
/**
 * The same with every step in one task, so that no flight of a new time comes in on the way: with the line on the map that of the
 * plan as it was grabbed. (Each new flight coasts up to the burn's new time, so a drag slow enough for one a step would get
 * along on the lines of those.) At every step the grip is where the ship is without the burn, at the burn's time.
 */
async function glide(page: Page, i: number, k: Track, a: number, b: number, name: string, steps = 24, within = Infinity): Promise<void> {
  const to = Array.from({ length: steps }, (_, j) => on(k, a + ((b - a) * (j + 1)) / steps));
  const got = await page.evaluate(({ i, to }) => {
    const w = (window as any).sendit, grip = document.querySelector('[data-testid="gizmo-time"]')!;
    return to.map(({ x, y }) => {
      grip.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, cancelable: true, pointerId: (window as any).__pressed, pointerType: 'mouse', isPrimary: true, clientX: x, clientY: y, button: -1, buttons: 1 }));
      const g = grip.getBoundingClientRect();
      return { t: w.nodesOf()[i].node.t as number, x: g.x + g.width / 2, y: g.y + g.height / 2 };
    });
  }, { i, to });
  got.forEach((g, j) => expect(apart(g, on(k, g.t)), `${name}, step ${j + 1}: the grip is where the ship is at the burn's time without the burn`).toBeLessThan(4));
  got.forEach((g, j) => expect(Math.abs(g.t - a - ((b - a) * (j + 1)) / steps), `${name}, step ${j + 1}: the burn is at the time of the place pointed at`).toBeLessThan(within));
  const end = got[steps - 1];
  expect(Math.abs(end.t - b), `${name}: the burn is at the time of the place pointed at`).toBeLessThan(200);
  await page.mouse.move(to[steps - 1].x, to[steps - 1].y);
}
/** The grip is on the way without the burn, at the burn's time, and as far from the way with it as that leaves the other. */
async function onCoast(page: Page, i: number, coast: Track, blue: Track | null, name: string): Promise<number> {
  const { t } = await burnAt(page, i), g = await grip(page);
  expect(apart(g, on(coast, t)), `${name}: the grip is where the ship is at the burn's time without the burn`).toBeLessThan(4);
  if (blue) expect(off(blue, g), `${name}: the grip is off the line flown with the burn`).toBeGreaterThan(15);
  return t;
}

test('a burn dragged later slides along the coast without it, and back past where it was', async ({ page }) => {
  await start(page, []);
  const coast = await track(page, T0 - 3000, T0 + 9000);
  await burn(page, [T0, 2612]);
  const blue = await track(page, T0, T0 + 9000);
  const { t } = await burnAt(page, 0);
  await press(page, 0);
  await glide(page, 0, coast, t, t + 1500, 'later');
  const later = await onCoast(page, 0, coast, blue, 'later');
  expect(Math.abs(later - t - 1500)).toBeLessThan(120);
  // The flight of the new time comes in while the grip is held: the way stays the same.
  await expect.poll(() => page.evaluate(() => { const s = (window as any).sendit.store.get(); return s.replay.plan === s.plan; })).toBe(true);
  await onCoast(page, 0, coast, blue, 'with the new flight there');
  await follow(page, coast, later, t - 1200, 20);
  const earlier = await onCoast(page, 0, coast, null, 'earlier');
  expect(Math.abs(earlier - t + 1200)).toBeLessThan(120);
  await follow(page, coast, earlier, t + 900, 20);
  await onCoast(page, 0, coast, blue, 'later again');
  await page.mouse.up();
  await settled(page);
});

test('the second of three burns slides along the flight without it, which is drawn, between the burns next to it', async ({ page }) => {
  // The first burn makes the orbit an ellipse; without the second the ship stays on it.
  const first: Burn = [T0, 1200], t2 = T0 + 6000;
  await start(page, [first], 2 * 86400, 'inertial', 9e7);
  const coast = await track(page, T0 + 400, T0 + 24_000);
  await burn(page, [t2, 900]);
  const blue = await track(page, t2, T0 + 24_000);
  await burn(page, [T0 + 20_000, 50]);
  const { t } = await burnAt(page, 1);
  await page.evaluate(() => (window as any).sendit.store.set({ selectedNode: 1 }));
  // Its coast is there before it is grabbed: asked for when it is selected. (Absent where nothing asks for it.)
  await page.waitForFunction(() => { const { lines } = (window as any).sendit; return !lines.coastOf || lines.coastOf(1) > 100; });
  await press(page, 1);
  await glide(page, 1, coast, t, t + 3000, 'later');
  const later = await onCoast(page, 1, coast, blue, 'later');
  expect(Math.abs(later - t - 3000)).toBeLessThan(200);
  // The line it slides on is drawn, around it, and says where the ship is there.
  const way = await page.evaluate((t) => { const w = (window as any).sendit, e = w.store.get().plan.epoch, p = w.lines.way(); return { from: p.times[0] - e - t, to: p.times[p.times.length - 1] - e - t, drawn: w.scene.waySegments }; }, later);
  expect(way.drawn).toBeGreaterThan(0);
  expect(way.from).toBeLessThan(-3000);
  expect(way.to).toBeGreaterThan(3000);
  await expect(page.getByTestId('gizmo-precision')).toContainText(/ignition .*\n.* m\/s \(Earth\)/);
  // On to the third burn: it stops before that one, still the second, in a plan that can be flown.
  await follow(page, coast, later, T0 + 22_500, 24);
  const last = await burnAt(page, 1), next = await burnAt(page, 2);
  expect(next.start - last.end).toBeGreaterThanOrEqual(0);
  expect(next.start - last.end).toBeLessThan(0.2);
  expect(await page.evaluate(() => (window as any).sendit.planErrors())).toEqual([]);
  await onCoast(page, 1, coast, null, 'at the third burn');
  // And back to the first.
  await follow(page, coast, last.t, T0 + 400, 30);
  await page.mouse.up();
  const back = await burnAt(page, 1), before = await burnAt(page, 0);
  expect(back.start - before.end).toBeGreaterThanOrEqual(0);
  // (The track is read off the samples of the line, some 20 s apart: that much is the test's own.)
  expect(back.start - before.end).toBeLessThan(220);
  await settled(page);
  expect(await page.evaluate(() => (window as any).sendit.scene.waySegments)).toBe(0);
});

test('in frames that turn: with the ground, and with the Moon', async ({ page }) => {
  await start(page, [], 2 * 86400, 'surface', 5.5e7);
  const at = async (name: string) => {
    const coast = await track(page, T0 - 1000, T0 + 4000);
    await burn(page, [T0, 2612]);
    const { t } = await burnAt(page, 0);
    await press(page, 0);
    await glide(page, 0, coast, t, t + 1200, name);
    const later = await onCoast(page, 0, coast, null, name);
    expect(Math.abs(later - t - 1200), name).toBeLessThan(120);
    await page.mouse.up();
    await settled(page);
    await page.evaluate(() => (window as any).sendit.editor.removeNode(0));
    await settled(page);
  };
  await at('surface');
  await page.evaluate(() => { const w = (window as any).sendit, i = (b: string) => w.bodies.indexOf(b); w.store.set({ frame: { kind: 'rotating', center: i('earth'), secondary: i('moon') }, focus: i('earth') }); });
  await above(page, 5.5e7);
  await at('Earth and Moon');
});

/** Once that is drawn (as `drawn`), the place of the burn being dragged: its time, whether it is behind Earth, and what of the gizmo is there to see. */
const place = (page: Page) => page.evaluate(async () => {
  await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
  const w = (window as any).sendit, { t } = w.nodesOf()[0].node, grip = document.querySelector('[data-testid="gizmo-time"]')!;
  return { t: t as number, hidden: !w.wayAt(t, true), dimmed: !!grip.closest('.gizmo.behind'), shown: grip.checkVisibility(), text: document.querySelector('[data-testid="gizmo-precision"]')!.checkVisibility() };
});
const PERIOD = 5317;

/** A burn `at` so long after launch, seen from aslant, is dragged on by `by`, and on by `then` with the same press, with the pointer on the way at each step: how many steps it was behind Earth, and how many times it came out, on the way by `by`. */
async function behindEarth(page: Page, at: number, by: number, name: string, then = 0): Promise<{ behind: number; out: number }> {
  await start(page, []);
  await above(page, 6e7, 57);
  const coast = await track(page, T0 - 1.5 * PERIOD, T0 + 3 * PERIOD);
  await burn(page, [at, 2612]);
  const { t } = await burnAt(page, 0);
  await press(page, 0);
  let behind = 0, out = 0, was = false;
  const steps = (a: number, by: number) => { const n = Math.round(Math.abs(by) / 300); return Array.from({ length: n }, (_, j) => a + (by * (j + 1)) / n); };
  const first = steps(t, by);
  for (const [j, want] of [...first, ...steps(t + by, then)].entries()) {
    const k = j + 1, p = on(coast, want);
    await page.mouse.move(p.x, p.y);
    const x = await place(page);
    expect(Math.abs(x.t - want), `${name}, step ${k}${x.hidden ? ' (behind Earth)' : ''}: the burn is at the time of the place pointed at`).toBeLessThan(60);
    expect([x.shown, x.text, x.dimmed], `${name}, step ${k}: the grip and its text are there, dimmed behind Earth`).toEqual([true, true, x.hidden]);
    if (j >= first.length) continue;
    if (x.hidden) behind++;
    else if (was) out++;
    was = x.hidden;
  }
  await onCoast(page, 0, coast, null, 'at the end');
  await page.mouse.up();
  await settled(page);
  return { behind, out };
}

test('a burn dragged on goes behind Earth and out again, twice around and a little back, and is seen there', async ({ page }) => {
  const { behind, out } = await behindEarth(page, T0, 2.2 * PERIOD, 'later', -0.5 * PERIOD);
  expect(out).toBe(2);
  expect(behind).toBeGreaterThan(10);
});

test('a burn dragged back goes behind Earth and out again, three times around, and is seen there', async ({ page }) => {
  expect((await behindEarth(page, T0 + 2.2 * PERIOD, -3 * PERIOD, 'earlier')).out).toBe(3);
});

test('the orbit seen edge-on: a burn dragged from end to end of it goes around, not to and fro on one side', async ({ page }) => {
  await start(page, []);
  await above(page, 6e7, 89.5);
  const coast = await track(page, T0 - 1.5 * PERIOD, T0 + 3 * PERIOD);
  await burn(page, [T0, 2612]);
  const { t } = await burnAt(page, 0);
  await press(page, 0);
  await glide(page, 0, coast, t, t + 2 * PERIOD, 'later', 90, 450);
  await glide(page, 0, coast, t + 2 * PERIOD, t - PERIOD, 'earlier', 130, 450);
  await page.mouse.up();
  await settled(page);
});

/** Takes burn i from where it is to `past` the end of the coast, at `end`, and back. */
async function toEnd(page: Page, i: number, coast: Track, end: number, past: number, name: string): Promise<void> {
  const { t } = await burnAt(page, i);
  await press(page, i);
  await follow(page, coast, t, past, 30);
  const at = (await burnAt(page, i)).t;
  expect(at, name).toBeLessThanOrEqual(end + 0.1);
  expect(end - at, name).toBeLessThan(30);
  await follow(page, coast, end, t, 20);
  expect(Math.abs((await burnAt(page, i)).t - t), `${name}, and back`).toBeLessThan(60);
  await page.mouse.up();
  await settled(page);
}

test('a burn dragged past the end of the flight stops there and comes back', async ({ page }) => {
  await start(page, []);
  const orbit = await track(page, T0 - 1000, T0 + 9000), end = T0 + 6000;
  await page.evaluate((d) => (window as any).sendit.editor.setDuration(d), end);
  await burn(page, [T0, 100]);
  await toEnd(page, 0, orbit, end, T0 + 7500, 'end of the flight');
});

test('a burn dragged to where the coast hits the atmosphere stops there and comes back', async ({ page }) => {
  // After a burn that takes the ship out of orbit the coast ends in the atmosphere.
  await start(page, []);
  await above(page, 5.5e7, 57);
  await burn(page, [T0, -120]);
  const entry = await page.evaluate(() => { const s = (window as any).sendit.store.get(), x = s.replay.samples; return { t: x[x.length - 8] - s.plan.epoch, outcome: s.replay.result.outcome }; });
  expect(entry.outcome).toBe('atmosphere');
  expect(entry.t).toBeGreaterThan(T0 + 500);
  const fall = await track(page, T0 + 100, entry.t);
  await burn(page, [T0 + 200, 300]);
  await toEnd(page, 1, fall, entry.t, entry.t, 'entry');
});
