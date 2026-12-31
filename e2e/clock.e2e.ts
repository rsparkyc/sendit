/**
 * The running clock (issue #205): playing moves now and stops at every ignition; firing draws the burn's seed;
 * scrubbing moves only the time cursor; the past is locked; rewinding discards seeds; a reload in mid-flight (from
 * the save or the share link) is the same flight; undo never brings a seed back; a mission is complete only when flown.
 * Seeds are injected (window.sendit.setSeeds), never random.
 */
import { expect, test, type Page } from './test';
import { openWindow } from './windows';
import { flight, flyReference, settled } from './flight';
import { planHash } from '../src/app/share';
import { CAMPAIGN } from '../src/mission/campaign';
import { makePlan } from '../src/mission/plan';
import { PHYSICS_MODEL, WORLD_FINGERPRINT } from '../src/mission/world';
import { solutionPlan, SOLUTIONS_MODEL3 } from '../test/helpers/campaign-solutions';
import { flownToEnd } from '../test/helpers/hash-seeds';

const BASE = 'http://localhost:4173';
const SHOTS = 'test-results/clock';
test.skip(({ browserName }) => browserName !== 'chromium', 'runs in Chromium');
test.use({ windows: ['mission'] });
test.use({ viewport: { width: 1440, height: 900 } });

const [A, B, C, D] = ['1111111111111111', '2222222222222222', '3333333333333333', '4444444444444444'];

/** A sandbox flight from a fresh parking orbit with two burns ahead. */
async function twoBurns(page: Page): Promise<{ start: number; duration: number }[]> {
  await page.goto(`${BASE}/`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`${BASE}/`);
  await settled(page);
  await page.evaluate(() => (window as any).sendit.editor.selectMission('sandbox'));
  await settled(page);
  await page.evaluate(() => {
    const e = (window as any).sendit.editor;
    e.addNode(6000, { kind: 'orbital', body: 'earth' }, [800, 0, 0]);
    e.addNode(16000, { kind: 'orbital', body: 'earth' }, [300, 0, 0]);
    (window as any).sendit.store.set({ selectedNode: null });
  });
  await settled(page);
  return page.evaluate(() => (window as any).sendit.store.get().plan.burns.map((b: any) => ({ start: b.start, duration: b.duration })));
}
const digest = (page: Page) => page.evaluate(() => (window as any).sendit.store.get().replay.result.digest as string);
const scrub = async (page: Page, met: number) => {
  await page.evaluate((t) => { const s = (window as any).sendit.store; const x = s.get().plan.epoch + t; s.set({ t: x, loadingTarget: x }); }, met);
  await settled(page);
};
const warp = (page: Page, i: number) => page.evaluate((k) => (window as any).sendit.store.set({ warpIndex: k }), i);
/** Press play and wait for the clock to stop by itself. */
async function play(page: Page): Promise<void> {
  await page.locator('canvas').first().focus().catch(() => {});
  await page.evaluate(() => (window as any).sendit.togglePlay());
  await page.waitForFunction(() => (window as any).sendit.store.get().paused, null, { timeout: 60_000 });
  await settled(page);
}

