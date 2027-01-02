/**
 * Apoapsis and periapsis stay marked however many revolutions a flight has (#234): the next ones after the cursor and the first ones after
 * each planned burn, also while a node is dragged from a low orbit to a high one.
 */
import { expect, test, type Page } from './test';
import { hide3d } from './view';

const BASE = 'http://localhost:4173';

test.skip(({ browserName }) => browserName !== 'chromium', 'UI checks run in Chromium');
test.use({ viewport: { width: 1440, height: 900 } });

async function settled(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const s = (window as any).sendit?.store.get();
    return s && s.replay && s.replay.plan === s.plan && s.replayStatus === 'idle' && s.replay.preview === null && s.loadingTarget === null;
  }, null, { timeout: 120_000 });
}
const frames = (page: Page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r)))));

/** The geostationary mission from the Cape, with a prograde burn at T+00:26:06 (none if dv is 0); inertial Earth view, cursor at T+00:27. */
async function open(page: Page, dv: number, distance = 1e8, days?: number): Promise<void> {
  await page.goto(`${BASE}/`);
  await settled(page);
  await page.evaluate(() => (window as any).sendit.editor.selectMission('geo-from-leo'));
  await settled(page);
  await page.evaluate(() => {
    const w = (window as any).sendit;
    w.editor.setLaunch({ site: 'cape-canaveral', time: w.store.get().plan.epoch, azimuthDeg: 90, altitudeM: 200e3 });
  });
  if (days) await page.evaluate((d) => (window as any).sendit.editor.setDuration(d * 86400), days);
  await settled(page);
  if (dv) await page.evaluate((x) => (window as any).sendit.editor.addNode(1566, { kind: 'orbital', body: 'earth' }, [x, 0, 0]), dv);
  await settled(page);
  await page.evaluate(([d, sel]) => {
    const w = (window as any).sendit, t = w.store.get().plan.epoch + 1620;
    w.store.set({ frame: { kind: 'inertial', center: w.bodies.indexOf('earth') }, focus: -1, t, paused: true, loadingTarget: t, selectedNode: sel ? 0 : null });
    w.camera.setDistance(d, true);
  }, [distance, dv]);
  await settled(page);
  await frames(page);
  if (dv) for (let k = 0; k < 8; k++) {
    // Turn the camera until the node is on this side of the Earth.
    await page.evaluate((i) => { const c = (window as any).sendit.camera; c.azimuth = i * 0.8; c.elevation = 0.6; }, k);
    await frames(page);
    if (await page.getByTestId('gizmo-time').isVisible()) break;
  }
  await page.waitForTimeout(500);
  await frames(page);
}

/** Every rendered frame: whether an apoapsis and a periapsis are on the map, how many apsides, how many events the flight has, and whether the line drawn goes to the end. */
const record = (page: Page) => page.evaluate(() => {
  const w = window as any;
  w.__seen = [];
  const look = () => {
    const ev = [...document.querySelectorAll<HTMLElement>('.label.marker.ev')].filter((e) => e.style.display !== 'none').map((e) => e.querySelector('.text')!.textContent!);
    const a = w.sendit.apsides(), s = w.sendit.store.get();
    w.__seen.push({ ap: ev.some((x) => x.startsWith('Apoapsis')), pe: ev.some((x) => x.startsWith('Periapsis')), chosen: ['Apoapsis', 'Periapsis'].every((k) => a.some((x: any) => (x.why === 'edited' || x.why === 'next') && x.text.startsWith(k))), marks: a.length, events: w.sendit.listedEvents().length, whole: (w.sendit.lines.path()?.times.at(-1) ?? 0) > s.plan.epoch + s.plan.duration - 60, t: s.t });
    w.__raf = requestAnimationFrame(look);
  };
  look();
});
const recorded = (page: Page): Promise<any[]> => page.evaluate(() => { cancelAnimationFrame((window as any).__raf); return (window as any).__seen; });