test('play stops at each ignition and firing draws the seed; scrubbing changes nothing; a rewind means a new error', async ({ page }) => {
  test.setTimeout(240_000);
  const burns = await twoBurns(page);
  await page.evaluate((s) => (window as any).sendit.setSeeds(s), [A, B, C, D]);
  expect((await flight(page)).now).toBeNull();
  const planned = await digest(page);
  await expect(page.locator('.cb-due')).toHaveText('Not started: play to fly.');

  // Scrub past both burns: the flight has not begun, nothing is drawn, nothing is flown.
  await scrub(page, 30_000);
  expect(await flight(page)).toEqual({ now: null, seeds: [null, null], cursor: 30_000 });
  expect(await digest(page)).toBe(planned);
  await expect(page.locator('.cb-where')).toHaveText(/^Looking 8 h \d\d m ahead of now$/);

  // Play (Space): from now, not from the cursor; the clock stops exactly at the first ignition, unfired.
  await warp(page, 4);
  await page.locator('body').press('Space');
  await page.waitForFunction((t) => (window as any).sendit.store.get().now === t, burns[0].start, { timeout: 60_000 });
  await expect.poll(() => flight(page)).toEqual({ now: burns[0].start, seeds: [null, null], cursor: expect.closeTo(burns[0].start, 3) });
  await expect(page.locator('.cb-due')).toHaveText('Burn 1 is due.');
  expect(await digest(page)).toBe(planned);
  await page.screenshot({ path: `${SHOTS}/1-due.png` });

  // Fire: the seed is drawn now, and the flight is no longer the planned one.
  await page.locator('.cb-fire').click();
  await page.waitForFunction(() => { const s = (window as any).sendit.store.get(); return s.paused && s.now > s.plan.burns[0].start; }, null, { timeout: 60_000 });
  await settled(page);
  expect(await flight(page)).toMatchObject({ now: burns[1].start, seeds: [A, null] });
  const one = await digest(page);
  expect(one).not.toBe(planned);
  await page.screenshot({ path: `${SHOTS}/2-second-due.png` });

  // Rewind before burn 1 from the clock bar: the seed is gone; flown again it has another, and another error.
  await scrub(page, 3000);
  await page.locator('.cb-rewind').click();
  await settled(page);
  expect(await flight(page)).toMatchObject({ now: 3000, seeds: [null, null] });
  expect(await digest(page)).toBe(planned);
  expect(await page.evaluate(() => (window as any).sendit.editor.history.canUndo)).toBe(false);
  await page.evaluate(() => { const e = (window as any).sendit.editor; e.undo(); e.redo(); });
  expect((await flight(page)).seeds).toEqual([null, null]);
  await play(page);
  await play(page);
  expect(await flight(page)).toMatchObject({ now: burns[1].start, seeds: [B, null] });
  const again = await digest(page);
  expect([planned, one]).not.toContain(again);

  // Fly burn 2, then rewind to between the burns: burn 1 keeps its seed, burn 2 gets a new one.
  await page.evaluate((t) => (window as any).sendit.flyTo(t), burns[1].start + 4000);
  await settled(page);
  expect((await flight(page)).seeds).toEqual([B, C]);
  await page.evaluate((t) => (window as any).sendit.rewindTo(t), burns[1].start + burns[1].duration / 2);
  await settled(page);
  expect(await flight(page)).toMatchObject({ now: burns[1].start, seeds: [B, null] });
  expect(await digest(page)).toBe(again);
  await page.evaluate((t) => (window as any).sendit.flyTo(t), burns[1].start + 4000);
  await settled(page);
  expect((await flight(page)).seeds).toEqual([B, D]);
});

test('while a burn fires, the purple path goes from the old orbit to the new one as it burns (#216)', async ({ page }) => {
  test.setTimeout(240_000);
  const [b] = await twoBurns(page);
  await page.evaluate((s) => (window as any).sendit.setSeeds(s), [A]);
  const cutSettled = () => page.waitForFunction(() => (window as any).sendit.cutSettled(), null, { timeout: 60_000 });
  // The path drawn, and where it is at one fixed time after the cutoff.
  await page.evaluate((T) => {
    const w = window as any;
    w.purpleAt = () => {
      const c = w.sendit.cut();
      if (!c) return null;
      const x = c.coast, t = w.sendit.store.get().plan.epoch + T;
      let i = 0;
      while (i + 16 < x.length && x[i + 8] < t) i += 8;
      const u = (t - x[i]) / (x[i + 8] - x[i]);
      return { t: c.t as number, p: [1, 2, 3].map((k) => x[i + k] + (x[i + 8 + k] - x[i + k]) * u) };
    };
  }, b.start + b.duration + 1500);
  const at = async (met: number) => {
    await page.evaluate((t) => (window as any).sendit.flyTo(t), met);
    await settled(page);
    await cutSettled();
    return page.evaluate(() => (window as any).purpleAt() as { t: number; p: number[] } | null);
  };
  const apart = (x: number[], y: number[]) => Math.hypot(...x.map((v, i) => v - y[i]));
  // No burn is firing: there is no such path. Just after ignition it is there, exactly now's.
  expect(await at(b.start)).toBeNull();
  const first = (await at(b.start + 0.01 * b.duration))!;
  expect(first.t).toBeCloseTo(b.start + 0.01 * b.duration, 2);
  await page.screenshot({ path: `${SHOTS}/purple-1-start.png` });

  // Play on: it moves with the clock, a little at a time. Making a path takes a request to the worker and several frames, and
  // the clock runs on by up to 0.25 s x warp in each: on a slow runner that was a sixth of the burn per path, and the burn was
  // over with the last one still being drawn (#306). So the time the app's frames are given waits for the paths: after half
  // a second without a new one it only creeps on (so a path that has stopped following is still left behind).
  await warp(page, 1);
  const seen = await page.evaluate(async (end) => {
    const w = window as any, out: { t: number; p: number[] }[] = [];
    const raf = window.requestAnimationFrame.bind(window);
    let real: number | null = null, at = 0, since = 0;
    window.requestAnimationFrame = (f) => raf((now) => {
      const dt = real === null ? 0 : Math.min(now - real, since < 500 ? 100 : 10);
      at = real === null ? now : at + dt;
      since += dt;
      real = now;
      f(at);
    });
    w.sendit.togglePlay();
    await new Promise<void>((done) => {
      const step = () => {
        const x = w.purpleAt();
        if (x && x.t !== out.at(-1)?.t) { out.push(x); since = 0; }
        if (w.sendit.now() < end) requestAnimationFrame(step); else done();
      };
      step();
    });
    w.sendit.togglePlay();
    window.requestAnimationFrame = raf;
    return out;
  }, b.start + 0.97 * b.duration);
  await settled(page);
  const from = seen.map((x) => apart(x.p, first.p));
  // How many paths are drawn depends on the machine; each has gone as far as its own time says, so there is no jump at any rate.
  expect(seen.length).toBeGreaterThan(2);
  const last = from.at(-1)!, end = seen.at(-1)!.t;
  expect(end, 'followed to near the cutoff').toBeGreaterThan(b.start + 0.7 * b.duration);
  seen.forEach((x, i) => {
    if (i) expect(from[i], 'it only moves on').toBeGreaterThan(from[i - 1]);
    expect(Math.abs(from[i] / last - (x.t - first.t) / (end - first.t)), 'as far on as the burn is').toBeLessThan(0.1);
  });
  await page.screenshot({ path: `${SHOTS}/purple-2-end.png` });

  // Half way: a cursor ahead changes nothing, and a reload shows the same path.
  await page.evaluate(() => (window as any).sendit.rewindTo(5000));
  await settled(page);
  await page.evaluate((s) => (window as any).sendit.setSeeds(s), [B]);
  const mid = (await at(b.start + 0.5 * b.duration))!;
  expect(apart(mid.p, first.p)).toBeGreaterThan(0.2 * last);
  expect(apart(mid.p, first.p)).toBeLessThan(0.8 * last);
  await scrub(page, b.start + 9000);
  await cutSettled();
  expect(await page.evaluate(() => (window as any).purpleAt())).toEqual(mid);
  const coast = () => page.evaluate(() => Array.from((window as any).sendit.cut().coast.slice(0, 800) as Float64Array));
  const was = await coast();
  await page.reload();
  await settled(page);
  await cutSettled();
  expect(await coast()).toEqual(was);
  // Done: the usual lines, with the next burn ahead.
  expect(await page.evaluate((t) => { const w = (window as any).sendit; w.flyTo(t); return w.cut(); }, b.start + b.duration + 1)).toBeNull();
});

test('a reload in mid-flight, from the save or the share link, is the same flight', async ({ page }) => {
  test.setTimeout(240_000);
  const burns = await twoBurns(page);
  await page.evaluate((s) => (window as any).sendit.setSeeds(s), [A]);
  await page.evaluate((t) => (window as any).sendit.flyTo(t), burns[0].start + burns[0].duration + 1234.5);
  await settled(page);
  const was = { f: await flight(page), d: await digest(page) };
  expect(was.f.seeds).toEqual([A, null]);
  // What the share button copies (main.ts): the plan with its clock and seeds.
  const s = await page.evaluate(() => { const x = (window as any).sendit.store.get(); return { plan: { ...x.plan, now: x.now }, names: x.nodeNames, missionId: x.missionId }; });
  const link = `${BASE}/${planHash(s.missionId, s.plan, s.names)}`;
  await page.reload();
  await settled(page);
  expect(await flight(page)).toEqual({ ...was.f, cursor: expect.closeTo(was.f.cursor, 2) }); // the view keeps the cursor to 1 ms
  expect(await digest(page)).toBe(was.d);
  expect(await page.evaluate(() => (window as any).sendit.store.get().paused)).toBe(true);
  await page.evaluate(() => localStorage.clear());
  await page.goto('about:blank');
  await page.goto(link);
  await settled(page);
  expect(await flight(page)).toEqual({ ...was.f, cursor: expect.closeTo(was.f.cursor, 2) }); // the view keeps the cursor to 1 ms
  expect(await digest(page)).toBe(was.d);
});