test('a transfer orbit with many revolutions: Ap and Pe are named, clear of the gizmo', async ({ page }) => {
  test.setTimeout(180_000);
  await hide3d(page); // (the names and the gizmo lie over the map; its drawing took most of 70 s on a CI runner)
  await open(page, 2172);
  expect(await page.evaluate(() => (window as any).sendit.listedEvents().length)).toBeGreaterThan(40);
  const shown = await page.evaluate(() => {
    const a = (window as any).sendit.apsides().filter((x: any) => x.why === 'edited');
    const rect = (e: Element) => { const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, r: b.right, b: b.bottom }; };
    const end = (() => { const s = (window as any).sendit.store.get(), b = s.plan.burns[0]; return s.plan.epoch + b.start + b.duration; })();
    return {
      texts: a.map((x: any) => x.text).sort(), after: a.every((x: any) => x.t > end),
      labels: a.map((x: any) => document.querySelector(`.label[data-key="${x.key}"] .text`)!).map((e: Element) => ({ ...rect(e), shown: (e as HTMLElement).style.display !== 'none' && (e.parentElement as HTMLElement).style.display !== 'none' })),
      handles: [...document.querySelectorAll('.gizmo .gz-handle')].map(rect).map((b) => ({ x: b.x + 8, y: b.y + 8, r: b.r - 8, b: b.b - 8 })),
    };
  });
  expect(shown.texts).toEqual([expect.stringMatching(/^Apoapsis [\d,]+ km/), expect.stringMatching(/^Periapsis [\d,]+ km/)]);
  expect(shown.after).toBe(true);
  for (const l of shown.labels) {
    expect(l.shown).toBe(true);
    for (const h of shown.handles) expect(l.x < h.r && l.r > h.x && l.y < h.b && l.b > h.y).toBe(false);
  }
  // The cursor sweeping through the flight, from inside the burn to its end, fast and slow: always there.
  await record(page);
  await page.evaluate(() => new Promise<void>((done) => {
    const w = (window as any).sendit, s = w.store.get(), t0 = s.t, end = s.plan.epoch + s.plan.duration;
    let k = 0;
    const step = () => {
      const t = t0 + (k < 120 ? 60 * k : 7200 + 3000 * (k - 120));
      if (t >= end) return done();
      w.store.set({ t });
      k++;
      requestAnimationFrame(step);
    };
    step();
  }));
  const seen = await recorded(page);
  expect(seen.length).toBeGreaterThan(100);
  expect(seen.filter((x) => !x.chosen)).toEqual([]);
});

const mid = async (page: Page, id: string) => { const b = (await page.getByTestId(id).boundingBox())!; return [b.x + b.width / 2, b.y + b.height / 2]; };

test('a drag from a low orbit to a high one: Ap and Pe are there all the way', async ({ page }) => {
  test.setTimeout(300_000);
  await open(page, 1500);
  const [hx, hy] = await mid(page, 'gizmo-prograde-plus'), [gx, gy] = await mid(page, 'gizmo-time');
  const l = Math.hypot(hx - gx, hy - gy);
  await record(page);
  await page.mouse.move(hx, hy);
  await page.mouse.down();
  await page.mouse.move(hx + ((hx - gx) / l) * 125, hy + ((hy - gy) / l) * 125, { steps: 5 });
  await expect.poll(() => page.evaluate(() => (window as any).__seen.at(-1).events), { timeout: 150_000, intervals: [100] }).toBeLessThan(36);
  await page.mouse.move(hx, hy, { steps: 3 });
  await page.mouse.up();
  await settled(page);
  const seen = await recorded(page);
  expect(seen[0].events).toBeGreaterThan(60);
  expect(seen.filter((x) => !x.chosen || !x.ap || !x.pe || !x.whole)).toEqual([]);
});

/**
 * A held handle goes on changing the burn, so when it is let go the last edit's preview has not come back; and the full replay of a flight this long
 * is preceded by a first look at its first days. The line and its marks must not shrink to those meanwhile (#254: on a slow runner that was less than
 * one revolution, and the periapsis was gone).
 */
test('a long flight stays whole when a drag is let go', async ({ page }) => {
  test.setTimeout(300_000);
  await open(page, 1500, 1e8, 60);
  const [hx, hy] = await mid(page, 'gizmo-prograde-plus'), [gx, gy] = await mid(page, 'gizmo-time');
  const l = Math.hypot(hx - gx, hy - gy);
  await record(page);
  // Every flight handed to the page after the release, drawn or not: whether there was a first look.
  await page.evaluate(() => {
    const w = window as any;
    w.__looks = 0;
    addEventListener('pointerup', () => { w.__released = true; }, { capture: true, once: true });
    w.sendit.store.subscribe((s: any, p: any) => { if (w.__released && s.replay !== p.replay && s.replay?.plan === s.plan && s.replay.preview !== null) w.__looks++; });
  });
  await page.mouse.move(hx, hy);
  await page.mouse.down();
  await page.mouse.move(hx + ((hx - gx) / l) * 30, hy + ((hy - gy) / l) * 30, { steps: 3 });
  await page.waitForFunction(() => (window as any).sendit.store.get().replay.preview !== null, null, { timeout: 60_000 });
  await page.mouse.up();
  await settled(page);
  await frames(page);
  const seen = await recorded(page);
  expect(await page.evaluate(() => (window as any).__looks), 'a first look came').toBeGreaterThan(0);
  expect(seen.filter((x) => !x.chosen || !x.ap || !x.pe || !x.whole)).toEqual([]);
});

test('a low parking orbit with no burns marks one of each', async ({ page }) => {
  test.setTimeout(120_000);
  await open(page, 0, 3e7);
  expect(await page.evaluate(() => (window as any).sendit.apsides().map((x: any) => `${x.why} ${x.text.split(' ')[0]}`).sort())).toEqual(['next Apoapsis', 'next Periapsis']);
});