test('a reload the moment the clock has moved, or while it runs, opens the flight where it was left (#426)', async ({ page }) => {
  test.setTimeout(240_000);
  const [b] = await twoBurns(page);
  await page.evaluate((s) => (window as any).sendit.setSeeds(s), [A]);
  // The reload follows in the same task, before the address is written.
  const mid = b.start + 0.5 * b.duration;
  await Promise.all([page.waitForEvent('load'), page.evaluate((t) => { (window as any).sendit.flyTo(t); location.reload(); }, mid)]);
  await settled(page);
  expect(await flight(page)).toEqual({ now: mid, seeds: [A, null], cursor: expect.closeTo(mid, 2) });

  // Playing: the address is written only about once a second. `test.now` is the clock as the page was left.
  await page.evaluate(() => addEventListener('pagehide', () => sessionStorage.setItem('test.now', String((window as any).sendit.now()))));
  await page.evaluate((t) => (window as any).sendit.flyTo(t), b.start + b.duration + 60);
  await settled(page);
  await warp(page, 2);
  await page.evaluate(() => (window as any).sendit.togglePlay());
  await page.waitForFunction((t) => (window as any).sendit.now() > t, b.start + b.duration + 90);
  await page.reload();
  await settled(page);
  const left = Number(await page.evaluate(() => sessionStorage.getItem('test.now')));
  expect(left).toBeGreaterThan(b.start + b.duration + 90);
  expect(await flight(page)).toEqual({ now: left, seeds: [A, null], cursor: expect.closeTo(left, 2) });

  // A link opened in the same tab is still what the link says.
  const link = await page.evaluate(() => location.href);
  await page.evaluate((t) => (window as any).sendit.flyTo(t), left + 500);
  await page.goto('about:blank');
  await page.goto(link);
  await settled(page);
  expect((await flight(page)).now).toBe(left);
});

test('a reload while playing opens the flight where it was left when the server is slow; a navigation that comes to nothing changes nothing (#426)', async ({ page }) => {
  test.setTimeout(240_000);
  const [b] = await twoBurns(page);
  await page.evaluate((s) => (window as any).sendit.setSeeds(s), [A]);
  await page.evaluate((t) => (window as any).sendit.flyTo(t), b.start + b.duration + 60);
  await settled(page);
  // (The page says itself when it has written its address: Playwright cannot ask it while a navigation is under way.)
  let written = () => {};
  await page.exposeFunction('addressWritten', () => written());
  const addressWritten = () => new Promise<void>((done) => { written = done; });
  /** Tell of the first address written after a navigation has started, and note the clock as the page is left. */
  const watch = () => page.evaluate(() => {
    addEventListener('beforeunload', () => {
      const from = location.hash;
      const id = setInterval(() => { if (location.hash !== from) { clearInterval(id); (window as any).addressWritten(); } }, 20);
    });
    addEventListener('pagehide', () => sessionStorage.setItem('test.now', String((window as any).sendit.now())));
  });
  const clockLeft = async () => Number(await page.evaluate(() => sessionStorage.getItem('test.now')));
  const playOn = async () => {
    await warp(page, 2);
    const t = await page.evaluate(() => { const w = (window as any).sendit; w.togglePlay(); return w.now() as number; });
    await page.waitForFunction((x) => (window as any).sendit.now() > x + 30, t);
  };
  await watch();
  await playOn();

  // The document is held back until the running clock has written the address once more: the reload opens the older one.
  const wrote = addressWritten();
  await page.route(`${BASE}/`, async (route) => {
    await wrote;
    await route.continue();
  });
  await page.reload();
  await page.unroute(`${BASE}/`);
  await settled(page);
  const left = await clockLeft();
  expect(await flight(page)).toEqual({ now: left, seeds: [A, null], cursor: expect.closeTo(left, 2) });

  // Nothing comes of a navigation (the answer has no content): the page plays on, its address follows, and it reloads as ever.
  await watch();
  await playOn();
  await page.route(`${BASE}/nothing`, (route) => route.fulfill({ status: 204 }));
  const wroteOn = addressWritten();
  await page.evaluate(() => { location.href = '/nothing'; });
  await wroteOn;
  await page.reload();
  await settled(page);
  const again = await clockLeft();
  expect(again).toBeGreaterThan(left + 30);
  expect(await flight(page)).toEqual({ now: again, seeds: [A, null], cursor: expect.closeTo(again, 2) });
});

test('the past is locked: a flown burn has no controls, the launch and vehicle are fixed, and new burns go ahead of now', async ({ page }) => {
  test.setTimeout(240_000);
  const burns = await twoBurns(page);
  await openWindow(page, 'burn');
  await expect(page.locator('.node-row')).toHaveCount(2);
  await expect(page.locator('.node-row').filter({ hasText: 'actual' })).toHaveCount(0);
  await page.evaluate((s) => (window as any).sendit.setSeeds(s), [A]);
  await page.evaluate((t) => (window as any).sendit.flyTo(t), burns[0].start + burns[0].duration + 1000);
  await settled(page);
  // The burn flown shows the delta-v it gave, as far as tracking knows it (#206); the one ahead does not.
  await expect(page.locator('.node-row').nth(0)).toContainText('estimated');
  await expect(page.locator('.node-row').nth(1)).toContainText('planned');
  await expect(page.locator('.node-row').filter({ hasText: 'actual' })).toHaveCount(0);
  const before = await page.evaluate(() => JSON.stringify((window as any).sendit.store.get().plan.burns));
  await page.evaluate(() => { const e = (window as any).sendit.editor; e.updateNode(0, { dv: [1, 2, 3] }); e.nudgeTime(0, 60); e.removeNode(0); e.disableNode(0); e.addNode(100, { kind: 'orbital', body: 'earth' }); });
  expect(await page.evaluate(() => JSON.stringify((window as any).sendit.store.get().plan.burns))).toBe(before);
  // The gizmo is not offered on the flown burn; its delta-v fields cannot be used.
  await page.evaluate(() => (window as any).sendit.store.set({ selectedNode: 0 }));
  await expect(page.locator('input[title="Prograde delta-v, m/s"]').first()).toBeDisabled().catch(async () => {
    expect(await page.locator('input[title="Prograde delta-v, m/s"]').first().evaluate((e) => !!e.closest('[inert]'))).toBe(true);
  });
  await page.screenshot({ path: `${SHOTS}/3-locked.png` });
});

test('"Mission complete" only once it has been flown; before that it is a projection, and cannot be submitted', async ({ page }) => {
  test.setTimeout(240_000);
  const m = CAMPAIGN.find((x) => x.id === 'plane-change')!;
  await page.goto(`${BASE}/${planHash(m.id, solutionPlan(m, 'cape-canaveral', WORLD_FINGERPRINT), [])}`);
  await settled(page);
  const chip = page.locator('.chip').first();
  await expect(chip).toContainText('Projected');
  await expect(page.getByText('Mission complete')).toHaveCount(0);
  const submit = page.getByRole('button', { name: 'Submit score' });
  await expect(submit).toHaveCount(0);
  await flyReference(page);
  await expect(chip).toContainText('Mission complete');
  await expect(submit).toHaveCount(2); // the Mission panel's and the status bar's
  // Back before the last burn: not complete again.
  await page.evaluate(() => { const w = (window as any).sendit; const b = w.store.get().plan.burns; w.rewindTo(b[b.length - 1].start); });
  await settled(page);
  await expect(chip).not.toContainText('Mission complete');
  await expect(submit).toHaveCount(0);
});

test('a flight of an earlier model opens at its start, its nodes kept, and says why', async ({ page }) => {
  test.setTimeout(240_000);
  const m = CAMPAIGN.find((x) => x.id === 'plane-change')!;
  const old = solutionPlan(m, 'cape-canaveral', WORLD_FINGERPRINT, SOLUTIONS_MODEL3);
  expect(old.model).toBe(3);
  for (const plan of [old, flownToEnd(old)]) { // models 3 and 4
    await page.goto('about:blank');
    await page.goto(`${BASE}/${planHash(m.id, plan, [])}`);
    await settled(page);
    expect(await flight(page)).toMatchObject({ now: null, seeds: old.burns.map(() => null) });
    const kept = await page.evaluate(() => { const p = (window as any).sendit.store.get().plan; return { model: p.model, burns: p.burns, separations: p.separations }; });
    expect(kept).toEqual({ model: PHYSICS_MODEL, burns: old.burns, separations: old.separations });
    await expect(page.locator('.chip').first()).not.toContainText('Mission complete');
    const notice = page.getByText(/is back at its start/);
    await expect(notice.first()).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/4-restarted.png` });
    await page.getByRole('button', { name: 'Dismiss' }).click();
    await expect(notice).toHaveCount(0);
  }
});

test('a flight of model 5 goes on: clock, seeds and burns kept, with a notice; one that now ends in an impact behind its clock can be rewound and flown on', async ({ page }) => {
  test.setTimeout(240_000);
  const DAY = 86_400;
  // 30 km over the Moon: 20 days in model 5's gravity, 4.4 in the finer one.
  const r = 1_768_000, v = Math.sqrt(4.9028e12 / r), burn = (start: number, seed?: string) => ({ start, duration: 0.05, engine: 0, direction: [1, 0, 0] as [number, number, number], frame: { kind: 'orbital' as const, body: 'moon' }, ...(seed ? { seed } : {}) });
  const low = { ...makePlan({
    data: WORLD_FINGERPRINT, epoch: 852_000_000, duration: 20 * DAY, rtol: 1e-10, now: 10 * DAY,
    start: { kind: 'state', center: 'moon', state: [r, 0, 0, 0, v / 2, v * Math.sqrt(0.75)] },
    spacecraft: { wetMass: 1000, dryMass: 500, engines: [{ thrust: 1000, isp: 300 }] },
    burns: [burn(DAY, A), burn(8 * DAY, B), burn(12 * DAY)],
  }), model: 5 };
  await page.goto('about:blank');
  await page.goto(`${BASE}/${planHash('sandbox', low, [])}`);
  await settled(page);
  expect(await flight(page)).toEqual({ now: 10 * DAY, seeds: [A, B, null], cursor: expect.closeTo(10 * DAY, 2) });
  const notice = page.getByText(/Gravity is finer now.*may now miss its target and may need a correction burn/);
  await expect(notice.first()).toBeVisible();
  const state = () => page.evaluate(() => { const s = (window as any).sendit.store.get(); return { model: s.plan.model, outcome: s.replay.result.outcome, end: (s.replay.result.finalT - s.plan.epoch) / 86_400 }; });
  expect(await state()).toEqual({ model: PHYSICS_MODEL, outcome: 'impact', end: expect.closeTo(4.4, 0) });
  await expect(page.locator('.chip').first()).toContainText(/impact/i);
  await page.screenshot({ path: `${SHOTS}/5-kept-impact.png` });
  await page.getByRole('button', { name: 'Dismiss' }).click();
  // Over: playing fires nothing.
  await page.evaluate(() => (window as any).sendit.togglePlay());
  await page.evaluate(() => (window as any).sendit.store.set({ paused: true }));
  expect(await flight(page)).toMatchObject({ now: 10 * DAY, seeds: [A, B, null] });
  // Reloaded, it is this model's flight: the same, and nothing more to say.
  await page.reload();
  await settled(page);
  expect(await flight(page)).toMatchObject({ now: 10 * DAY, seeds: [A, B, null] });
  await expect(notice).toHaveCount(0);
  // Rewound to before the impact: burn 1 as flown, burn 2 ahead again, and a burn that raises the orbit saves the flight.
  await page.evaluate((t) => (window as any).sendit.rewindTo(t), 2 * DAY);
  await settled(page);
  expect(await flight(page)).toMatchObject({ now: 2 * DAY, seeds: [A, null, null] });
  await page.evaluate((t) => { const e = (window as any).sendit.editor; e.addNode(t, { kind: 'orbital', body: 'moon' }, [40, 0, 0]); e.addNode(t + 3600, { kind: 'orbital', body: 'moon' }, [40, 0, 0]); }, 2.1 * DAY);
  await settled(page);
  expect(await state()).toMatchObject({ outcome: 'completed' });
  await page.evaluate((s) => (window as any).sendit.setSeeds(s), [C, D, A, B]);
  await page.evaluate((t) => (window as any).sendit.flyTo(t), 9 * DAY);
  await settled(page);
  expect(await flight(page)).toMatchObject({ now: 9 * DAY, seeds: [A, C, D, A, null] });
  expect(await state()).toMatchObject({ outcome: 'completed' });
});
