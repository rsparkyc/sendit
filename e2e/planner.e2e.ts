/**
 * Planner flows in the built site (Chromium): Earth->Mars and Earth->Venus
 * porkchops for the 2026 windows, pick the minimum, insert the departure burn
 * (with the proposed launch), refine to a flyby and confirm the closest
 * approach in the real replay; "Aim for a flyby" in the nodes panel on a lunar transfer; the
 * flyby-chain check; check.html.
 * Timings are printed; screenshots go to test-results/planner/.
 */
import { passText } from '../src/app/chain-views';
import type { FlybyReport } from '../src/app/planning-layer';
import { expect, test, type Locator, type Page } from './test';
import { atRest, mapView, measure, noteScroll, noteTrouble, noted, scrollersIn, wheelOver, zoomAt, zoomButtons } from './orbit-map';
import { closeWindow, openWindow, reveal, toolButton } from './windows';

const BASE = 'http://localhost:4173';
const SHOTS = 'test-results/planner';
/** Phone checks are off: mobile support dropped (desktop only). Set true to restore them. */
const MOBILE = false as boolean;

test.skip(({ browserName }) => browserName === 'firefox', 'Firefox: these flows run in Chromium and WebKit; Firefox has the smaller smoke.e2e.ts (and CI Linux Firefox has no WebGL)');
test.use({ windows: ['burn', 'mission'] });
// Not serial (all of it takes longer than a CI shard on one worker), but never two of these at once on one machine: the
// planner's own workers use every core, and two such pages on a CI runner each took 1.8 times as long and one froze for 5 s.
test.describe.configure({ lock: 'planner' });

const errors: string[] = [];
function watch(page: Page): void {
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(e.message));
}

async function settled(page: Page): Promise<void> {
  try {
    await page.waitForFunction(() => {
      const s = (window as any).sendit?.store.get();
      return s && s.replay && s.replay.plan === s.plan && s.replayStatus === 'idle' && s.replay.preview === null;
    }, null, { timeout: 120_000 });
  } catch (e) {
    // Say what the page was waiting on: a stuck status, a replay of another plan, or a plan with errors.
    const why = await page.evaluate(() => {
      const w = (window as any).sendit;
      const s = w?.store.get();
      if (!s) return 'no store';
      return JSON.stringify({ status: s.replayStatus, replay: s.replay === null ? null : { samePlan: s.replay.plan === s.plan, preview: s.replay.preview }, planErrors: w.planErrors(), notice: s.notice ?? null, stats: { runs: w.replayStats.runs, cancels: w.replayStats.cancels }, core: w.coreStats });
    }).catch((x: unknown) => `state unavailable: ${x}`);
    throw new Error(`${e instanceof Error ? e.message : e}\nreplay state: ${why}`);
  }
}

async function fresh(page: Page, exact = true): Promise<void> {
  watch(page);
  await page.goto(`${BASE}/`);
  await page.evaluate(() => localStorage.clear());
  await settled(page); // WebKit reports the outgoing page's in-flight worker fetches as errors if it is reloaded mid-load
  await page.goto(`${BASE}/`);
  await settled(page);
  // Most specs fly without burn execution errors (#165): they are about the planner's targeting, which designs the
  // nominal flight. The as-flown specs (exact = false) fly the errors and correct the course on the way (#207).
  if (!exact) return;
  await page.evaluate(() => (window as any).sendit.setExact(true));
  await settled(page);
}

/** Miss (m) the last correction promised in 95 % of flights. */
let promised = Infinity;

// The tests run in any order, on any worker. What a test leaves in `errors` after its
// own last look fails that test.
test.beforeEach(() => {
  errors.length = 0;
  promised = Infinity;
});
test.afterEach(() => expect(errors).toEqual([]));

/**
 * The last burn is on target as planned. Fly it (errors come from fixed seeds), see it miss, and correct the course as a
 * player does: at each of a few sensible times, ask Correct course, and add and fly what it calls worth it. The pass
 * aimed for is the one Refine remembered: nothing is entered again.
 */
async function flyAndCorrect(page: Page, arrival: string, altKm: number, log: string[]): Promise<void> {
  const pl = page.locator('.planner');
  await pl.getByRole('button', { name: 'Close planner' }).click();
  const [cutoff, tPass] = await page.evaluate((b) => {
    const w = (window as any).sendit, s = w.store.get(), x = s.plan.burns.at(-1);
    w.setSeeds(Array.from({ length: 12 }, (_, i) => (0x123456789abcdefn * BigInt(i + 1) & 0xffffffffffffffffn).toString(16).padStart(16, '0')));
    return [x.start + x.duration, s.aims.find((a: any) => a.body === b).t - s.plan.epoch];
  }, arrival);
  const span = tPass - cutoff;
  await page.evaluate((t) => (window as any).sendit.flyTo(t), cutoff + 8 * 86400);
  const missed = await replayClosest(page, arrival);
  // (How far a burn misses depends on its seed and, through the planner's arithmetic, on the engine: WebKit's Mars
  // departure with these seeds came within 2 km. A near miss needs no correction, so then none is asked for.)
  const far = Math.abs(missed - altKm * 1e3) > 100e3;
  log.push(`missed by ${((missed - altKm * 1e3) / 1e3).toFixed(0)} km`);
  let added = 0;
  for (const t of [cutoff + 8 * 86400, cutoff + 0.5 * span, cutoff + 0.9 * span]) {
    await page.evaluate((x) => (window as any).sendit.flyTo(x), t);
    await settled(page);
    await page.locator('.cb-course').click();
    const aim = pl.locator('select[title="The pass to aim for"]');
    await expect(aim.locator('option:checked')).toContainText(new RegExp(arrival, 'i'));
    const before = await page.evaluate(() => (window as any).sendit.store.get().plan.burns.length);
    await pl.getByRole('button', { name: 'Work out a correction' }).click();
    const out = pl.locator('.pl-courseresult');
    await expect(out).toHaveAttribute('data-verdict', /fine|small|wait|worth/, { timeout: 120_000 });
    const verdict = await out.getAttribute('data-verdict');
    log.push(`+${(t / 86400).toFixed(0)} d: ${(await out.innerText()).replace(/\s*\n\s*/g, ' | ').slice(0, 420)}`);
    // Nothing is added before the player says so.
    expect(await page.evaluate(() => (window as any).sendit.store.get().plan.burns.length)).toBe(before);
    if (verdict === 'worth') {
      promised = Number(await out.getAttribute('data-within'));
      await out.getByRole('button', { name: 'Add this correction' }).click();
      await expect(out).toContainText(`Added as burn #${before + 1}`);
      added++;
    }
    if (!added) await page.screenshot({ path: `${SHOTS}/course-${arrival}.png` });
    await pl.getByRole('button', { name: 'Close planner' }).click();
    await page.evaluate(() => { const w = (window as any).sendit, b = w.store.get().plan.burns.at(-1); if (b.seed === undefined) w.flyTo(b.start + b.duration + 60); });
  }
  if (far) expect(added).toBeGreaterThan(0);
  // To the pass: everything is known by then.
  await page.evaluate((t) => (window as any).sendit.flyTo(t), tPass + 5 * 86400);
}

/** Closest approach (altitude, m) to `body` in the replay currently in the store. */
async function replayClosest(page: Page, body: string): Promise<number> {
  await settled(page);
  return page.evaluate((b) => {
    const r = (window as any).sendit.store.get().replay.result;
    const alts = r.events.filter((e: any) => e.body === b && (e.kind === 'periapsis' || e.kind === 'impact' || e.kind === 'atmosphere-entry')).map((e: any) => e.altitude);
    return alts.length ? Math.min(...alts) : Infinity;
  }, body);
}


/** Chart facts from the page: selection (dates, C3), cell spacing, and a screen box around a date pair. */
async function chartState(page: Page, padDays = 0) {
  // (With the Dates open the plot can be scrolled out of view.)
  await page.locator('.pl-transfer .pl-canvas').evaluate((e) => e.scrollIntoView({ block: 'center' }));
  return page.evaluate((padDays) => {
    const { chart: ch, grid: g, chosen } = (window as any).sendit.planner;
    const { dep, arr, c3 } = chosen;
    const G = ch.geom();
    const r = ch.canvas.getBoundingClientRect();
    const d = padDays * 86400;
    const { x, y } = ch.view;
    return {
      dep, arr, c3: c3 / 1e6,
      depStep: (g.depTimes[g.nDep - 1] - g.depTimes[0]) / (g.nDep - 1) / 86400,
      at: { x: r.left + G.px(dep), y: r.top + G.py(arr) },
      box: { x0: r.left + G.px(Math.max(x[0], dep - d)), y0: r.top + G.py(Math.min(y[1], arr + d)), x1: r.left + G.px(Math.min(x[1], dep + d)), y1: r.top + G.py(Math.max(y[0], arr - d)) },
      inputs: [...document.querySelectorAll('.planner .pl-pane:not(.pl-chain) .ui-time input')].map((e) => (e as HTMLInputElement).value),
    };
  }, padDays);
}

/** Type a day into one of the planner's date fields. */
async function setDay(pl: Locator, name: string, day: string): Promise<void> {
  const i = pl.locator(`input[aria-label="${name}"]`);
  await i.fill(day);
  await i.press('Enter');
}

/** Open one of the planner's folded parts. */
const unfold = (pl: Locator, title: string) => pl.locator('summary:visible', { hasText: title }).click();

async function computed(page: Page, before: string): Promise<void> {
  await page.waitForFunction((b) => {
    const t = document.querySelector('.planner .pl-status')?.textContent ?? '';
    return t !== b && /transfers in/.test(t);
  }, before, { timeout: 60_000 });
}

async function timed<T>(label: string, log: string[], f: () => Promise<T>): Promise<T> {
  const t0 = Date.now();
  const r = await f();
  log.push(`${label} ${Date.now() - t0} ms`);
  return r;
}

async function transferFlow(page: Page, arrival: string, dates: [string, string, string, string], altKm: number, shot: string, asFlown = false): Promise<{ log: string[]; status: string; ca: number }> {
  const log: string[] = [];
  await toolButton(page, 'planner').click();
  const pl = page.locator('.planner');
  await pl.locator('select[title="Arrival body"]').selectOption(arrival);
  const [a, b, c, d] = dates;
  await unfold(pl, 'Dates');
  await setDay(pl, 'Earliest departure', a);
  await setDay(pl, 'Latest departure', b);
  await setDay(pl, 'Earliest arrival', c);
  await setDay(pl, 'Latest arrival', d);
  await timed('porkchop (click to drawn)', log, async () => {
    await pl.getByRole('button', { name: 'Compute porkchop' }).click();
    await expect(pl.locator('.pl-status')).toContainText('transfers in', { timeout: 60_000 });
  });
  const status = (await pl.locator('.pl-status').textContent())!;
  await pl.getByRole('button', { name: 'Select minimum' }).click();
  await page.screenshot({ path: `${SHOTS}/${shot}-porkchop.png` });
  await timed('insert departure burn', log, async () => {
    await pl.getByRole('button', { name: 'Insert departure burn' }).click();
    await expect(pl.locator('.pl-use .pl-result')).toContainText('Inserted burn', { timeout: 60_000 });
  });
  await pl.locator('input[aria-label="Closest-approach altitude, km"]').first().fill(String(altKm));
  await timed('refine (corrector + replay in worker)', log, async () => {
    await pl.getByRole('button', { name: 'Refine' }).click();
    await page.waitForFunction(() => document.querySelector('.pl-use .pl-result')?.getAttribute('data-ok') !== null, null, { timeout: 120_000 });
  });
  const ok = await pl.locator('.pl-use .pl-result').getAttribute('data-ok');
  log.push(`result: ${(await pl.locator('.pl-use .pl-result').innerText()).replace(/\s*\n\s*/g, ' | ')}`);
  expect(ok).toBe('true');
  await page.screenshot({ path: `${SHOTS}/${shot}-refined.png` });
  // Flown, the departure's execution error misses; corrections on the way bring it back.
  if (asFlown) await flyAndCorrect(page, arrival, altKm, log);
  const ca = await timed('scoring replay redrawn', log, () => replayClosest(page, arrival));
  if (!asFlown) await pl.getByRole('button', { name: 'Close planner' }).click();
  await page.screenshot({ path: `${SHOTS}/${shot}-map.png` });
  return { log, status, ca };
}

test('Earth to Mars 2026 as flown: porkchop minimum, departure, refine to 500 km, corrections, confirmed by the replay', async ({ page }) => {
  test.setTimeout(300_000);
  await fresh(page, false);
  const r = await transferFlow(page, 'mars', ['2026-09-01', '2026-12-31', '2027-06-01', '2027-11-01'], 500, '1-mars', true);
  console.log(`Mars: ${r.status}\n  ${r.log.join('\n  ')}\n  replay closest approach ${(r.ca / 1e3).toFixed(1)} km`);
  const c3 = Number(/Minimum C3 ([\d.]+)/.exec(r.status)![1]);
  const dep = /departing (\d{4}-\d{2}-\d{2})/.exec(r.status)![1];
  expect(c3).toBeGreaterThan(8.5);
  expect(c3).toBeLessThan(11.5);
  expect(dep >= '2026-10-20' && dep <= '2026-11-20').toBe(true);
  // The sandbox's 200 kN stage cuts off to a few m/s, so a close pass cannot be promised to 25 km; what the tool promised holds.
  expect(Math.abs(r.ca - 500e3)).toBeLessThan(promised * 1.5);
  expect(errors).toEqual([]);
});

test('Earth to Venus 2026: refine to 1000 km, confirmed by the replay', async ({ page }) => {
  await fresh(page);
  const r = await transferFlow(page, 'venus', ['2026-03-01', '2026-08-31', '2026-06-01', '2027-02-01'], 1000, '2-venus');
  console.log(`Venus: ${r.status}\n  ${r.log.join('\n  ')}\n  replay closest approach ${(r.ca / 1e3).toFixed(1)} km`);
  expect(Math.abs(r.ca - 1000e3)).toBeLessThan(50e3);
  expect(errors).toEqual([]);
});

test('aim for a flyby from the nodes panel, the planner closed: a lunar transfer burn retargeted to 300 km', async ({ page }) => {
  await fresh(page);
  await page.evaluate(() => {
    const w = (window as any).sendit;
    const t = Date.UTC(2027, 0, 10, 20, 23, 4) / 1000 - Date.UTC(2000, 0, 1, 12) / 1000;
    w.editor.setLaunch({ site: 'kourou', time: t, azimuthDeg: 62.7669, altitudeM: 200e3 });
    w.editor.addNode(3019.5, { kind: 'orbital', body: 'earth' }, [3100, 0, 0]);
  });
  const before = await replayClosest(page, 'moon');
  await page.locator('.node-row').first().click();
  const tool = page.locator('.aim-tool');
  await expect(tool).toBeHidden();
  await page.getByRole('button', { name: 'Aim for a flyby…' }).click();
  await tool.locator('select[title="Flyby body"]').selectOption('moon');
  await tool.locator('input[aria-label="Closest-approach altitude, km"]').fill('300');
  const t0 = Date.now();
  await tool.getByRole('button', { name: 'Aim this burn' }).click();
  await page.waitForFunction(() => document.querySelector('.aim-tool .pl-result')?.getAttribute('data-ok') !== null, null, { timeout: 120_000 });
  const ms = Date.now() - t0;
  expect(await tool.locator('.pl-result').getAttribute('data-ok')).toBe('true');
  await expect(page.locator('.planner')).toHaveCount(0);
  await page.screenshot({ path: `${SHOTS}/3-moon-target.png` });
  const ca = await replayClosest(page, 'moon');
  console.log(`Moon: before ${(before / 1e3).toFixed(0)} km, after ${(ca / 1e3).toFixed(1)} km (requested 300), ${ms} ms click to result`);
  await page.evaluate(() => (window as any).sendit.store.set({ frame: { kind: 'inertial', center: 3 } }));
  await page.screenshot({ path: `${SHOTS}/3-moon-map.png` });
  expect(Math.abs(ca - 300e3)).toBeLessThan(30e3);
  expect(errors).toEqual([]);
});

test('campaign: Mars flyby solved through the planner UI as flown, with corrections', async ({ page }) => {
  test.setTimeout(300_000);
  await fresh(page, false);
  await (await reveal(page, 'select.mission-select')).selectOption('mars-flyby');
  await settled(page);
  const r = await transferFlow(page, 'mars', ['2028-09-01', '2029-03-01', '2029-05-01', '2030-03-01'], 2000, '6-campaign-mars', true);
  const ev = await page.evaluate(() => {
    const s = (window as any).sendit.store.get();
    const e = s.replay.evaluation;
    return { missionId: s.missionId, success: e?.success, keys: e?.keys, objectives: e?.objectives.map((o: any) => `${o.ok ? 'ok' : 'NO'} ${o.detail}`), rules: e?.ruleViolations };
  });
  console.log(`Campaign Mars flyby: ${r.status}\n  ${r.log.join('\n  ')}\n  replay closest ${(r.ca / 1e3).toFixed(1)} km; evaluation ${JSON.stringify(ev)}`);
  await page.screenshot({ path: `${SHOTS}/6-campaign-mars-result.png` });
  expect(ev.missionId).toBe('mars-flyby');
  expect(ev.success).toBe(true);
  expect(errors).toEqual([]);
});


test('porkchop zoom: two box zooms into the Earth to Mars 2026 minimum, back and reset', async ({ page }) => {
  await fresh(page);
  await toolButton(page, 'planner').click();
  const pl = page.locator('.planner');
  await unfold(pl, 'Dates');
  // Sandbox suggests the next window after its 2027 liftoff; this test is about the 2026 one.
  for (const [title, v] of [['Earliest departure', '2026-09-01'], ['Latest departure', '2026-12-31'], ['Earliest arrival', '2027-06-01'], ['Latest arrival', '2027-11-01']]) await setDay(pl, title, v);
  await pl.getByRole('button', { name: 'Compute porkchop' }).click();
  await expect(pl.locator('.pl-status')).toContainText('transfers in', { timeout: 60_000 });
  await pl.getByRole('button', { name: 'Select minimum' }).click();
  const s0 = await chartState(page, 15);
  for (const pad of [15, 4]) {
    const st = await chartState(page, pad);
    const before = (await pl.locator('.pl-status').textContent())!;
    await page.mouse.move(st.box.x0, st.box.y0);
    await page.mouse.down();
    await page.mouse.move((st.box.x0 + st.box.x1) / 2, (st.box.y0 + st.box.y1) / 2, { steps: 4 });
    await page.mouse.move(st.box.x1, st.box.y1, { steps: 4 });
    await page.mouse.up();
    await computed(page, before);
    await page.screenshot({ path: `${SHOTS}/7-zoom-${pad}.png` });
  }
  // The kept selection is marked; now pick the finer minimum by clicking it.
  await pl.getByRole('button', { name: 'Select minimum' }).click();
  const s2 = await chartState(page);
  await page.mouse.click(s2.at.x, s2.at.y);
  const s3 = await chartState(page);
  console.log(`zoom: unzoomed min dep ${new Date((s0.dep + 946728000) * 1000).toISOString()} C3 ${s0.c3.toFixed(3)} (cells ${s0.depStep.toFixed(2)} d); zoomed x2 dep ${new Date((s3.dep + 946728000) * 1000).toISOString()} C3 ${s3.c3.toFixed(3)} (cells ${s3.depStep.toFixed(3)} d); inputs ${s3.inputs.join(' ')}`);
  expect(s3.depStep).toBeLessThan(s0.depStep / 5);
  expect(Math.abs(s3.dep - s0.dep) / 86400).toBeLessThan(2 * s0.depStep);
  expect(Math.abs(s3.arr - s0.arr) / 86400).toBeLessThan(4 * s0.depStep);
  expect(s3.c3).toBeLessThanOrEqual(s0.c3 + 1e-6);
  expect(s3.c3).toBeGreaterThan(s0.c3 - 0.2);
  // Inputs follow the zoomed range.
  expect(s3.inputs[0] <= new Date((s3.dep + 946728000) * 1000).toISOString().slice(0, 10)).toBe(true);
  expect(s3.inputs[0]).not.toBe('2026-09-01');
  // Back, then reset to the original range.
  let before = (await pl.locator('.pl-status').textContent())!;
  await pl.getByRole('button', { name: 'Zoom out' }).click();
  await computed(page, before);
  before = (await pl.locator('.pl-status').textContent())!;
  await pl.getByRole('button', { name: 'Reset zoom' }).click();
  await computed(page, before);
  expect((await chartState(page)).inputs).toEqual(['2026-09-01', '2026-12-31', '2027-06-01', '2027-11-01']);
  expect(errors).toEqual([]);
});

/** The Flyby chain tab's plots are drawn for the current dates. */
const plotsReady = (pl: Locator) => expect(pl.locator('.pl-legplots')).toHaveAttribute('data-state', 'ready', { timeout: 60_000 });

/**
 * The middle of the first such mark on the Tisserand Graph, found and measured in one step: the map replaces its marks whenever it is
 * drawn (#415). To a fraction of a pixel: a whole one can be nearer to another mark, as the badge of a leg that ends by a planet's diamond.
 */
async function middleOf(pl: Locator, mark: string): Promise<[number, number]> {
  await expect(pl.locator('.pl-where').locator(mark).first()).toBeAttached();
  const [b] = await measure(pl.locator('.pl-where'), [mark]);
  return [b.left + b.width / 2, b.top + b.height / 2];
}

/** One of the tabs over the map at the top left of the Flyby chain tab. */
const viewTab = (pl: Locator, name: 'Chain' | 'Routes' | 'Tisserand Graph') => pl.getByRole('tab', { name, exact: true });

/** A search for dates has ended, and found some. */
const searched = (pl: Locator) => expect(pl.locator('.pl-chain-status')).toHaveAttribute('data-search', 'done', { timeout: 120_000 });

/** Dates of the chain on the tab, Earth → Venus → Earth: some that it does not open with, on which Venus is passed too low. */
async function hohmannDates(pl: Locator): Promise<void> {
  for (const [i, day] of ['2026-03-20', '2026-08-13', '2027-01-06'].entries()) await setDay(pl, `Stop ${i + 1} date`, day);
}

/** Take the dot of leg `k`'s plot and drag it by (dx, dy) CSS px. */
async function dragDot(page: Page, k: number, dx: number, dy: number): Promise<void> {
  const cv = page.locator(`.pl-plot[data-plot="leg-${k}"] .pl-canvas`);
  await cv.scrollIntoViewIfNeeded();
  const b = (await cv.boundingBox())!;
  const [x, y] = (await cv.getAttribute('data-dot'))!.split(',').map(Number);
  await page.mouse.move(b.x + x, b.y + y);
  await page.mouse.down();
  await page.mouse.move(b.x + x + dx, b.y + y + dy, { steps: 8 });
  await page.mouse.up();
}

test('flyby chain: a porkchop per leg, drag each axis and see what moves, search dates', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await fresh(page);
  await toolButton(page, 'planner').click();
  const pl = page.locator('.planner');
  await pl.getByRole('tab', { name: 'Flyby chain' }).click();
  // Default Earth → Venus → Earth: two legs, two plots. Build Earth → Venus → Mars → Jupiter from chips, no typing.
  const plots = pl.locator('.pl-legplots .pl-canvas');
  await expect(pl.locator('.pl-stop')).toHaveCount(3);
  await expect(plots).toHaveCount(2);
  await plotsReady(pl);
  // It opens with a chain that can be flown and leaves after the mission starts, and with the ways to make another in view.
  await expect(pl.locator('.pl-chain-sum')).toHaveText(/^Whole chain 3\.\d\d km\/s within the/);
  const starts = await page.evaluate(() => new Date(((window as any).sendit.store.get().plan.epoch + 946728000) * 1000).toISOString().slice(0, 10));
  expect((await pl.locator('input[aria-label="Stop 1 date"]').inputValue()) > starts).toBe(true);
  await expect(pl.getByText('Add a stop:', { exact: true })).toBeInViewport({ ratio: 1 });
  for (const name of [/Suggest routes/, /Where next/]) await expect(pl.getByRole('button', { name })).toHaveCount(0);
  for (const name of ['Chain', 'Routes', 'Tisserand Graph']) await expect(pl.getByRole('tab', { name, exact: true })).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: `${SHOTS}/4-chain-opening.png` });
  // Dates that do not work are said to be that, and are not to be used.
  await hohmannDates(pl);
  await expect(pl.locator('.pl-chain-sum')).toContainText('Too low to fly: 2. Venus below the surface');
  await expect(pl.getByRole('button', { name: 'Use this chain' })).toBeDisabled();
  await pl.getByRole('button', { name: 'Remove stop 3' }).click();
  await expect(pl.locator('.pl-stop')).toHaveCount(2);
  await expect(plots).toHaveCount(1);
  await pl.getByRole('button', { name: 'Add Mars to the end of the chain' }).click();
  await pl.getByRole('button', { name: 'Add Jupiter to the end of the chain' }).click();
  await expect(pl.locator('select[title="Stop 3 body"]')).toHaveValue('mars');
  await expect(plots).toHaveCount(3);
  // The plots have no sliders; the dates are there as text.
  await expect(pl.locator('.pl-legplot-card input[type="range"]')).toHaveCount(0);
  await plotsReady(pl);
  await expect(pl.locator('.pl-leg-dates').first()).toHaveText(/^Departure 2026-03-20\s*Flight time \d+ days$/);
  await unfold(pl, 'Budget, colors and search');
  await pl.getByRole('button', { name: 'Check these dates' }).click();
  await expect(pl.locator('.pl-chain .pl-table').first()).toBeVisible({ timeout: 60_000 });
  // The visual: top-down map with the legs and encounters, a flyby close-up with a verdict.
  await expect(pl.locator('svg.pl-chain-map path.pl-leg')).toHaveCount(3, { timeout: 30_000 });
  await expect(pl.locator('svg.pl-chain-map .pl-enc')).toHaveCount(4);
  // (In the rows of both legs that meet there: leg 1 ends at Venus and leg 2 starts there; Mars likewise.)
  for (const [body, ...legs] of [['venus', 1, 2], ['mars', 2, 3]]) {
    await expect(pl.locator(`.pl-flyby-card[data-body="${body}"]`)).toHaveCount(2);
    for (const k of legs) await expect(pl.locator(`.pl-legplot-card[data-leg="${k}"] .pl-flyby-card[data-body="${body}"] svg.pl-flyby-svg polyline`)).toHaveCount(1);
    // (Turned by the planet's motion: up, along its orbit.)
    await expect(pl.locator(`.pl-legplot-card[data-leg="${legs[0]}"] .pl-flyby-card[data-body="${body}"] svg.pl-flyby-svg :is(.pl-pass-orbit, .pl-pass-motion)`)).toHaveCount(2);
  }
  await expect(pl.locator('.pl-flyby-card .pl-verdict').first()).not.toBeEmpty();
  // The burns: a flyby's burn at periapsis is the close-up's, beside the v∞ change it makes, and the column adds up to its total.
  const burns = pl.locator('.pl-burns tr');
  await expect(burns.first()).toHaveText('BurnΔvv∞v∞ change');
  const dv = (await burns.locator('td:nth-child(2)').allTextContents()).map((s) => Number(s.replace(/,| m\/s/g, '')));
  expect(dv).toHaveLength(5);
  expect(dv[4]).toBe(Math.round(dv[0] + dv[1] + dv[2] + dv[3]));
  // One total: the footer has it too, in km/s.
  expect(Math.abs(Number((await pl.locator('.pl-chain-sum .cost').first().textContent())!.replace(/[^\d.]/g, '')) * 1e3 - dv[4])).toBeLessThan(7);
  for (const [i, body] of [[2, 'venus'], [3, 'mars']] as const) {
    const [burn, vInf, change] = await burns.nth(i).locator('td').allTextContents().then((t) => t.slice(1));
    const shown = pl.locator(`.pl-flyby-card[data-body="${body}"] .pl-pass-numbers`).first().locator('.ui-kv > b');
    expect((await shown.allTextContents()).slice(-2).map((t) => t.replace(/\u00a0/g, ' '))).toEqual([change, burn]);
    await expect(pl.locator(`.pl-flyby-card[data-body="${body}"]`).first()).toContainText(`v∞ ${vInf.replace(' →', ' in,')} out`);
  }
  await page.screenshot({ path: `${SHOTS}/4-chain.png` });
  // The arrival's v∞ is the summary's.
  await expect(pl.locator('.pl-chain .pl-ends')).toContainText(`arrival v∞ ${await burns.nth(4).locator('td').nth(2).textContent()}`);
  // Legs start at their Hohmann time.
  await expect(pl.locator('.pl-leg-info').first()).toContainText(/(\d+) days \(Hohmann \1 d\)/);
  const dates = () => Promise.all([1, 2, 3, 4].map(async (i) => Date.parse(await pl.locator(`input[aria-label="Stop ${i} date"]`).inputValue()) / 86400e3));
  const tofs = (d: number[]) => d.slice(1).map((x, i) => x - d[i]);
  const drawn = () => pl.locator('svg.pl-chain-map path.pl-leg').first().getAttribute('d');
  let was = await dates();
  let map = await drawn();
  // Up in leg 1's plot: a longer flight to Venus; later stops move along and keep their flight times.
  await dragDot(page, 1, 0, -60);
  let now = await dates();
  expect(now[0]).toBe(was[0]);
  expect(now[1]).toBeGreaterThan(was[1]);
  expect(tofs(now).slice(1)).toEqual(tofs(was).slice(1));
  await expect.poll(drawn, { timeout: 30_000 }).not.toBe(map);
  // Right in leg 1's plot: a later launch; every stop moves with it.
  [was, map] = [now, await drawn()];
  await dragDot(page, 1, 60, 0);
  now = await dates();
  expect(now[0]).toBeGreaterThan(was[0]);
  expect(tofs(now)).toEqual(tofs(was));
  // Right in leg 2's plot: a later Venus flyby by a longer leg 1; the launch and the other flight times stay.
  was = now;
  await dragDot(page, 2, 40, 0);
  now = await dates();
  expect(now[0]).toBe(was[0]);
  expect(tofs(now)[0]).toBeGreaterThan(tofs(was)[0]);
  expect(tofs(now).slice(1)).toEqual(tofs(was).slice(1));
  // Down in leg 3's plot: only the arrival moves.
  was = now;
  await dragDot(page, 3, 0, 40);
  now = await dates();
  expect(now.slice(0, 3)).toEqual(was.slice(0, 3));
  expect(now[3]).toBeLessThan(was[3]);
  // The arrow keys do the same to a dot with the focus, a day at a time (10 with Shift), and Undo takes it back.
  was = now;
  const dot = pl.getByRole('slider', { name: /^Leg 2 dot/ });
  await dot.focus();
  expect(await dot.evaluate((e) => { const s = getComputedStyle(e); return [s.outlineStyle, s.outlineWidth]; })).toEqual(['solid', '3px']);
  await page.keyboard.press('ArrowLeft');
  now = await dates();
  expect(now).toEqual([was[0], was[1] - 1, was[2] - 1, was[3] - 1]);
  await page.keyboard.press('ArrowUp');
  expect(await dates()).toEqual([was[0], was[1] - 1, was[2], was[3]]);
  await pl.getByRole('button', { name: 'Undo the last change to the chain' }).click();
  expect(await dates()).toEqual(now);
  await dot.focus();
  await page.keyboard.press('Shift+ArrowDown');
  await page.keyboard.press('Shift+ArrowRight');
  expect(await dates()).toEqual([now[0], now[1] + 10, now[2], now[3]]);
  const iso = (d: number) => new Date(d * 86400e3).toISOString().slice(0, 10);
  await expect(dot).toHaveAttribute('aria-valuetext', `Flyby date ${iso(now[1] + 10)}, flight time ${now[2] - now[1] - 10} days`);
  await expect(pl.locator('.pl-leg-dates').nth(1)).toContainText(iso(now[1] + 10));
  // The knob sits on the dot the canvas draws; pressing the dot gives it the focus.
  await dot.evaluate((e) => e.scrollIntoView({ block: 'center' })); // (not half under the window's footer)
  const knob = (await dot.boundingBox())!;
  await dot.blur();
  await page.mouse.click(knob.x + knob.width / 2, knob.y + knob.height / 2);
  await expect(dot).toBeFocused();
  expect(await dates()).toEqual([now[0], now[1] + 10, now[2], now[3]]);
  // Pointing at a plot reads it.
  await plotsReady(pl);
  await plots.first().scrollIntoViewIfNeeded();
  await plots.first().hover({ position: { x: 200, y: 100 } });
  await expect(pl.locator('.pl-legplots .pl-tip').first()).toHaveText(/^\d{4}-\d\d-\d\d → \d{4}-\d\d-\d\d\d+ days(Whole chain [\d.]+ km\/s|No chain)/);
  // Color: the whole chain on one scale, or each leg alone with the free-flyby line.
  await expect(pl.locator('.pl-plot-key')).toContainText('Whole chain');
  await pl.getByRole('button', { name: 'This leg only' }).click();
  await expect(pl.locator('.pl-plot-key')).toContainText('Free flyby (no burn) of');
  await page.screenshot({ path: `${SHOTS}/4b-chain-leg-only.png` });
  await pl.getByRole('button', { name: 'Whole chain Δv' }).click();
  // Typing a date sets that leg's flight time; later stops keep theirs.
  was = await dates();
  await setDay(pl, 'Stop 2 date', '2026-12-01');
  now = await dates();
  expect(now[0]).toBe(was[0]);
  expect(tofs(now).slice(1)).toEqual(tofs(was).slice(1));
  // Long way round for leg 1: the transfer angle goes over 180°.
  await pl.locator('select[title="Leg 1 way round"]').selectOption('long');
  await expect(pl.locator('.pl-legs')).toContainText('Type II', { timeout: 30_000 });
  await pl.locator('select[title="Leg 1 way round"]').selectOption('short');
  await expect(pl.locator('.pl-legs tr').nth(1)).toContainText('Type I', { timeout: 30_000 });
  await pl.locator('select[title="Leg 1 way round"]').selectOption('auto');
  const t0 = Date.now();
  await pl.getByRole('button', { name: 'Search dates' }).click();
  await searched(pl);
  await expect(pl.locator('.pl-chain-sum')).toHaveText(/^Whole chain/);
  await expect(pl.getByRole('button', { name: 'Use this chain' })).toBeEnabled();
  console.log(`chain search ${Date.now() - t0} ms: ${(await pl.locator('.pl-chain .pl-ends').textContent())?.slice(0, 200)}`);
  await plotsReady(pl);
  const timing = await page.evaluate(() => (window as any).sendit.planner.chainTiming);
  const stat = (a: number[]) => { const s = [...a].sort((x, y) => x - y); return `${s.length}, median ${s[s.length >> 1]?.toFixed(1)}, max ${s[s.length - 1]?.toFixed(1)} ms`; };
  console.log(`chain plots: frames ${stat(timing.frames)}; change to all plots drawn ${stat(timing.settled)}`);
  expect(errors).toEqual([]);
});

test('flyby chain: no control of a stop covers another or leaves its row, in any layout or font', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 950 });
  await fresh(page);
  await toolButton(page, 'planner').click();
  const pl = page.locator('.planner');
  await pl.getByRole('tab', { name: 'Flyby chain' }).click();
  // The last date is then set by the resonance: its field has no buttons.
  await pl.getByRole('button', { name: 'Add Earth to the end of the chain' }).click();
  await pl.locator('select[title="Leg 3 way round"]').selectOption('resonant');
  await expect(pl.locator('input[aria-label="Stop 4 date"]')).toBeDisabled();
  // Fonts, and how wide a picker is, differ between systems: on Linux both are wider than here, and a date's calendar covered the button that removes the stop.
  const wide = 'font-family: Verdana, "DejaVu Sans"';
  for (const capture of ['flyby', 'circular', 'ellipse']) {
    await pl.locator('select[title="At the last stop"]').selectOption(capture);
    // (All in one go, and with no frame to wait for, both slow on a CI runner: measuring a box lays the page out.)
    const wrong = await pl.evaluate((root, wide) => {
      const out: string[] = [];
      const style = document.head.appendChild(document.createElement('style'));
      for (const [css, picker] of [['letter-spacing: 0', 0], ['letter-spacing: 0.3px', 0], ['letter-spacing: 0.7px', 0], ['letter-spacing: 0', 92], [wide, 0], [wide, 95], [`${wide} !important; letter-spacing: 0.7px`, 0]] as const) {
        style.textContent = `.planner .pl-stops * { ${css} !important; } .planner .pl-stop-row select { min-width: ${picker}px; }`;
        for (const width of [400, 425, 440, 460, 480, 520, 720, 984, 1387]) {
          Object.assign(root.style, { left: '8px', top: '40px', width: `${width}px`, height: '865px' });
          const say = (what: string) => out.push(`${width} px wide, ${css}, pickers at least ${picker} px: ${what}`);
          const left = new Set<number>();
          for (const [i, stop] of [...root.querySelectorAll('.pl-stop')].entries()) {
            const row = stop.getBoundingClientRect();
            left.add(Math.round(stop.querySelector('select')!.getBoundingClientRect().left));
            const parts = [...stop.querySelectorAll<HTMLElement>('button, select, input, .ui-step-label, .ui-time-clock, .ui-step-amount')].filter((e) => e.getClientRects().length > 0)
              .map((e) => ({ name: `${i + 1}: ${e.getAttribute('aria-label') || e.title || e.className}`, r: e.getBoundingClientRect() }));
            for (const [k, { name, r }] of parts.entries()) {
              if (r.left < row.left - 0.5 || r.right > row.right + 0.5) say(`${name} leaves its row`);
              for (const o of parts.slice(k + 1)) if (Math.min(r.right, o.r.right) - Math.max(r.left, o.r.left) > 0.5 && Math.min(r.bottom, o.r.bottom) - Math.max(r.top, o.r.top) > 0.5) say(`${name} and ${o.name}`);
            }
            const date = stop.querySelector<HTMLInputElement>('.ui-time-box input')!;
            if (date.scrollWidth > date.clientWidth + 1) say(`${i + 1}: date cut off`);
          }
          if (left.size > 1) say('pickers not under each other');
          for (const e of root.querySelectorAll<HTMLSelectElement>('.pl-stop select')) {
            const c = e.cloneNode(true) as HTMLSelectElement;
            Object.assign(c.style, { width: 'max-content', position: 'absolute' });
            e.after(c);
            const cut = c.offsetWidth - e.offsetWidth;
            c.remove();
            if (cut > 1) say(`${e.title}: ${cut} px cut off`);
          }
        }
      }
      style.remove();
      return out;
    }, wide);
    expect(wrong, capture).toEqual([]);
  }
  // And a real click gets there, at the window's default width.
  await page.addStyleTag({ content: `.planner * { ${wide} !important; } .planner .pl-stop-row select { min-width: 95px; }` });
  await pl.evaluate((e) => { e.style.width = '460px'; });
  await pl.getByRole('button', { name: 'Remove stop 3' }).click();
  await expect(pl.locator('.pl-stop')).toHaveCount(3);
  expect(errors).toEqual([]);
});

test('flyby chain: no verdict or number of a flyby changes the height of a row, in any layout or font', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 950 });
  await fresh(page);
  await toolButton(page, 'planner').click();
  const pl = page.locator('.planner');
  await pl.getByRole('tab', { name: 'Flyby chain' }).click();
  await pl.getByRole('button', { name: 'Add Mars to the end of the chain' }).click();
  await plotsReady(pl);
  const R = 71_492e3, minRadius = R + 200e3;
  const pass = (alt: number, burn: number, vInf: number, turnAngle: number) =>
    passText({ body: 'jupiter', radius: R, minRadius, rpPowered: R + alt, periapsisDv: burn, mismatch: -3 * burn, vInfInMag: vInf, vInfOutMag: 1.1 * vInf, turnAngle } as FlybyReport, 1.27e17);
  const passes = [pass(9e6, 0, 5e3, 0.5), pass(9e6, 12_345, 25e3, 1.5), pass(1.23e9, 345, 5e3, 0.01), pass(1e3, 5, 5e3, 1), pass(100e3, 25_845, 29.9e3, 2.5), pass(-71_000e3, 12_345, 29.9e3, 3)];
  (['a free (ballistic) flyby', 'burn of 12,345 m/s', 'burn of 345 m/s', 'Too low', 'Too low', 'below the surface'] as const).forEach((said, i) => expect(passes[i].text.replace(/<i .*?<\/i>/g, '')).toContain(said));
  // Whether a text wraps depends on the exact width of the font, which differs between systems: this one's, a little and a lot wider.
  const wrong = await pl.evaluate((root, passes) => {
    const out: string[] = [];
    const style = document.head.appendChild(document.createElement('style'));
    const cards = [...root.querySelectorAll('.pl-flyby-card')];
    for (const font of ['letter-spacing: 0', 'letter-spacing: 0.1px', 'letter-spacing: 0.3px', 'letter-spacing: 0.7px', 'font-family: Verdana, "DejaVu Sans"']) {
      style.textContent = `.planner .pl-legplots * { ${font} !important; }`;
      for (const width of [400, 440, 520, 689, 720, 800, 910, 984, 1100, 1387]) for (const open of [false, true]) {
        Object.assign(root.style, { left: '8px', top: '40px', width: `${width}px`, height: '865px' });
        for (const c of cards) c.querySelector('details')!.open = open;
        const heights = passes.map((p) => {
          for (const c of cards) {
            const text = c.querySelector('.pl-pass-text')!;
            text.innerHTML = text.querySelector('.pl-pass-name')!.outerHTML + p.text;
            c.querySelector('.pl-pass-numbers')!.innerHTML = p.numbers;
            c.querySelector('.ui-fold-note')!.textContent = p.note;
          }
          return [...root.querySelectorAll<HTMLElement>('.pl-legplot-card, .pl-flyby-card .pl-pass-text, .pl-flyby-card .ui-fold')].map((e) => e.offsetHeight).join();
        });
        if (new Set(heights).size > 1) out.push(`${width} px wide, numbers ${open ? 'open' : 'closed'}, ${font}: ${heights.join(' | ')}`);
      }
    }
    return out;
  }, passes);
  expect(wrong).toEqual([]);
  expect(errors).toEqual([]);
});

test('flyby chain: the passes and the pinned map follow a drag as it goes, at a steady scale', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await fresh(page);
  await toolButton(page, 'planner').click();
  const pl = page.locator('.planner');
  await pl.getByRole('tab', { name: 'Flyby chain' }).click();
  await pl.getByRole('button', { name: 'Add Mars to the end of the chain' }).click();
  await plotsReady(pl);
  /** What the drawings show, and where the text under them ends. */
  const shown = () => pl.evaluate((root) => ({
    map: [...root.querySelectorAll('svg.pl-chain-map path.pl-leg')].map((p) => p.getAttribute('d')),
    active: [...root.querySelectorAll<SVGElement>('svg.pl-chain-map path.pl-leg[data-active]')].map((p) => p.dataset.leg),
    passes: Object.fromEntries([...root.querySelectorAll<HTMLElement>('.pl-flyby-card')].map((c) => [`${c.closest<HTMLElement>('.pl-legplot-card')!.dataset.leg} ${c.dataset.end}`, { line: c.querySelector('polyline')?.getAttribute('points'), planet: c.querySelector('.pl-planet')!.getAttribute('r'), text: c.querySelector('.pl-pass-text')!.textContent }])),
    legs: [...root.querySelectorAll<HTMLElement>('.pl-legplot-card')].map((c) => c.offsetHeight),
    done: (window as any).sendit.planner.chainUi.last?.times,
  }));
  const was = await shown();
  // Leg 1 shows the pass it ends at, the last leg the one it starts at, the leg between them both.
  expect(Object.keys(was.passes)).toEqual(['1 to', '2 from', '2 to', '3 from']);
  const cv = page.locator('.pl-plot[data-plot="leg-2"] .pl-canvas');
  await cv.evaluate((e) => e.scrollIntoView({ block: 'center' }));
  const b = (await cv.boundingBox())!;
  const [x, y] = (await cv.getAttribute('data-dot'))!.split(',').map(Number);
  await page.mouse.move(b.x + x, b.y + y);
  await page.mouse.down();
  let before = was;
  for (const [dx, dy] of [[12, -10], [24, -20], [36, -30]]) {
    await page.mouse.move(b.x + x + dx, b.y + y + dy, { steps: 2 });
    // The button is still down.
    await expect.poll(async () => (await shown()).passes['2 from'].line).not.toBe(before.passes['2 from'].line);
    const now = await shown();
    expect(now.active).toEqual(['2']);
    for (const i of [0, 1, 2]) expect(now.map[i]).not.toBe(before.map[i]);
    for (const k of Object.keys(was.passes)) {
      expect(now.passes[k].line, k).not.toBe(before.passes[k].line);
      expect(now.passes[k].text, k).not.toBe(before.passes[k].text);
      expect(now.passes[k].planet, k).toBe(was.passes[k].planet);
    }
    // Both rows show the same pass; no row changes its height.
    expect(now.passes['1 to']).toEqual(now.passes['2 from']);
    expect(now.passes['2 to']).toEqual(now.passes['3 from']);
    expect(now.legs).toEqual(was.legs);
    before = now;
  }
  await page.screenshot({ path: `${SHOTS}/4h-chain-drag.png` });
  await page.mouse.up();
  await expect.poll(async () => (await shown()).active).toEqual([]);
  // An arrow key moves them too.
  before = await shown();
  await pl.getByRole('slider', { name: /^Leg 3 dot/ }).focus();
  await page.keyboard.press('ArrowUp');
  await expect.poll(async () => (await shown()).passes['3 from'].line).not.toBe(before.passes['3 from'].line);
  // At this size a leg between two flybys has its plotting area and both its passes in view at once, right under the map.
  await pl.locator('.pl-legplot-card[data-leg="2"]').evaluate((e) => e.scrollIntoView({ block: 'start' }));
  const seen = await pl.evaluate((root) => {
    const pane = root.querySelector('.pl-chain .pl-scroll')!.getBoundingClientRect();
    const part = (top: number, bottom: number) => (Math.min(bottom, pane.bottom) - Math.max(top, pane.top)) / (bottom - top);
    const leg = root.querySelector('.pl-legplot-card[data-leg="2"]')!;
    const cv = leg.querySelector('.pl-canvas')!.getBoundingClientRect();
    return { plot: part(cv.top + 8, cv.bottom - 36), passes: [...leg.querySelectorAll('.pl-pass-pic')].map((e) => { const r = e.getBoundingClientRect(); return part(r.top, r.bottom); }) };
  });
  expect(seen.passes.length).toBe(2);
  for (const v of [seen.plot, ...seen.passes]) expect(v, JSON.stringify(seen)).toBeGreaterThan(0.85);
  // The map is over the part that scrolls, all of it in view, wherever that is scrolled to.
  const map = pl.locator('svg.pl-chain-map');
  const place = (await map.boundingBox())!;
  for (const to of ['top', 'end'] as const) {
    const scroll = await pl.locator('.pl-chain .pl-scroll').evaluate((e, end) => { e.scrollTop = end ? e.scrollHeight : 0; const r = e.getBoundingClientRect(); return { top: r.top, height: r.height, at: e.scrollTop }; }, to === 'end');
    if (to === 'end') expect(scroll.at).toBeGreaterThan(300);
    expect(await map.boundingBox()).toEqual(place);
    await expect(map).toBeInViewport({ ratio: 1 });
    expect(scroll.top).toBeGreaterThanOrEqual(place.y + place.height - 1);
    // A plot (its axes included) fits under it, near enough.
    expect(scroll.height).toBeGreaterThan(0.95 * b.height);
  }
  expect(errors).toEqual([]);
});

/**
 * Waits until nothing in the planner has moved for some frames. Its tabs lay themselves out anew in a ResizeObserver, which runs with a
 * frame: where frames are slow, a fixed time after a resize can still find the old layout in the new width.
 */
const still = (pl: Locator) => pl.evaluate(async (root) => {
  const boxes = () => [root, ...root.querySelectorAll<HTMLElement>('.pl-root *')].filter((e) => !e.closest('svg, .pl-loading')).map((e) => { const { x, y, width, height } = e.getBoundingClientRect(); return [x, y, width, height].join(); }).join(' ');
  for (let was = '', same = 0; same < 5;) {
    await new Promise((r) => requestAnimationFrame(r));
    const now = boxes();
    same = now === was ? same + 1 : 0;
    was = now;
  }
});
/** Gives the planner a size, and waits until it is laid out for it. */
async function resized(pl: Locator, width: number, height: number): Promise<void> {
  await pl.evaluate((e, [w, h]) => { Object.assign(e.style, { left: '8px', top: '8px', width: `${w}px`, height: `${h}px` }); }, [width, height]);
  await still(pl);
  expect(await pl.evaluate((e) => [e.offsetWidth, e.offsetHeight])).toEqual([width, height]);
}

test('flyby chain: a search moves and resizes nothing, from the press to its result', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  await fresh(page);
  await toolButton(page, 'planner').click();
  const pl = page.locator('.planner');
  await pl.getByRole('tab', { name: 'Flyby chain' }).click();
  await plotsReady(pl);
  for (const [width, height] of [[1387, 865], [460, 740], [340, 600]]) {
    await resized(pl, width, height);
    // Every frame until the result is there and a moment longer. (Its tables may have other rows than those before: those are not looked at.)
    const seen = await pl.evaluate(async (root) => {
      const parts = ['.pl-root > :first-child', '.pl-body', '.pl-strip', '.pl-map-pic', '.pl-chain-main > .pl-scroll', '.pl-stops', '.pl-legplot-card .pl-plot', '.pl-chain > .pl-foot', '.pl-chain > .pl-foot > .pl-row > button:last-child'];
      const boxes = () => parts.map((q) => { const { x, y, width, height } = root.querySelector(q)!.getBoundingClientRect(); return `${q} ${[x, y, width, height].map(Math.round)}`; }).concat(['.pl-chain-sum', '.pl-chain-status'].map((q) => { const { x, y } = root.querySelector(q)!.getBoundingClientRect(); return `${q} at ${[x, y].map(Math.round)}`; }));
      const status = root.querySelector<HTMLElement>('.pl-chain-status')!;
      const was = boxes();
      const moved = new Set<string>();
      let bar = 0, after = 0;
      // (A long enough search for its bar to show on any machine.)
      (window as any).sendit.planner.chainUi.searchYears = 8;
      root.querySelector<HTMLButtonElement>('button[aria-label^="Search dates"]')!.click();
      while (after < 10) {
        await new Promise((r) => requestAnimationFrame(r));
        boxes().forEach((b, i) => { if (b !== was[i]) moved.add(`${was[i]} -> ${b}`); });
        if ([...root.querySelectorAll<HTMLElement>('.pl-progress')].some((e) => e.offsetWidth > 0)) bar++;
        if (status.dataset.search !== 'busy') after++;
      }
      return { moved: [...moved], bar, state: status.dataset.search };
    });
    expect(seen.state).toBe('done');
    expect(seen.bar, `${width}`).toBeGreaterThan(0);
    expect(seen.moved, `${width}`).toEqual([]);
  }
  expect(errors).toEqual([]);
});

test('the progress bar has its room in the footer of every tab: nothing moves for it, and its Cancel is in view', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  await fresh(page);
  await toolButton(page, 'planner').click();
  const pl = page.locator('.planner');
  await expect(pl).toBeVisible();
  for (const tab of ['transfer', 'chain', 'course', 'moons'] as const) {
    if (tab === 'moons') await page.evaluate(() => (window as any).sendit.planner.openMoons('jupiter', null));
    else await page.evaluate((t) => (window as any).sendit.planner.open(t), tab);
    if (tab === 'chain') await plotsReady(pl);
    for (const [width, height] of [[1387, 865], [720, 700], [460, 740], [340, 500]]) {
      await resized(pl, width, height);
      const shown = await pl.evaluateHandle((root, tab) => {
        const { planner } = (window as any).sendit;
        const bar = tab === 'moons' ? planner.moonUi.progress : planner.progress;
        const all = [...root.querySelectorAll<HTMLElement>('.pl-root *')].filter((e) => !e.closest('.pl-progress, svg') && e.offsetWidth > 0);
        const boxes = () => all.map((e) => { const { x, y, width, height } = e.getBoundingClientRect(); return [x, y, width, height].map(Math.round).join(); });
        const was = boxes();
        for (const label of ['tours', 'a long label: what waiting would do, ephemeris, and the way to the next of the planets (12 of 345)']) bar.show(label, 1, 2);
        return { bar, all, was, boxes };
      }, tab);
      await expect(pl.locator('.pl-progress button:visible')).toHaveCount(1);
      await still(pl);
      const at = await shown.evaluate(({ bar, all, was, boxes }) => {
        const root = document.querySelector<HTMLElement>('.planner')!;
        const now = boxes();
        // (The text beside the bar gives way to it, on its line.)
        const moved = all.flatMap((e, i) => (now[i] !== was[i] && e.isConnected && !e.closest('.pl-chain-sum, .pl-chain-status, .pl-loading, .pl-plot-key') ? [`${e.className || e.tagName}: ${was[i]} -> ${now[i]}`] : []));
        const cancel = root.querySelector<HTMLElement>('.pl-progress:not([style*="none"]) button')!;
        const c = cancel.getBoundingClientRect(), t = cancel.parentElement!.querySelector('.pl-track')!.getBoundingClientRect(), r = root.getBoundingClientRect();
        const others = all.filter((e) => e.matches('.pl-foot button, .pl-foot .pl-chain-sum')).map((e) => e.getBoundingClientRect());
        const out = {
          moved, top: document.elementFromPoint((c.left + c.right) / 2, (c.top + c.bottom) / 2) === cancel, inside: c.right <= r.right && c.bottom <= r.bottom, track: t.width >= 40,
          covers: others.some((o) => o.left < c.right && t.left < o.right && o.top < c.bottom && c.top < o.bottom),
        };
        bar.hide();
        return out;
      });
      expect(at, `${tab} ${width} x ${height}`).toEqual({ moved: [], top: true, inside: true, track: true, covers: false });
    }
  }
  expect(errors).toEqual([]);
});

test('flyby chain: in a wide window the results are beside a square map, live and still; in a narrow one at the end', async ({ page }) => {
  await page.setViewportSize({ width: 2055, height: 1113 });
  await fresh(page);
  await toolButton(page, 'planner').click();
  const pl = page.locator('.planner');
  await pl.getByRole('tab', { name: 'Flyby chain' }).click();
  await pl.locator('select[title="Stop 3 body"]').selectOption('mercury');
  await plotsReady(pl);
  const size = async (width: number) => {
    await pl.evaluate((e, w) => { Object.assign(e.style, { left: '8px', top: '70px', width: `${w}px`, height: '865px' }); }, width);
    // (Two frames: the layout is seen to in the first.)
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  };
  const at = () => pl.evaluate((root) => {
    const box = (q: string) => { const { left, top, right, bottom, width, height } = root.querySelector(q)!.getBoundingClientRect(); return { left, top, right, bottom, width, height }; };
    const res = root.querySelector('.pl-chain-result')!;
    return {
      tab: box('.pl-chain'), views: box('.pl-views'), map: box('.pl-map'), results: box('.pl-chain-result'), scroll: box('.pl-chain .pl-scroll'), plot: box('.pl-legplots .pl-plot'),
      last: Math.max(...[...res.querySelectorAll('.pl-table')].map((t) => t.getBoundingClientRect().bottom)),
      notes: res.querySelector('summary')!.getBoundingClientRect().bottom,
      heads: [...res.querySelectorAll('th')].map((c) => { const { left, top } = c.getBoundingClientRect(); return [Math.round(left), Math.round(top)]; }),
      labels: [...root.querySelectorAll('.pl-map text')].map((t) => { const { left, top, right, bottom } = t.getBoundingClientRect(); return { left, top, right, bottom }; }),
      pinned: !res.closest('.pl-scroll'), count: root.querySelectorAll('.pl-chain-result').length, over: res.scrollWidth - res.clientWidth,
      top: root.querySelector('.pl-chain .pl-scroll')!.scrollTop,
    };
  });
  const scrollTo = (top: number) => pl.locator('.pl-chain .pl-scroll').evaluate((e, y) => { e.scrollTop = y; }, top);
  for (const width of [990, 1310, 1387, 1500]) {
    await size(width);
    const m = await at();
    expect(m.pinned, `${width}`).toBe(true);
    expect(Math.abs(m.map.width - m.map.height), `${width}`).toBeLessThanOrEqual(1);
    expect(m.map.height).toBeGreaterThan(220);
    expect(Math.abs(m.views.left - m.tab.left) + Math.abs(m.views.top - m.tab.top)).toBeLessThan(1);
    expect(m.results.left).toBeGreaterThanOrEqual(m.views.right - 0.5);
    expect(Math.abs(m.results.right - m.tab.right)).toBeLessThan(1);
    expect(Math.abs(m.results.top - m.views.top)).toBeLessThan(1);
    // Every table in view, and the notes' line, without scrolling the results either way.
    expect(m.notes, `${width}`).toBeLessThanOrEqual(m.results.bottom);
    expect(m.last, `${width}`).toBeLessThanOrEqual(m.results.bottom);
    expect(m.over, `${width}`).toBeLessThanOrEqual(0);
    // The map's labels are inside it: the stops' and the legs' among them.
    expect(m.labels.length).toBeGreaterThanOrEqual(3 + 2);
    for (const l of m.labels) expect(l.left >= m.map.left && l.top >= m.map.top && l.right <= m.map.right && l.bottom <= m.map.bottom).toBe(true);
    // A whole plot fits below, and neither the map nor the results move when that is scrolled.
    expect(m.scroll.top).toBeGreaterThanOrEqual(Math.max(m.map.bottom, m.results.bottom) - 0.5);
    expect(m.scroll.height).toBeGreaterThanOrEqual(m.plot.height);
    await scrollTo(1e6);
    const end = await at();
    expect(end.top).toBeGreaterThan(300);
    expect([end.map, end.results]).toEqual([m.map, m.results]);
    await scrollTo(0);
  }
  await size(1387);
  await page.screenshot({ path: `${SHOTS}/4i-chain-beside.png` });
  // Held in a drag: the numbers are the ones of the dates shown, frame by frame, and nothing around them moves.
  const cv = page.locator('.pl-plot[data-plot="leg-1"] .pl-canvas');
  await cv.evaluate((e) => e.scrollIntoView({ block: 'center' }));
  const still = async () => { const { map, results, heads, top } = await at(); return { map, results, heads, top }; };
  const was = await still();
  const b = (await cv.boundingBox())!;
  const [x, y] = (await cv.getAttribute('data-dot'))!.split(',').map(Number);
  // (The whole chain in the table, m/s, is the line under the plots, km/s.)
  const total = pl.locator('.pl-burns .pl-total td').nth(1);
  const mps = (s: string | null) => Number(s!.replace(/[^\d.]/g, ''));
  const dates = () => pl.locator('.pl-stop .ui-time input').evaluateAll((es) => es.map((e) => (e as HTMLInputElement).value));
  // Read in one instant, and as a frame paints it: the date fields follow each step of a move at once and the tables in
  // the next frame, so in between they differ. (A ResizeObserver is called after a frame's callbacks, before it is painted.)
  const now = () => pl.evaluate((root) => new Promise<{ total: string | null; sum: string | null; dates: string[]; legs: (string | null)[] }>((done) => {
    const frame = new ResizeObserver(() => {
      frame.disconnect();
      done({
        total: root.querySelectorAll('.pl-burns .pl-total td')[1].textContent,
        sum: root.querySelector('.pl-chain-sum .cost')!.textContent,
        dates: [...root.querySelectorAll<HTMLInputElement>('.pl-stop .ui-time input')].map((e) => e.value),
        legs: [...root.querySelectorAll('.pl-legs tr[data-leg] td:nth-child(3)')].map((e) => e.textContent),
      });
    });
    frame.observe(root);
  }));
  await page.mouse.move(b.x + x, b.y + y);
  await page.mouse.down();
  let before = await total.textContent();
  for (const [dx, dy] of [[14, -10], [28, -20], [-20, 12]]) {
    await page.mouse.move(b.x + x + dx, b.y + y + dy, { steps: 3 });
    await expect.poll(() => total.textContent()).not.toBe(before);
    const { total: shown, sum, dates: d, legs } = await now();
    before = shown;
    expect(legs).toEqual([`${d[0]} → ${d[1]}`, `${d[1]} → ${d[2]}`]);
    expect(Math.abs(mps(sum) * 1e3 - mps(shown))).toBeLessThan(7);
    expect(await still()).toEqual(was);
  }
  // The window made narrow and wide again meanwhile: the drag goes on.
  await size(900);
  expect((await at()).pinned).toBe(false);
  await size(1387);
  const held = await dates();
  await page.mouse.move(b.x + x + 30, b.y + y - 24, { steps: 3 });
  await expect.poll(dates).not.toEqual(held);
  await page.mouse.up();
  // Across the width: the same element, its fold open and with the focus, and the plot in view stays there.
  const notes = pl.locator('.pl-chain-result summary');
  await notes.click();
  await notes.focus();
  await pl.locator('.pl-chain-result').evaluate((e) => { (window as any).__results = e; });
  await scrollTo(250);
  const plotTop = (await at()).plot.top;
  for (const [width, pinned] of [[960, false], [460, false], [1387, true]] as const) {
    await size(width);
    const m = await at();
    expect([m.pinned, m.count], `${width}`).toEqual([pinned, 1]);
    expect(await page.evaluate(() => (window as any).__results === document.querySelector('.pl-chain-result'))).toBe(true);
    await expect(notes).toBeFocused();
    await expect(pl.locator('.pl-chain-result details')).toHaveAttribute('open', '');
    // (Text above it wraps differently: a line or two.)
    expect(Math.abs(m.plot.top - plotTop), `${width}`).toBeLessThan(60);
    if (pinned) continue;
    // Stacked: the map across the top, the results after the last leg, and nothing wider than the window.
    expect(Math.abs(m.map.width - m.tab.width)).toBeLessThan(1);
    expect(m.over, `${width}`).toBeLessThanOrEqual(0);
    expect(m.results.top).toBeGreaterThanOrEqual(await pl.locator('.pl-legplots').evaluate((e) => e.getBoundingClientRect().bottom));
  }
  expect(errors).toEqual([]);
});

test('flyby chain: drag a stop or use the arrow keys to reorder; Escape cancels; one Undo step', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await fresh(page);
  await toolButton(page, 'planner').click();
  const pl = page.locator('.planner');
  await pl.getByRole('tab', { name: 'Flyby chain' }).click();
  await pl.getByRole('button', { name: 'Add Jupiter to the end of the chain' }).click();
  const state = () => pl.locator('.pl-stop').evaluateAll((cards) => cards.map((c) => `${c.querySelector('.pl-grip')!.textContent!.replace('⠿', '')} ${c.querySelector('select')!.value} ${c.querySelector('input')!.value}`));
  const tofs = (s: string[]) => s.slice(1).map((x, i) => (Date.parse(x.slice(-10)) - Date.parse(s[i].slice(-10))) / 86400e3);
  const grip = (i: number) => pl.locator('.pl-grip').nth(i);
  const undo = pl.getByRole('button', { name: 'Undo the last change to the chain' });
  /** Take stop `from`'s grip and move it over card `to`, without letting go. */
  const carry = async (from: number, to: number) => {
    const a = (await grip(from).boundingBox())!;
    const b = (await pl.locator('.pl-stop').nth(to).boundingBox())!;
    await page.mouse.move(a.x + 10, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 6 });
  };
  /** The line where the stop would land (a pseudo-element, of the card or of its row), and what is around it, in px down the page. */
  const landing = (to: number) => pl.locator('.pl-stop').nth(to).evaluate((card) => {
    const lines = [card, ...card.children].flatMap((e) => {
      const s = getComputedStyle(e, '::after');
      if (s.content !== '""' || s.position !== 'absolute') return [];
      const top = e.getBoundingClientRect().top + e.clientTop + parseFloat(s.top);
      return [{ top, bottom: top + parseFloat(s.height) }];
    });
    const { top, bottom } = card.querySelector('.pl-stop-row')!.getBoundingClientRect();
    return { lines, row: { top, bottom }, arrival: card.querySelector('.pl-capture-row select')?.getBoundingClientRect().top ?? null };
  });
  /** With a stop held over the last one, the line is under that stop's row and over the choice of arrival. */
  const landsLast = async (shot: string) => {
    await carry(1, 3);
    await expect(pl.locator('.pl-stop').nth(3)).toHaveAttribute('data-drop', 'below');
    const { lines, row, arrival } = await landing(3);
    await page.screenshot({ path: `${SHOTS}/${shot}.png` });
    expect(lines).toHaveLength(1);
    expect(lines[0].bottom - lines[0].top).toBeCloseTo(3, 1);
    expect(lines[0].top).toBeGreaterThanOrEqual(row.bottom - 0.5);
    expect(lines[0].bottom).toBeLessThanOrEqual(arrival! + 0.5);
    await page.keyboard.press('Escape');
    await page.mouse.up();
  };
  const first = await state();
  expect(first.map((x) => x.slice(0, -11))).toEqual(['1. Depart earth', '2. Flyby venus', '3. Flyby earth', '4. Arrive jupiter']);
  await landsLast('4g-chain-reorder-last');
  // Between two rows it is in the gap before the one it is dropped on, or after it, by the way it goes.
  for (const [from, to, edge] of [[3, 1, 'above'], [0, 1, 'below']] as const) {
    await carry(from, to);
    await expect(pl.locator('.pl-stop').nth(to)).toHaveAttribute('data-drop', edge);
    const { lines: [line], row } = await landing(to);
    expect(edge === 'above' ? line.top - row.top : line.bottom - row.bottom).toBeCloseTo(edge === 'above' ? -3 : 3, 1);
    await page.keyboard.press('Escape');
    await page.mouse.up();
  }
  expect(await state()).toEqual(first);
  // Escape in mid-drag puts it back, and does not close the planner.
  await carry(3, 1);
  await expect(pl.locator('.pl-stop').nth(1)).toHaveAttribute('data-drop', 'above');
  await page.screenshot({ path: `${SHOTS}/4g-chain-reorder.png` });
  await page.keyboard.press('Escape');
  await expect(pl.locator('.pl-stop[data-drop], .pl-stop.dragging')).toHaveCount(0);
  await page.mouse.up();
  await expect(pl).toBeVisible();
  expect(await state()).toEqual(first);
  // Dropped where it was, or away from the cards: nothing changes, and there is still only the added stop to undo.
  await carry(2, 2);
  await page.mouse.up();
  await carry(2, 1);
  await page.mouse.move(1000, 700, { steps: 3 });
  await expect(pl.locator('.pl-stop[data-drop]')).toHaveCount(0);
  await page.mouse.up();
  expect(await state()).toEqual(first);
  // Jupiter dropped on stop 2: Earth → Jupiter → Venus → Earth. The launch date and Venus → Earth's flight time stay.
  await carry(3, 1);
  await page.mouse.up();
  const second = await state();
  expect(second.map((x) => x.slice(0, -11))).toEqual(['1. Depart earth', '2. Flyby jupiter', '3. Flyby venus', '4. Arrive earth']);
  expect(second[0]).toBe(first[0]);
  expect(tofs(second)[2]).toBe(tofs(first)[1]);
  await expect(pl.locator('.pl-chain-status')).toHaveText('Jupiter is now stop 2 of 4.');
  await undo.click();
  expect(await state()).toEqual(first);
  // Keyboard: the stop moves a place per press and the grip keeps the focus, so it can go on.
  await grip(0).focus();
  await page.keyboard.press('ArrowRight');
  await expect(grip(1)).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(grip(2)).toBeFocused();
  expect((await state()).map((x) => x.slice(0, -11))).toEqual(['1. Depart venus', '2. Flyby earth', '3. Flyby earth', '4. Arrive jupiter']);
  for (let i = 0; i < 2; i++) if (JSON.stringify(await state()) !== JSON.stringify(first)) await undo.click();
  expect(await state()).toEqual(first);
  // With a capture's fields under the last row as well.
  await pl.locator('select[title="At the last stop"]').selectOption('ellipse');
  await expect(pl.locator('.pl-capture-fields')).toBeVisible();
  await landsLast('4g-chain-reorder-last-capture');
  // The last stop itself, carried up and held where it is.
  await carry(3, 1);
  await page.screenshot({ path: `${SHOTS}/4g-chain-reorder-last-up.png` });
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await carry(3, 3);
  await expect(pl.locator('.pl-stop.dragging')).toHaveCount(1);
  await expect(pl.locator('.pl-stop[data-drop]')).toHaveCount(0);
  await page.screenshot({ path: `${SHOTS}/4g-chain-reorder-stays.png` });
  await page.keyboard.press('Escape');
  await page.mouse.up();
  for (let i = 0; i < 2; i++) await undo.click();
  await expect(undo).toBeDisabled();
  await expect(pl.locator('.pl-stop')).toHaveCount(3);
  expect(errors).toEqual([]);
});

test('flyby chain: square plots, one stop and one leg per row and no body name cut off at every width', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1000 });
  await fresh(page);
  await closeWindow(page, 'burn'); // the planner opens at the left edge, with room for the widest
  await openWindow(page, 'planner');
  const pl = page.locator('.planner');
  await pl.getByRole('tab', { name: 'Flyby chain' }).click();
  // Many stops, inner planets only: an outer one has the page load decades of planet positions.
  for (const b of ['Mercury', 'Venus', 'Earth', 'Mars', 'Earth']) await pl.getByRole('button', { name: `Add ${b} to the end of the chain` }).click();
  await expect(pl.locator('.pl-legplots .pl-canvas')).toHaveCount(7);
  // The planner is a window: its own width is what the layout goes by, down to its smallest.
  for (const width of [340, 460, 700, 1000, 1500]) {
    // Sizes are layout alone: no need to wait for the plots to be drawn.
    const e = (await pl.locator('.fw-rz.e').boundingBox())!;
    const left = (await pl.boundingBox())!.x;
    await page.mouse.move(e.x + 3, e.y + 100);
    await page.mouse.down();
    await page.mouse.move(e.x + 3 + left + width - (e.x + e.width), e.y + 100, { steps: 3 });
    await page.mouse.up();
    expect(Math.abs((await pl.boundingBox())!.width - width)).toBeLessThan(4);
    const m = await pl.evaluate((root) => ({
      // The plotting area is the box inside the axis labels' padding.
      plots: [...root.querySelectorAll('.pl-legplots .pl-plot')].map((b) => { const s = getComputedStyle(b); return [parseFloat(s.width), parseFloat(s.height)]; }),
      // A picker's own best width fits its longest name.
      pickers: [...root.querySelectorAll<HTMLSelectElement>('.pl-stop-row select')].map((e) => {
        const c = e.cloneNode(true) as HTMLSelectElement;
        c.style.width = 'max-content';
        c.style.position = 'absolute';
        e.after(c);
        const need = c.getBoundingClientRect().width;
        c.remove();
        return e.getBoundingClientRect().width - need;
      }),
      stops: [...root.querySelectorAll('.pl-stop')].map((c) => { const { left, right, top, bottom } = c.getBoundingClientRect(); return { left, right, top, bottom }; }),
      legs: [...root.querySelectorAll('.pl-legplot-card')].map((c) => { const { left, top, bottom } = c.getBoundingClientRect(); return { left, top, bottom }; }),
      // Of each leg with two: the plot, and the passes at its start and its end.
      passes: [...root.querySelectorAll('.pl-legplot-card')].map((c) => [c.querySelector('.pl-plot')!, ...c.querySelectorAll('.pl-pass-pic')].map((e) => { const { left, right, top, bottom } = e.getBoundingClientRect(); return { left, right, top, bottom }; })).filter((r) => r.length === 3),
      map: root.querySelector('.pl-map')!.getBoundingClientRect().height / root.querySelector('.pl-chain')!.getBoundingClientRect().height,
      // Where each row's picker and date start.
      columns: ['.pl-stop-row select', '.pl-stop-date'].map((q) => new Set([...root.querySelectorAll(q)].map((c) => Math.round(c.getBoundingClientRect().left))).size),
      spill: [...root.querySelectorAll<HTMLElement>('.pl-stop, .pl-legplot-card')].filter((c) => c.scrollWidth > c.offsetWidth).length,
    }));
    expect([m.plots.length, m.pickers.length]).toEqual([7, 8]);
    for (const [w, h] of m.plots) {
      expect(Math.abs(w - h)).toBeLessThan(0.1);
      // (At the default width it makes room for the passes beside it.)
      expect(w).toBeGreaterThan(width < 460 ? 235 : width < 700 ? 200 : 300);
      expect(w).toBeLessThan(430);
    }
    expect(Math.min(...m.pickers)).toBeGreaterThanOrEqual(0);
    // The stops go down the window, never across it, and stay compact.
    for (const [i, s] of m.stops.entries()) {
      expect(s.left, `${width} px wide, stop ${i + 1}`).toBe(m.stops[0].left);
      expect(s.right - s.left).toBeLessThanOrEqual(460);
      if (i > 0) expect(s.top, `${width} px wide, stop ${i + 1}`).toBeGreaterThanOrEqual(m.stops[i - 1].bottom);
    }
    // So do the legs, with their passes beside the plot, or below it in the narrowest window.
    expect(m.legs.length).toBe(7);
    for (const [i, c] of m.legs.entries()) {
      expect(c.left, `${width} px wide, leg ${i + 1}`).toBe(m.legs[0].left);
      if (i > 0) expect(c.top, `${width} px wide, leg ${i + 1}`).toBeGreaterThanOrEqual(m.legs[i - 1].bottom);
    }
    expect(m.passes.length).toBe(5);
    for (const [plot, ...passes] of m.passes) for (const p of passes) {
      if (width >= 460) expect(p.left, `${width} px wide`).toBeGreaterThanOrEqual(plot.right);
      else expect(p.top, `${width} px wide`).toBeGreaterThanOrEqual(plot.bottom);
    }
    expect(m.map).toBeGreaterThan(0.3);
    expect(m.map).toBeLessThan(0.42);
    // (The narrowest layout puts the date on a line of its own, against the right edge.)
    if (width >= 460) expect(m.columns, `${width} px wide`).toEqual([1, 1]);
    expect(m.spill, `${width} px wide`).toBe(0);
    if ([340, 460, 1000, 1500].includes(width)) await page.screenshot({ path: `${SHOTS}/4-chain-${width}.png` });
  }
  expect(errors).toEqual([]);
});

test('flyby chain: Earth → Venus → Earth → Earth with a resonant return and a multi-revolution leg', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await fresh(page);
  await toolButton(page, 'planner').click();
  const pl = page.locator('.planner');
  await pl.getByRole('tab', { name: 'Flyby chain' }).click();
  await hohmannDates(pl);
  // Earth → Venus → Earth, then Earth again: leg 3 goes from Earth back to Earth.
  await pl.getByRole('button', { name: 'Add Earth to the end of the chain' }).click();
  await expect(pl.locator('.pl-stop')).toHaveCount(4);
  // Resonant return is offered for the Earth → Earth leg only.
  await expect(pl.locator('select[title="Leg 1 way round"] option[value="resonant"]')).toHaveCount(0);
  await pl.locator('select[title="Leg 3 way round"]').selectOption('resonant');
  await pl.locator('select[title="Leg 3 resonance"]').selectOption('1:1');
  // The return date is set by the resonance: no plot or date for that leg, only its own panel.
  await expect(pl.locator('input[aria-label="Stop 4 date"]')).toBeDisabled();
  await expect(pl.locator('.pl-legplots .pl-canvas')).toHaveCount(2);
  await expect(pl.locator('.pl-legplot-card[data-kind="resonant"][data-leg="3"]')).toContainText('No plot');
  await unfold(pl, 'Budget, colors and search');
  await pl.getByRole('button', { name: 'Check these dates' }).click();
  await expect(pl.locator('.pl-legs tr[data-leg="3"]')).toContainText('1:1 resonant return', { timeout: 60_000 });
  // Its numbers, a row of their own, wrap inside the table of the legs: beside the map, where the burns are next to it, and stacked.
  const style = await pl.getAttribute('style');
  for (const width of [1387, 1310, 1000, 984, 960]) {
    await pl.evaluate((e, w) => { Object.assign(e.style, { left: '8px', top: '8px', width: `${w}px`, height: '865px' }); }, width);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const m = await pl.evaluate((root) => {
      const box = (e: Element | Range) => { const { left, top, right, bottom } = e.getBoundingClientRect(); return { left, top, right, bottom }; };
      const text = document.createRange();
      text.selectNodeContents(root.querySelector('.pl-return small')!);
      return { text: box(text), legs: box(root.querySelector('.pl-legs')!), burns: box(root.querySelector('.pl-burns')!) };
    });
    expect(m.text.right, `${width}`).toBeLessThanOrEqual(m.legs.right + 0.5);
    expect(m.text.bottom, `${width}`).toBeLessThanOrEqual(m.legs.bottom + 0.5);
    expect(m.text.right <= m.burns.left || m.text.bottom <= m.burns.top, `${width}`).toBe(true);
  }
  await pl.evaluate((e, was) => e.setAttribute('style', was ?? ''), style);
  await expect(pl.locator('svg.pl-chain-map path.pl-leg[data-kind="resonant"]')).toHaveCount(1);
  // The Earth flyby that feeds the return has a close-up with a verdict and names the resonant orbit.
  const card = pl.locator('.pl-legplot-card[data-leg="3"] .pl-flyby-card[data-body="earth"]');
  await expect(card.locator('.pl-verdict')).not.toBeEmpty();
  await unfold(card, 'Numbers');
  await expect(card.locator('.pl-card-res')).toBeVisible();
  await expect(card).toContainText('1:1 resonant orbit');
  await expect(pl.locator('.pl-legplot-card[data-leg="2"] .pl-flyby-card[data-body="earth"]')).toContainText('1:1 resonant orbit');
  await expect(card).toHaveAttribute('data-verdict', /ok|powered|low|surface/);
  await pl.locator('svg.pl-chain-map').scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/4c-chain-resonant.png` });
  // Crank: dragging the slider changes the resonant orbit on the map.
  const before = await pl.locator('svg.pl-chain-map path.pl-leg[data-kind="resonant"]').getAttribute('d');
  const crank = pl.locator('input[title="Leg 3 crank angle"]');
  await crank.scrollIntoViewIfNeeded();
  const box = (await crank.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  const pass = () => card.locator('polyline').getAttribute('points');
  const wasPass = await pass();
  await page.mouse.move(box.x + box.width * 0.75, box.y + box.height / 2, { steps: 6 });
  // The pass that sends it there changes with it, while the slider is still held.
  await expect.poll(pass).not.toBe(wasPass);
  await page.mouse.up();
  await expect.poll(() => pl.locator('svg.pl-chain-map path.pl-leg[data-kind="resonant"]').getAttribute('d'), { timeout: 30_000 }).not.toBe(before);
  // Half-period return: lands on the far side.
  await pl.locator('select[title="Leg 3 resonance"]').selectOption('half');
  await expect(pl.locator('.pl-legs tr[data-leg="3"]')).toContainText(/Half-period return|cannot reach/, { timeout: 60_000 });
  await pl.locator('svg.pl-chain-map').scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/4d-chain-half.png` });
  // A generic return with one full revolution: Earth → Earth over about 2.4 years as a 1-rev Lambert leg.
  await pl.locator('select[title="Leg 3 way round"]').selectOption('auto');
  await expect(pl.locator('input[aria-label="Stop 4 date"]')).toBeEnabled();
  await setDay(pl, 'Stop 4 date', '2029-06-01');
  await pl.locator('select[title="Leg 3 revolutions"]').selectOption('1');
  await expect(pl.locator('select[title="Leg 3 branch"]')).toHaveValue('best');
  await expect(pl.locator('.pl-legs tr[data-leg="3"]')).toContainText(/1 rev \+ \d+° .*(left|right) branch/, { timeout: 60_000 });
  await expect(pl.locator('svg.pl-chain-map path.pl-leg[data-kind="multirev"]')).toHaveCount(1);
  // A leg with revolutions has a plot again.
  await expect(pl.locator('.pl-legplots .pl-canvas')).toHaveCount(3);
  await plotsReady(pl);
  // Resonant again, with Mars after it: moving the flyby after the return moves the return as a block and stretches leg 2.
  await pl.locator('select[title="Leg 3 way round"]').selectOption('resonant');
  await pl.getByRole('button', { name: 'Add Mars to the end of the chain' }).click();
  await expect(pl.locator('.pl-legplots .pl-canvas')).toHaveCount(3);
  await plotsReady(pl);
  const dates = () => Promise.all([1, 2, 3, 4, 5].map(async (i) => Date.parse(await pl.locator(`input[aria-label="Stop ${i} date"]`).inputValue()) / 86400e3));
  const was = await dates();
  await dragDot(page, 4, 40, 0);
  const now = await dates();
  expect(now.slice(0, 2)).toEqual(was.slice(0, 2));
  expect(now[2]).toBeGreaterThan(was[2]);
  expect(Math.abs(now[3] - now[2] - (was[3] - was[2]))).toBeLessThanOrEqual(1);
  expect(Math.abs(now[4] - now[3] - (was[4] - was[3]))).toBeLessThanOrEqual(1);
  await pl.locator('svg.pl-chain-map').scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/4e-chain-multirev.png` });
  // Phone width: the resonant leg's controls wrap and stay inside the screen. Off: mobile support dropped.
  if (MOBILE) {
  await pl.locator('select[title="Leg 3 way round"]').selectOption('resonant');
  await page.setViewportSize({ width: 360, height: 780 });
  const crankPhone = pl.locator('input[title="Leg 3 crank angle"]');
  await crankPhone.scrollIntoViewIfNeeded();
  const cb = (await crankPhone.boundingBox())!;
  expect(cb.x).toBeGreaterThanOrEqual(0);
  expect(cb.x + cb.width).toBeLessThanOrEqual(360);
  await page.screenshot({ path: `${SHOTS}/4f-chain-resonant-phone.png` });
  }
  expect(errors).toEqual([]);
});

/** The Flyby chain tab with Earth → Venus → Mercury, a passable Venus flyby, and the map of where it can go. */
async function whereNext(page: Page): Promise<Locator> {
  await page.setViewportSize({ width: 1440, height: 950 });
  await fresh(page);
  await toolButton(page, 'planner').click();
  const pl = page.locator('.planner');
  await pl.getByRole('tab', { name: 'Flyby chain' }).click();
  await pl.locator('select[title="Stop 3 body"]').selectOption('mercury');
  await setDay(pl, 'Stop 1 date', '2026-11-05');
  await setDay(pl, 'Stop 2 date', '2027-04-19');
  await setDay(pl, 'Stop 3 date', '2027-08-29');
  await plotsReady(pl);
  return pl;
}

/** The views over the map's place at the top left, in the order of their tabs. */
const VIEWS = ['Chain', 'Routes', 'Tisserand Graph'] as const;
type View = typeof VIEWS[number];

test('flyby chain: the map, the routes and the Tisserand Graph are tabs in one place, always in view, and only the tabs open them', async ({ page }) => {
  const pl = await whereNext(page);
  const roots: Record<View, string> = { Chain: '.pl-map', Routes: '.pl-routes', 'Tisserand Graph': '.pl-where' };
  /** This view is shown, alone, and its tab is the one picked and the one Tab stops at. */
  const shown = async (view: View) => {
    for (const name of VIEWS) {
      await expect(pl.locator(roots[name])).toBeVisible({ visible: name === view });
      await expect(viewTab(pl, name)).toHaveAttribute('aria-selected', String(name === view));
      await expect(viewTab(pl, name)).toHaveAttribute('tabindex', name === view ? '0' : '-1');
    }
    await expect(pl.getByRole('tabpanel', { name: view, exact: true })).toBeVisible();
  };
  await shown('Chain');
  // From each to each other, by its tab.
  for (const view of ['Routes', 'Tisserand Graph', 'Chain', 'Tisserand Graph', 'Routes', 'Chain'] as const) {
    await viewTab(pl, view).click();
    await shown(view);
  }
  // By the keyboard: the arrows go around, Home and End to the ends.
  await viewTab(pl, 'Chain').focus();
  for (const [key, view] of [['ArrowRight', 'Routes'], ['ArrowRight', 'Tisserand Graph'], ['ArrowRight', 'Chain'], ['ArrowLeft', 'Tisserand Graph'], ['Home', 'Chain'], ['End', 'Tisserand Graph'], ['Home', 'Chain']] as const) {
    await page.keyboard.press(key);
    await expect(viewTab(pl, view)).toBeFocused();
    await shown(view);
  }
  // Nothing else opens them: before the planets is only what they are for.
  await expect(pl.locator('.pl-chips')).toHaveCount(1);
  await expect(pl.locator('.pl-chips > :first-child')).toHaveText('Add a stop:');
  expect(errors).toEqual([]);
});

// (Two sizes a test: all six with the tabs' own took 1.5 to 2.1 min on CI's runners in WebKit, and over the 3 min limit on a slow one.)
for (const sizes of [[[1310, 865], [984, 865]], [[984, 620], [460, 740]], [[340, 740], [340, 300]]]) test(`flyby chain: the tabs of the map, the routes and the Tisserand Graph stay where they are, whole and on one line, in wider fonts too (${sizes.map((s) => s.join(' × ')).join(', ')})`, async ({ page }) => {
  const pl = await whereNext(page);
  for (const [width, height] of sizes) {
    await pl.evaluate((e, [w, h]) => { Object.assign(e.style, { left: '8px', top: '40px', width: `${w}px`, height: `${h}px` }); }, [width, height]);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    // "Add a stop:" begins the line its planets are on.
    const line = await pl.locator('.pl-chips[role="group"]').evaluate((g) => [...g.children].slice(0, 2).map((e) => { const r = e.getBoundingClientRect(); return (r.top + r.bottom) / 2; }));
    expect(Math.abs(line[0] - line[1]), `${width}`).toBeLessThan(2);
    for (const css of ['letter-spacing: 0', 'letter-spacing: 0.7px', 'font-family: Verdana, "DejaVu Sans"']) {
      const style = await page.addStyleTag({ content: `.pl-view-tabs * { ${css} !important; }` });
      const seen = new Set<string>();
      for (const view of VIEWS) {
        await viewTab(pl, view).click();
        const tabs = await pl.locator('.pl-view-tabs').evaluate((bar) => {
          const box = bar.getBoundingClientRect();
          return { at: [box.left, box.top, box.width, box.height].map(Math.round).join(), cut: [...bar.children].filter((b) => b.scrollWidth > b.clientWidth || b.getBoundingClientRect().right > box.right + 0.5).map((b) => b.textContent) };
        });
        expect(tabs.cut, `${width} × ${height}, ${css}`).toEqual([]);
        seen.add(tabs.at);
        if (css === 'letter-spacing: 0') await page.screenshot({ path: `${SHOTS}/4o-view-${width}x${height}-${VIEWS.indexOf(view)}.png` });
      }
      expect([...seen], `${width} × ${height}, ${css}`).toHaveLength(1);
      expect(Number([...seen][0].split(',')[3])).toBeLessThan(30);
      await style.evaluate((e) => (e as HTMLElement).remove());
    }
  }
  expect(errors).toEqual([]);
});

test('flyby chain: the Tisserand Graph enlarged has its controls on the line of the tabs, clear of them at any size and in wider fonts', async ({ page }) => {
  const pl = await whereNext(page);
  await viewTab(pl, 'Tisserand Graph').click();
  await pl.getByRole('button', { name: /^Enlarge/ }).click();
  for (const [width, height] of [[1310, 865], [984, 620], [720, 740], [460, 740], [340, 740], [340, 300]]) {
    await pl.evaluate((e, [w, h]) => { Object.assign(e.style, { left: '8px', top: '40px', width: `${w}px`, height: `${h}px` }); }, [width, height]);
    for (const css of ['letter-spacing: 0', 'letter-spacing: 0.7px', 'font-family: Verdana, "DejaVu Sans"']) {
      const style = await page.addStyleTag({ content: `.pl-views :not(svg, svg *) { ${css} !important; }` });
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const seen = await pl.locator('.pl-views').evaluate((root) => {
        const box = (e: Element) => e.getBoundingClientRect();
        const main = root.closest('.pl-chain-main')!;
        const wrong: string[] = [];
        const meet = (a: DOMRect, b: DOMRect) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5;
        const tabs = [...root.querySelectorAll('.pl-view-tabs > button')], head = [...root.querySelectorAll('.pl-where-head > *, .pl-where-head select')];
        // As opened, and scrolled a little: they go together.
        for (const top of [0, 20]) {
          main.scrollTop = top;
          for (const t of tabs) {
            if (t.scrollWidth > t.clientWidth || box(t).right > box(t.parentElement!).right + 0.5) wrong.push(`${t.textContent} is cut off`);
            for (const e of head) if (meet(box(t), box(e))) wrong.push(`${t.textContent} meets ${e.textContent}`);
            const r = box(t);
            if (top === 0 && document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2)?.closest('button') !== t) wrong.push(`${t.textContent} is covered`);
          }
          for (const e of head) if (box(e).right > box(root).right + 0.5) wrong.push(`${e.textContent} leaves the view`);
        }
        main.scrollTop = 0;
        return { wrong, head: box(root.querySelector('.pl-where-pic')!).top - box(root).top };
      });
      expect(seen.wrong, `${width} × ${height}, ${css}`).toEqual([]);
      if (width >= 720) expect(seen.head, `${width} × ${height}, ${css}`).toBeLessThan(32);
      if (css === 'letter-spacing: 0') await page.screenshot({ path: `${SHOTS}/4o-big-${width}x${height}.png` });
      await style.evaluate((e) => (e as HTMLElement).remove());
    }
  }
});

test('flyby chain: the Tisserand Graph takes the map\'s place, reads out the next orbit, and adds a pass that Undo takes back', async ({ page }) => {
  const pl = await whereNext(page);
  // The arrival's burn counts, so a search for dates has a reason to arrive slowly.
  await pl.locator('select[title="At the last stop"]').selectOption('circular');
  await pl.evaluate((e) => { Object.assign(e.style, { left: '8px', top: '40px', width: '1310px', height: '865px' }); });
  await expect(pl.locator('.pl-chain.beside')).toHaveCount(1);
  const box = (q: string) => pl.locator(q).evaluate((e) => { const { left, top, width } = e.getBoundingClientRect(); return [left, top, width].map(Math.round); });
  const results = await box('.pl-chain-result');
  await expect(pl.locator('.pl-where')).toBeHidden();
  await viewTab(pl, 'Tisserand Graph').click();
  await expect(pl.locator('svg.pl-chain-map')).toBeHidden();
  // The results stay where they are, and as wide.
  expect(await box('.pl-chain-result')).toEqual(results);
  const text = pl.locator('.pl-where-text .pl-room > :last-child');
  await expect(text).toContainText('Thick line: one pass of Venus');
  await expect(pl.locator('.pl-where-text')).toContainText('Estimates');
  await expect(pl.locator('.pl-map-leg')).toHaveCount(2);
  // A return out of reach of one pass is not a click away.
  const mark = (ratio: string) => pl.locator(`.pl-mark[data-ratio="${ratio}"]`);
  const point = async (ratio: string) => {
    const at = await middleOf(pl, `.pl-mark[data-ratio="${ratio}"]`);
    await page.mouse.move(...at);
    return () => page.mouse.click(...at);
  };
  await expect(mark('2:3')).toHaveAttribute('data-passes', '2');
  const far = await point('2:3');
  await expect(text).toContainText('Takes 2 passes of Venus');
  await far();
  await expect(pl.locator('.pl-stop')).toHaveCount(3);
  await expect(mark('3:4')).toHaveAttribute('data-passes', '1');
  const add = await point('3:4');
  await expect(text).toContainText('3:4, back at Venus after 674 days');
  await expect(text).toContainText(/One pass at [\d,]+ km alt\. Click to add it/);
  await add();
  await expect(pl.locator('.pl-stop')).toHaveCount(4);
  await expect(pl.locator('select[title="Leg 2 resonance"]')).toHaveValue('3:4');
  await expect(pl.locator('select[title="Pass to look at"]')).toHaveValue('2');
  await expect(pl.locator('.pl-legs tr[data-leg="2"]')).toContainText('3:4 resonant return');
  // Its dates are looked for at once, and with those the pass pays: the arrival was at 9.7 km/s.
  await searched(pl);
  await expect(pl.locator('.pl-chain-status')).toContainText('Added another pass of Venus as stop 3, 3:4');
  await expect(pl.locator('.pl-chain-sum')).toHaveText(/^Whole chain/);
  await plotsReady(pl);
  await expect(pl.locator('.pl-map-leg')).toHaveCount(3);
  expect(Number(/arrival v∞ ([\d.]+)/.exec((await pl.locator('.pl-ends').textContent())!)![1])).toBeLessThan(8);
  await page.screenshot({ path: `${SHOTS}/4j-chain-where.png` });
  // Searched again from what was found, it finds nothing worse.
  const cost = async () => Number(/([\d.]+) km\/s/.exec((await pl.locator('.pl-chain-sum').textContent())!)![1]);
  const once = await cost();
  await pl.getByRole('button', { name: /^Search dates/ }).click();
  await searched(pl);
  await expect.poll(cost).toBeLessThanOrEqual(once);
  await pl.getByRole('button', { name: /^Undo/ }).click();
  await expect(pl.locator('.pl-stop')).toHaveCount(4);
  await plotsReady(pl);
  // The pass and its dates are one step. Keys before the map has the chain that Undo brought back do nothing: they were for a stop of the other chain.
  await pl.evaluate((root) => {
    root.querySelector<HTMLElement>('button[title="Undo the last change to the chain"]')!.click();
    for (const init of [{ key: 'ArrowLeft', shiftKey: true }, { key: 'Enter' }]) root.querySelector('.pl-where-pic')!.dispatchEvent(new KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true }));
  });
  await plotsReady(pl);
  await expect(pl.locator('.pl-map-leg')).toHaveCount(2);
  await expect(pl.locator('.pl-stop')).toHaveCount(3);
  await expect(pl.locator('input[aria-label="Stop 3 date"]')).toHaveValue('2027-08-29');
  // From the keyboard: along the line by degrees, to the next return with Shift, and Enter adds it.
  const line = pl.getByRole('slider', { name: /^Orbit after the pass/ });
  await line.focus();
  const deg = async () => Number(await line.getAttribute('aria-valuenow'));
  const from = await deg();
  await page.keyboard.press('ArrowLeft');
  expect(await deg()).toBe(from + 1);
  await page.keyboard.press('Shift+ArrowLeft');
  await expect(text).toContainText(/\d:\d, back at Venus/);
  await page.keyboard.press('Enter');
  await expect(pl.locator('.pl-stop')).toHaveCount(4);
  // And back to the top-down map.
  await viewTab(pl, 'Chain').click();
  await expect(pl.locator('.pl-where')).toBeHidden();
  await expect(pl.locator('svg.pl-chain-map path.pl-leg')).toHaveCount(3);
  expect(errors).toEqual([]);
});

test('flyby chain: the Tisserand Graph enlarged scrolls away to the stops, the plots and the results, and small again all is as it was', async ({ page }) => {
  const pl = await whereNext(page);
  await viewTab(pl, 'Tisserand Graph').click();
  const main = pl.locator('.pl-chain-main'), body = pl.locator('.pl-chain .pl-scroll'), strip = pl.locator('.pl-strip'), pic = pl.locator('.pl-where-pic');
  const [stops, results, plot, foot] = [pl.locator('.pl-stop').first(), pl.locator('.pl-chain-result'), pl.locator('.pl-legplots .pl-canvas').first(), pl.getByRole('button', { name: /^Search dates/ })];
  const box = async (l: Locator) => (await l.boundingBox())!;
  const frames = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  /** Everything's place, in the usual layout. */
  const places = async () => { await frames(); return [await box(strip), await box(pic), await box(stops), await box(results), await box(foot), await body.evaluate((e) => e.scrollTop)]; };
  const wheel = (dy: number) => wheelOver(main, dy);
  // Beside the results, one column, and a very low window.
  for (const [width, height] of [[1310, 865], [460, 740], [460, 420]]) {
    const at = `${width} × ${height}`;
    await pl.evaluate((e, [w, h]) => { Object.assign(e.style, { left: '8px', top: '40px', width: `${w}px`, height: `${h}px` }); }, [width, height]);
    await frames();
    await body.evaluate((e) => { e.scrollTop = 60; });
    const usual = await places();
    await pl.getByRole('button', { name: 'Enlarge', exact: true }).click();
    await frames();
    // Large, from its top, with the first stop under it and the footer where it was.
    const [m, s] = [await box(main), await box(strip)];
    expect(Math.abs(s.y - m.y), at).toBeLessThan(1);
    if (height > 700) {
      expect(s.height, at).toBeGreaterThan(m.height - 60);
      await expect(pl.locator('.pl-stop-row').first(), at).toBeInViewport({ ratio: 1 });
      const row = await box(pl.locator('.pl-stop-row').first());
      expect(row.y + row.height, at).toBeLessThanOrEqual(m.y + m.height + 1);
    }
    expect(await box(foot), at).toEqual(usual[4]);
    await page.screenshot({ path: `${SHOTS}/4q-large-top-${width}x${height}.png` });
    // One thing scrolls: nothing in it does by itself.
    expect(await scrollersIn(main), at).toEqual([]);
    // What is pointed at is right after a scroll, too.
    if (width === 1310) {
      await wheel(80);
      await page.mouse.move(...(await middleOf(pl, '.pl-mark[data-ratio="3:4"]')));
      await expect(pl.locator('.pl-where-text')).toContainText('3:4, back at Venus after 674 days');
    }
    // By the wheel over the map to everything else, which can be used.
    await wheel(m.height - 100);
    await expect(pl.locator('.pl-stop').last(), at).toBeInViewport();
    await expect(pl.getByText('Add a stop:', { exact: true })).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/4q-large-scrolled-${width}x${height}.png` });
    const shown = async (l: Locator) => {
      for (let i = 0; i < 30; i++) {
        const [a, b] = [await box(l), await box(main)];
        if (a.y >= b.y && a.y + Math.min(a.height, 100) <= b.y + b.height) return;
        await wheel(120);
      }
      throw new Error(`${at}: not reached by the wheel`);
    };
    await shown(plot);
    const c = await box(plot), was = await pl.locator('.pl-leg-dates').first().textContent();
    const mid = await main.evaluate((e) => e.scrollTop);
    await page.mouse.click(c.x + c.width * 0.6, c.y + Math.min(80, c.height * 0.4));
    await expect(pl.locator('.pl-leg-dates').first()).not.toHaveText(was!);
    expect(await main.evaluate((e) => e.scrollTop), at).toBe(mid);
    await shown(results);
    await expect(pl.locator('.pl-legs')).toBeVisible();
    await expect(foot).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: `${SHOTS}/4q-large-results-${width}x${height}.png` });
    // The stops and the plots are all made anew by an undo: it stays by the results.
    const low = await main.evaluate((e) => e.scrollTop);
    await pl.getByRole('button', { name: /^Undo/ }).click();
    await plotsReady(pl);
    await frames();
    expect(await main.evaluate((e) => e.scrollTop), at).toBe(low);
    // So it does at the very end while the bar of a search comes and goes, and all is made anew under it.
    await wheel(1e5);
    const end = await main.evaluate((e) => e.scrollTop), [map, tab] = await Promise.all([strip, main].map((l) => l.evaluate((e) => (e as HTMLElement).offsetHeight)));
    await noteScroll(main);
    await page.evaluate(() => (window as any).sendit.planner.onProgress('slow', 0, 1));
    await expect(pl.locator('.pl-chain > .pl-foot .pl-progress')).toBeVisible();
    await frames();
    await page.screenshot({ path: `${SHOTS}/4q-large-bar-${width}x${height}.png` });
    await page.evaluate(() => (window as any).sendit.planner.chainUi.renderStops());
    await frames();
    // (WebKit says late that it scrolled: also when it is back at the same place.)
    await main.evaluate((e) => { e.dispatchEvent(new Event('scroll')); });
    await page.evaluate(() => (window as any).sendit.planner.progress.hide());
    await frames();
    expect(await noted(main), at).toEqual({ tops: [end], maps: [map], tabs: [tab], over: [0], bar: true });
    // Another tab of the planner and back: where it was left.
    const left = await main.evaluate((e) => e.scrollTop);
    await pl.getByRole('tab', { name: 'Transfer' }).click();
    await pl.getByRole('tab', { name: 'Flyby chain' }).click();
    await frames();
    expect(await main.evaluate((e) => e.scrollTop), at).toBe(left);
    // Small again, and by way of another view, all is where it was.
    await wheel(-1e5);
    await viewTab(pl, 'Chain').click();
    await frames();
    expect(await body.evaluate((e) => e.scrollTop), at).toBe(usual[5]);
    await viewTab(pl, 'Tisserand Graph').click();
    await pl.getByRole('button', { name: 'Smaller', exact: true }).click();
    await plotsReady(pl);
    expect(await places(), at).toEqual(usual);
  }
  expect(errors).toEqual([]);
});

test('flyby chain: the Tisserand Graph enlarged takes no room from the routes or the top-down map, and its button says what it is', async ({ page }) => {
  const pl = await whereNext(page);
  await pl.evaluate((e) => { Object.assign(e.style, { left: '8px', top: '40px', width: '1310px', height: '865px' }); });
  await expect(pl.locator('.pl-chain.beside')).toHaveCount(1);
  const rest = [pl.locator('.pl-legs'), pl.locator('.pl-stop').first(), pl.locator('.pl-legplots .pl-canvas').first()];
  /** In the usual layout the results are beside the map, and the stops and the plots under it; enlarged, all are below it. */
  const all = async (usual: boolean) => {
    await expect(pl.locator('.pl-strip > .pl-chain-result')).toHaveCount(usual ? 1 : 0);
    await expect(pl.locator('.pl-strip.big')).toHaveCount(usual ? 0 : 1);
    for (const part of rest) await expect(part).toBeVisible();
    if (usual) await expect(rest[0]).toBeInViewport({ ratio: 1 });
    else for (const part of [rest[0], rest[2]]) await expect(part).not.toBeInViewport();
  };
  const enlarge = pl.getByRole('button', { name: 'Enlarge', exact: true });
  const smaller = pl.getByRole('button', { name: 'Smaller', exact: true });
  // With a route of the list as the chain, as it was found.
  await viewTab(pl, 'Routes').click();
  await pl.locator('select[title="Where the routes go"]').selectOption('jupiter');
  await expect(pl.locator('.pl-route-row').first()).toContainText('By Venus, Earth, Earth', { timeout: 30_000 });
  await pl.locator('.pl-route-row').first().click();
  await expect(pl.locator('.pl-stop')).toHaveCount(5);
  await searched(pl);
  await viewTab(pl, 'Tisserand Graph').click();
  await all(true);
  await enlarge.click();
  await all(false);
  await expect(smaller).toBeVisible();
  // The routes and the map have their usual size, with the results, the stops and the plots.
  await viewTab(pl, 'Routes').click();
  await expect(pl.locator('.pl-routes')).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/4p-routes-after-enlarge.png` });
  await all(true);
  await viewTab(pl, 'Chain').click();
  await expect(pl.locator('svg.pl-chain-map')).toBeVisible();
  await all(true);
  // Back at the Tisserand Graph, it is as large as it was, and the button says so.
  await viewTab(pl, 'Tisserand Graph').click();
  await all(false);
  await expect(smaller).toBeVisible();
  await expect(enlarge).toHaveCount(0);
  await smaller.click();
  await all(true);
  await expect(enlarge).toBeVisible();
  await expect(smaller).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('flyby chain: the top-down map enlarged is drawn anew as large as the tab, zoomed or not, and each view has its own size', async ({ page }) => {
  const pl = await whereNext(page);
  const main = pl.locator('.pl-chain-main'), strip = pl.locator('.pl-strip'), pic = pl.locator('.pl-map-pic'), svg = pl.locator('svg.pl-chain-map');
  const enlarge = pl.getByRole('button', { name: 'Enlarge', exact: true }), smaller = pl.getByRole('button', { name: 'Smaller', exact: true });
  const out = pl.locator('.pl-map').getByRole('button', { name: 'Zoom out' }), reset = pl.locator('.pl-map').getByRole('button', { name: 'Reset zoom' });
  const box = async (l: Locator) => (await l.boundingBox())!;
  const frames = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const rest = () => page.waitForFunction(() => { const { axes } = (window as any).sendit.planner.chainUi.map; return !axes.gliding && !axes.gesture; });
  /** The axes: how much is seen along the shorter side, and the middle, AU. */
  const seen = () => page.evaluate(() => {
    const { x, y } = (window as any).sendit.planner.chainUi.map.axes.view, AU = 1.495978707e11;
    return [Math.min(x[1] - x[0], y[1] - y[0]) / AU, (x[0] + x[1]) / 2 / AU, (y[0] + y[1]) / 2 / AU].map((v) => Math.round(v * 1e3) / 1e3);
  });
  /** It is drawn for the size it has, in text as large as ever, with no label cut off, on another or under a button. */
  const sharp = async (at: string) => {
    await rest();
    await frames();
    expect(await pl.locator('.pl-map').evaluate((root) => {
      const wrong: string[] = [], map = root.querySelector('svg.pl-chain-map')!, all = root.querySelector('.pl-map-pic')!.getBoundingClientRect(), r = map.getBoundingClientRect();
      if (Math.abs(r.width - all.width) > 1 || Math.abs(r.height - all.height) > 1) wrong.push(`the drawing is ${r.width} × ${r.height} in ${all.width} × ${all.height}`);
      if (map.getAttribute('viewBox') !== `0 0 ${map.getAttribute('width')} ${map.getAttribute('height')}`) wrong.push('it is scaled');
      const meet = (a: DOMRect, b: DOMRect) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 4;
      const texts = [...map.querySelectorAll('text')], buttons = [...root.querySelectorAll('button')].filter((b) => b.offsetWidth);
      for (const t of texts) {
        const q = t.getBoundingClientRect();
        if (getComputedStyle(t).fontSize !== '11px') wrong.push(`${t.textContent} is ${getComputedStyle(t).fontSize}`);
        if (q.left < all.left || q.right > all.right || q.top < all.top - 1 || q.bottom > all.bottom + 1) wrong.push(`${t.textContent} is cut off`);
        for (const b of buttons) if (meet(q, b.getBoundingClientRect())) wrong.push(`${t.textContent} is under ${b.ariaLabel}`);
      }
      return wrong;
    }), at).toEqual([]);
  };
  // Beside the results, one column, and a very low window.
  for (const [width, height] of [[1310, 865], [460, 740], [340, 420]]) {
    const at = `${width} × ${height}`;
    await pl.evaluate((e, [w, h]) => { Object.assign(e.style, { left: '8px', top: '40px', width: `${w}px`, height: `${h}px` }); }, [width, height]);
    await sharp(`${at}, small`);
    // The button is where the Tisserand Graph has it.
    const button = await box(enlarge);
    await viewTab(pl, 'Tisserand Graph').click();
    await frames();
    const other = await box(enlarge);
    expect(Math.abs(other.x - button.x) + Math.abs(other.y - button.y), at).toBeLessThan(3);
    await viewTab(pl, 'Chain').click();
    await frames();
    const usual = [await box(strip), await box(pic), await box(pl.locator('.pl-chain-result'))], whole = await seen();

    // As large as the tab, all of the chain in it, and the rest under it.
    await enlarge.click();
    await sharp(`${at}, large`);
    const [m, s, p] = [await box(main), await box(strip), await box(pic)];
    expect(Math.abs(s.y - m.y), at).toBeLessThan(1);
    if (height > 700) expect(s.height, at).toBeGreaterThan(m.height - 60);
    expect(Math.min(p.width, p.height), at).toBeGreaterThan(Math.min(usual[1].width, usual[1].height) * 1.3);
    expect(await seen(), at).toEqual(whole);
    await expect(svg.locator('.pl-enc')).toHaveCount(3);
    expect(await scrollersIn(main), at).toEqual([]);
    await page.screenshot({ path: `${SHOTS}/4r-chain-large-${width}x${height}.png` });

    // Zoomed by the wheel with its key, about the pointer; small and large again it is the same place, as closely.
    const from = [p.x + p.width * 0.45, p.y + Math.min(p.height, m.height) * 0.45] as const;
    await page.mouse.move(...from);
    await page.keyboard.down('Control');
    for (let i = 0; i < 5; i++) await page.mouse.wheel(0, -100);
    await page.keyboard.up('Control');
    await expect(reset).toBeVisible();
    await sharp(`${at}, large and zoomed`);
    const close = await seen();
    expect(close[0], at).toBeLessThan(whole[0] * 0.6);
    await page.screenshot({ path: `${SHOTS}/4r-chain-large-zoomed-${width}x${height}.png` });
    await smaller.click();
    await sharp(`${at}, small and zoomed`);
    expect(await seen(), at).toEqual(close);
    await expect(out).toBeVisible();
    // A box drawn on it is a step of its own, and the steps back are right in the other size.
    const q = await box(pic);
    await page.mouse.move(q.x + q.width * 0.3, q.y + q.height * 0.35);
    await page.mouse.down();
    await page.mouse.move(q.x + q.width * 0.6, q.y + q.height * 0.7, { steps: 4 });
    await page.mouse.up();
    await rest();
    expect((await seen())[0], at).toBeLessThan(close[0]);
    await enlarge.click();
    await out.click();
    await rest();
    expect(await seen(), at).toEqual(close);
    await reset.click();
    await sharp(`${at}, large again`);
    expect(await seen(), at).toEqual(whole);
    await expect(reset).toBeHidden();

    // A plain wheel over it goes on to the rest.
    await wheelOver(main, m.height - 60);
    await expect(pl.locator('.pl-stop').first(), at).toBeInViewport();
    await wheelOver(main, -1e5);

    // Each view has its own size: this one large, the routes never, the graph when it is asked to.
    await viewTab(pl, 'Routes').click();
    await expect(pl.locator('.pl-strip.big')).toHaveCount(0);
    await expect(smaller).toHaveCount(0);
    await viewTab(pl, 'Tisserand Graph').click();
    await expect(pl.locator('.pl-strip.big')).toHaveCount(0);
    await enlarge.click();
    await frames();
    const graph = await box(strip);
    await viewTab(pl, 'Chain').click();
    await frames();
    expect(await box(pic), at).toEqual(p);
    await smaller.click();
    await sharp(`${at}, small again`);
    expect([await box(strip), await box(pic), await box(pl.locator('.pl-chain-result'))], at).toEqual(usual);
    expect(await seen(), at).toEqual(whole);
    await viewTab(pl, 'Tisserand Graph').click();
    await frames();
    expect(await box(strip), at).toEqual(graph);
    await smaller.click();
    await viewTab(pl, 'Chain').click();
  }
  expect(errors).toEqual([]);
});

test('flyby chain: the lines of all planets on one map; where two cross is a leg, planned with the v∞ of both', async ({ page }) => {
  const pl = await whereNext(page);
  await pl.locator('select[title="At the last stop"]').selectOption('circular');
  await viewTab(pl, 'Tisserand Graph').click();
  const names = ['mercury', 'venus', 'earth', 'mars', 'jupiter', 'saturn', 'uranus', 'neptune', 'pluto'];
  const lines = () => pl.locator('.pl-planet-line').evaluateAll((all) => [...new Set(all.map((e) => (e as SVGElement).dataset.body!))]);
  const pic = pl.locator('.pl-where-pic');
  const text = pl.locator('.pl-where-text .pl-room > :last-child');
  // At the window's first size and enlarged: every planet, by name.
  for (const big of [false, true]) {
    if (big) await pl.getByRole('button', { name: /^Enlarge/ }).click();
    await expect.poll(async () => (await pic.boundingBox())!.height).toBeGreaterThan(big ? 270 : 129);
    await plotsReady(pl);
    await expect.poll(async () => (await lines()).sort()).toEqual([...names].sort());
    await expect(pl.locator('.pl-planet-name')).toHaveCount(9);
  }
  await expect(pl.locator('select[title="Colors show the arrival at"]')).toHaveCount(0);
  // Near the left edge and far up, it meets the outer planets faster than they go: the line of each planet it meets, and all of them rise.
  const [farX, farY] = await pic.evaluate((e) => {
    const f = (window as any).sendit.planner.chainUi.where.map.frame(), { x: X, y: Y } = f.look.axes, b = e.getBoundingClientRect();
    const part = (v: number, [lo, hi]: number[]) => (lo ** -0.5 - v ** -0.5) / (lo ** -0.5 - hi ** -0.5);
    return [b.left + f.l + part(0.24 * 149597870700, X) * (f.r - f.l), b.top + f.b - part(30.6 * 149597870700, Y) * (f.b - f.t)];
  });
  await page.mouse.move(farX, farY);
  await expect(text).toContainText(/0\.2\d × 3\d\.\d AU/);
  await expect(pl.locator('.pl-like')).toHaveCount(8);
  await page.screenshot({ path: `${SHOTS}/4r-large-far-orbit.png` });
  /** Where on the page the lines of two planets cross, for these v∞, km/s. */
  const cross = (a: string, wa: number, b: string, wb: number) => pl.evaluate((root, [a, wa, b, wb]) => {
    const { map } = (window as any).sendit.planner.chainUi.where;
    const c = map.graphNow().crosses.find((x: { ids: string[]; levels: number[] }) => x.levels[x.ids.indexOf(a as string)] === wa && x.levels[x.ids.indexOf(b as string)] === wb);
    map.point({ orbit: c.orbit, ids: c.ids });
    const r = root.querySelector('.pl-where-pic svg .pl-here')!.getBoundingClientRect();
    map.point(null);
    return [r.left + r.width / 2, r.top + r.height / 2] as [number, number];
  }, [a, wa, b, wb] as const);
  const [x, y] = await cross('venus', 8, 'mercury', 10);
  await page.mouse.move(x, y);
  await expect(text).toContainText(/[\d.]+ × [\d.]+ AU, period \d+ days/);
  await expect(text).toContainText(/v∞ Mercury 10\.0, Venus 8\.0/);
  await expect(text).toContainText(/Venus gives v∞ [\d.]+ now, this needs 8\.00|passe?s? of Venus/);
  await page.mouse.click(x, y);
  await page.mouse.move(5, 5);
  // Chosen, it stays, and the leg between the two that the chain has already comes first.
  await expect(text).toContainText(/v∞ Mercury 10\.0, Venus 8\.0/);
  const leg = pl.locator('select[title="Leg on the orbit chosen"]');
  await expect(leg.locator('option').first()).toHaveText('Venus to Mercury: leg 2');
  await page.screenshot({ path: `${SHOTS}/4o-overlap.png` });
  const was = await pl.locator('input[aria-label="Stop 1 date"]').inputValue();
  // While the search runs the dates are still those from before: the map says that it looks, not that it found their v∞.
  await page.evaluate(() => {
    const ui = (window as any).sendit.planner.chainUi, real = ui.host.runChain.bind(ui.host);
    const go = new Promise<void>((ok) => { (window as any).letSearchEnd = ok; });
    ui.host.runChain = async (...a: unknown[]) => {
      const r = await real(...a);
      if ((a[0] as { search?: unknown }).search) await go;
      return r;
    };
  });
  await pl.getByRole('button', { name: /^Plan this leg/ }).click();
  await expect(text).toContainText('Asked v∞ 8.00 at Venus, 10.00 at Mercury; looking for dates');
  await expect(pl.locator('.pl-chain-status')).toHaveAttribute('data-search', 'busy');
  await expect(text).not.toContainText('found');
  await page.evaluate(() => (window as any).letSearchEnd());
  await searched(pl);
  // Asked and found, for both, on the map and under the plots; what it costs is burns.
  await expect(text).toContainText(/Asked v∞ 8\.00 at Venus, 10\.00 at Mercury; found [\d.]+ and [\d.]+ km\/s/);
  await expect(pl.locator('.pl-chain-status')).toContainText(/v∞ asked and found: Venus 8\.00 and [\d.]+ km\/s, Mercury 10\.00 and [\d.]+ km\/s/);
  const [, out, into] = /found ([\d.]+) and ([\d.]+)/.exec((await text.textContent())!)!;
  expect(Math.abs(Number(out) - 8) + Math.abs(Number(into) - 10)).toBeLessThan(1);
  await expect(pl.locator('.pl-chain-sum')).toHaveText(/^Whole chain/);
  await page.screenshot({ path: `${SHOTS}/4p-overlap-found.png` });
  await pl.getByRole('button', { name: /^Undo/ }).click();
  await expect(pl.locator('input[aria-label="Stop 1 date"]')).toHaveValue(was);
  await expect(text).not.toContainText('Asked');
  await expect(pl.locator('.pl-chain-status')).toHaveText('');
  await plotsReady(pl);
  // From the keyboard: to a crossing, onto an orbit beside it, chosen, and planned.
  await pic.focus();
  await page.keyboard.press('PageDown');
  await expect(text).toContainText('Venus');
  const at = await text.textContent();
  await page.keyboard.press('PageDown');
  await expect(text).not.toHaveText(at!);
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Enter');
  await expect(pl.getByRole('button', { name: /^Plan this leg/ })).toBeEnabled();
  await page.keyboard.press('Enter');
  await searched(pl);
  await expect(text).toContainText('Asked');
  expect(errors).toEqual([]);
});

test('flyby chain: when no dates let every flyby be high enough the search says so, names the pass, and leaves the dates', async ({ page }) => {
  const pl = await whereNext(page);
  await pl.locator('select[title="Stop 3 body"]').selectOption('earth');
  await plotsReady(pl);
  await page.evaluate(() => {
    // (A chain nothing can be found for is hard to come by with real planets: the worker's answer is one that is too low.)
    const ui = (window as any).sendit.planner.chainUi, real = ui.host.runChain.bind(ui.host);
    ui.host.runChain = async (...a: unknown[]) => {
      const r = await real(...a);
      return (a[0] as { search?: unknown }).search ? { ...r, flyable: false, result: { ...r.result, flybys: r.result.flybys.map((f: object) => ({ ...f, poweredBelowMin: true, poweredBelowSurface: true })) } } : r;
    };
  });
  const dates = () => pl.locator('.pl-stop .ui-time input').evaluateAll((es) => es.map((e) => (e as HTMLInputElement).value));
  const was = await dates();
  await pl.getByRole('button', { name: /^Search dates/ }).click();
  const status = pl.locator('.pl-chain-status');
  await expect(status).toHaveAttribute('data-search', 'none', { timeout: 60_000 });
  await expect(status).toContainText('No dates found where every flyby is high enough');
  await expect(status).toContainText('2. Venus below the surface');
  await expect(status).toContainText('The dates are left as they were. Try');
  expect(await dates()).toEqual(was);
  // How far it looks is in years, to begin with 2 either way and at most 10.
  await unfold(pl, 'Budget, colors and search');
  const range = pl.getByLabel('Search range, years either way', { exact: true });
  await expect(range).toHaveValue(/^2(\.0)?( years)?$/);
  await range.fill('50');
  await range.press('Enter');
  await expect(range).toHaveValue(/^10(\.0)?( years)?$/);
  await expect(pl.locator('.pl-chain .ui-fold-note').first()).toContainText('search ±10 years');
  expect(errors).toEqual([]);
});

test('flyby chain: the Tisserand Graph helps pick the next planet, from the launch and from a flyby, one Undo step each', async ({ page }) => {
  const pl = await whereNext(page);
  await pl.evaluate((e) => { Object.assign(e.style, { left: '8px', top: '40px', width: '1310px', height: '865px' }); });
  await pl.locator('select[title="Stop 3 body"]').selectOption('jupiter');
  await pl.getByRole('button', { name: 'Remove stop 2' }).click();
  await expect(pl.locator('.pl-stop')).toHaveCount(2);
  await plotsReady(pl);
  await viewTab(pl, 'Tisserand Graph').click();
  const text = pl.locator('.pl-where-text .pl-room > :last-child');
  const leaving = pl.locator('select[title="Pass to look at"]');
  // With no flyby yet, it is about the launch: every direction, and no returns.
  await expect(leaving).toHaveValue('0');
  await expect(text).toContainText(/Leaving Earth at v∞ [\d.]+ km\/s, any direction/);
  await expect(pl.locator('.pl-mark')).toHaveCount(0);
  const planet = (id: string) => pl.locator(`.pl-target[data-body="${id}"]`);
  const point = async (id: string) => {
    const at = await middleOf(pl, `.pl-target[data-body="${id}"]`);
    await page.mouse.move(...at);
    return () => page.mouse.click(...at);
  };
  await point('jupiter');
  await expect(text).toContainText('Jupiter is the next stop already');
  const venus = await point('venus');
  await expect(text).toContainText(/v∞ at Venus [\d.]+ km\/s or more/);
  await expect(text).toContainText('Click to add Venus as stop 2');
  await expect(pl.locator('.pl-to-line')).toHaveCount(1);
  await page.screenshot({ path: `${SHOTS}/4k-where-launch.png` });
  await venus();
  await expect(pl.locator('.pl-stop')).toHaveCount(3);
  await expect(pl.locator('select[title="Stop 2 body"]')).toHaveValue('venus');
  await expect(pl.locator('select[title="Stop 3 body"]')).toHaveValue('jupiter');
  await searched(pl);
  // Now it is about the pass of Venus, and the Earth is a way on.
  await plotsReady(pl);
  await expect(leaving).toHaveValue('1');
  await expect(planet('earth')).toHaveAttribute('data-passes', '1');
  const earth = await point('earth');
  await expect(text).toContainText(/v∞ at Earth [\d.]+ to [\d.]+ km\/s, by orbit/);
  await expect(text).toContainText('One pass of Venus is enough');
  await page.screenshot({ path: `${SHOTS}/4k-where-planet.png` });
  await earth();
  await expect(pl.locator('.pl-stop')).toHaveCount(4);
  await expect(pl.locator('select[title="Stop 3 body"]')).toHaveValue('earth');
  await pl.getByRole('button', { name: /^Undo/ }).click();
  await expect(pl.locator('.pl-stop')).toHaveCount(3);
  await pl.getByRole('button', { name: /^Undo/ }).click();
  await expect(pl.locator('.pl-stop')).toHaveCount(2);
  expect(errors).toEqual([]);
});

test('flyby chain: the Routes tab finds the way to Jupiter by Venus and the Earth twice, with dates for it', async ({ page }) => {
  const pl = await whereNext(page);
  await pl.evaluate((e) => { Object.assign(e.style, { left: '8px', top: '40px', width: '1310px', height: '865px' }); });
  const box = (q: string) => pl.locator(q).evaluate((e) => { const { left, top, width } = e.getBoundingClientRect(); return [left, top, width].map(Math.round); });
  // (The results move beside the map once the wider window is laid out.)
  await expect.poll(async () => (await box('.pl-chain-result'))[0]).toBeGreaterThan(200);
  const results = await box('.pl-chain-result');
  await expect(pl.locator('.pl-routes')).toBeHidden();
  await viewTab(pl, 'Routes').click();
  await expect(pl.locator('svg.pl-chain-map')).toBeHidden();
  expect(await box('.pl-chain-result')).toEqual(results);
  await expect(pl.locator('.pl-routes')).toContainText('On real dates a route can leave faster than that');
  await pl.locator('select[title="Where the routes go"]').selectOption('jupiter');
  const rows = pl.locator('.pl-route-row');
  await expect(rows.first()).toContainText('By Venus, Earth, Earth', { timeout: 30_000 });
  // Every number is of real dates, and there are none until those are found.
  await listed(pl);
  await expect(rows.first()).toContainText(/v∞ \d\.\d leaving Earth, \d\.\d reaching Jupiter\. Leaves 20\d\d-\d\d-\d\d, \d\.\d years\./);
  const totals = await rows.evaluateAll((all) => all.map((b) => parseFloat(b.querySelector('.pl-route-dv')!.textContent!)));
  const known = totals.filter((v) => !Number.isNaN(v));
  expect(known.length).toBeGreaterThan(3);
  expect(totals.slice(0, known.length)).toEqual([...known].sort((a, b) => a - b));
  console.log(`Routes: ${(await rows.evaluateAll((all) => all.map((b) => [...b.children].map((c) => c.textContent).join('; ')))).join(' | ')}`);
  await expect(pl.getByText('Direct', { exact: true })).toHaveCount(0);
  await page.screenshot({ path: `${SHOTS}/4l-routes.png` });
  // Too little to get anywhere: it says so.
  const speed = pl.locator('input[title="Most departure v∞ when choosing routes, km/s"]');
  await speed.fill('1');
  await speed.press('Enter');
  await expect(pl.locator('.pl-routes-said')).toContainText('No route from Earth to Jupiter');
  await speed.fill('4');
  await speed.press('Enter');
  await expect(rows.first()).toContainText('By Venus, Earth, Earth', { timeout: 30_000 });
  // Taken before its dates are found: they are looked for as the chain's.
  await rows.first().click();
  await expect(pl.locator('.pl-stop')).toHaveCount(5);
  await expect(pl.locator('select[title="Leg 3 resonance"]')).toHaveValue('2:1');
  await expect(rows.first()).toHaveAttribute('aria-pressed', 'true');
  // Its dates are looked for at once. One step back, and again.
  await pl.getByRole('button', { name: /^Undo/ }).click();
  await expect(pl.locator('.pl-stop')).toHaveCount(3);
  await expect(pl.locator('select[title="Stop 3 body"]')).toHaveValue('mercury');
  await pl.locator('select[title="Where the routes go"]').selectOption('jupiter');
  await expect(rows.first()).toContainText('By Venus, Earth, Earth', { timeout: 30_000 });
  await rows.first().click();
  await expect(pl.locator('.pl-stop')).toHaveCount(5);
  await searched(pl);
  await plotsReady(pl);
  // The burns of the whole chain: about 4 km/s, where the direct flight takes over 6.
  expect(Number(/([\d.]+) km\/s/.exec((await pl.locator('.pl-chain-sum').textContent())!)![1])).toBeLessThan(4.5);
  await expect(pl.locator('.pl-chain-sum')).not.toContainText('Too low');
  await page.screenshot({ path: `${SHOTS}/4m-route-dates.png` });
  await viewTab(pl, 'Chain').click();
  await expect(pl.locator('svg.pl-chain-map path.pl-leg')).toHaveCount(4);
  await page.screenshot({ path: `${SHOTS}/4n-route-map.png` });
  expect(errors).toEqual([]);
});

/** The Routes tab has dates for all its routes, and has put them in order (it does not while the pointer is over them). */
async function listed(pl: Locator): Promise<void> {
  await pl.locator('.pl-routes-caveat').hover();
  await expect(pl.locator('.pl-routes-said')).toContainText('cheapest first', { timeout: 150_000 });
}

test('flyby chain: a route of the list becomes the chain on the dates it was listed with, and the list stays as it is', async ({ page }) => {
  test.setTimeout(400_000);
  const pl = await whereNext(page);
  await pl.evaluate((e) => { Object.assign(e.style, { left: '8px', top: '40px', width: '1310px', height: '865px' }); });
  await pl.locator('select[title="Stop 3 body"]').selectOption('mars');
  // A limit may be set before the list has the chain.
  await pl.evaluate((e) => {
    [...e.querySelectorAll<HTMLButtonElement>('.pl-view-tabs [role="tab"]')].find((b) => b.textContent === 'Routes')!.click();
    const most = e.querySelector<HTMLSelectElement>('select[title="Most flybys"]')!;
    most.value = '2';
    most.dispatchEvent(new Event('change'));
  });
  await expect(pl.locator('select[title="Where the routes go"]')).toHaveValue('mars');
  await listed(pl);
  const rows = pl.locator('.pl-route-row');
  const all = () => rows.evaluateAll((bs) => bs.map((b) => [...b.children].map((c) => c.textContent).join('; ')));
  const { now, most } = await page.evaluate(() => (window as any).sendit.planner.routeDates.workers);
  // The workers go when there is nothing left to do.
  expect([now, most >= 1]).toEqual([0, true]);
  const list = await all();
  const stops = () => pl.locator('.pl-stop').evaluateAll((cards) => cards.map((c) => `${c.querySelector('select')!.value} ${c.querySelector('input')!.value}`).join());
  const was = await stops();
  const sum = () => pl.locator('.pl-chain-sum').textContent();
  for (const i of [1, 0]) {
    const text = list[i];
    await rows.nth(i).click();
    await expect(rows.nth(i)).toHaveAttribute('aria-pressed', 'true');
    // At once, by no other search, and with the row's total in the footer.
    expect(await page.evaluate(() => (window as any).sendit.planner.chainUi.searching)).toBe(false);
    await plotsReady(pl);
    await expect.poll(sum).toContain(`${/; ([\d.]+) km\/s;/.exec(text)![1]} km/s`);
    expect((await stops()).split(',')[0]).toContain(/Leaves (\S+),/.exec(text)![1]);
    // The chain leaves on another day now: that is no reason to look for all of them again.
    expect(await all()).toEqual(list);
    await expect(pl.locator('.pl-routes-said')).toContainText('cheapest first');
  }
  // Each was one step.
  await pl.getByRole('button', { name: /^Undo/ }).click();
  await expect(rows.nth(1)).toHaveAttribute('aria-pressed', 'true');
  await pl.getByRole('button', { name: /^Undo/ }).click();
  expect(await stops()).toBe(was);
  expect(await all()).toEqual(list);
  // Nothing in the list is cut off, at usual and narrow widths.
  for (const width of [1387, 1310, 984, 700, 460]) {
    await pl.evaluate((e, w) => { e.style.width = `${w}px`; }, width);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const cut = await pl.locator('.pl-routes').evaluate((root) => [root, ...root.querySelectorAll('.pl-route-row, .pl-route-row > *')].filter((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== 'inline').map((e) => e.className));
    expect(cut, `${width}`).toEqual([]);
    await page.screenshot({ path: `${SHOTS}/4m-routes-${width}.png` });
  }
  await pl.evaluate((e) => { e.style.width = '1310px'; });
  // A capture is another total: all are looked for again, and what they were is not shown meanwhile. A job of the
  // player's own meanwhile is not stopped by that, nor does it stop it.
  await pl.locator('select[title="At the last stop"]').selectOption('circular');
  await expect(rows.first().locator('.pl-route-dv')).toHaveText('finding dates…');
  await pl.getByRole('button', { name: /^Search dates/ }).click();
  await searched(pl);
  await listed(pl);
  const captured = await all();
  expect(captured).not.toEqual(list);
  const dv = (s: string) => Number(/; ([\d.]+) km\/s;/.exec(s)![1]);
  expect(dv(captured[0])).toBeGreaterThan(dv(list[0]) + 1);
  // Another range is another search as well. Closing the tab ends it.
  await pl.locator('summary', { hasText: 'Budget, colors and search' }).click();
  const range = pl.getByLabel('Search range, years either way', { exact: true });
  await range.fill('3');
  await range.press('Enter');
  await expect(rows.first().locator('.pl-route-dv')).toHaveText('finding dates…');
  await pl.getByRole('tab', { name: 'Transfer' }).click();
  expect(await page.evaluate(() => (window as any).sendit.planner.routeDates.workers.now)).toBe(0);
  expect(errors).toEqual([]);
});

test('flyby chain: with a capture by the moons, routes are priced with the loose orbit that begins it, and one taken keeps it', async ({ page }) => {
  test.setTimeout(400_000);
  const pl = await whereNext(page);
  await pl.locator('select[title="Stop 3 body"]').selectOption('jupiter');
  const end = pl.locator('select[title="At the last stop"]');
  const rows = pl.locator('.pl-route-row');
  await pl.evaluate((e) => {
    [...e.querySelectorAll<HTMLButtonElement>('.pl-view-tabs [role="tab"]')].find((b) => b.textContent === 'Routes')!.click();
    const most = e.querySelector<HTMLSelectElement>('select[title="Most flybys"]')!;
    most.value = '3';
    most.dispatchEvent(new Event('change'));
  });
  await expect(pl.locator('select[title="Where the routes go"]')).toHaveValue('jupiter');
  await listed(pl);
  const row = () => rows.first().evaluate((b) => [...b.children].map((c) => c.textContent).join('; '));
  const dv = (s: string) => Number(/; ([\d.]+) km\/s;/.exec(s)![1]);
  const passing = dv(await row());
  await end.selectOption('moons');
  await expect(rows.first().locator('.pl-route-dv')).toHaveText('finding dates…');
  await listed(pl);
  const loose = dv(await row());
  expect(loose).toBeGreaterThan(passing);
  await rows.first().click();
  await expect(rows.first()).toHaveAttribute('aria-pressed', 'true');
  await expect(end).toHaveValue('moons');
  await expect(pl.locator('.pl-chain-sum')).toContainText(`${loose.toFixed(2)} km/s`);
  expect(errors).toEqual([]);
});

test('flyby chain: a diamond or a route takes nothing for a chain it does not show yet, and a date search ends with the chain it was for', async ({ page }) => {
  const pl = await whereNext(page);
  await pl.evaluate((e) => { Object.assign(e.style, { left: '8px', top: '40px', width: '1310px', height: '865px' }); });
  await pl.locator('select[title="Stop 3 body"]').selectOption('jupiter');
  await plotsReady(pl);
  await viewTab(pl, 'Tisserand Graph').click();
  const earth = pl.locator('.pl-target[data-body="earth"]');
  await expect(earth).toHaveAttribute('data-passes', '1');
  const [clientX, clientY] = await middleOf(pl, '.pl-target[data-body="earth"]');
  const at = { clientX, clientY };
  await page.mouse.move(at.clientX, at.clientY);
  await expect(pl.locator('.pl-where-text')).toContainText('Click to add Earth as stop 3');
  // The chain becomes another one and the diamond is clicked, and Enter pressed, before the map can have been drawn again.
  await pl.evaluate((root, at) => {
    root.querySelector<HTMLElement>('button[title="Remove stop 2"]')!.click();
    const pic = root.querySelector('.pl-where-pic')!;
    pic.dispatchEvent(new MouseEvent('click', { ...at, bubbles: true }));
    pic.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  }, at);
  await plotsReady(pl);
  await expect(pl.locator('.pl-stop')).toHaveCount(2);
  // The same with a route: those listed leave from the Earth, and the chain from Mars now.
  await viewTab(pl, 'Routes').click();
  const rows = pl.locator('.pl-route-row');
  await expect(rows.first()).toContainText('By Venus, Earth, Earth', { timeout: 30_000 });
  await pl.evaluate((root) => {
    const s = root.querySelector<HTMLSelectElement>('select[title="Stop 1 body"]')!;
    s.value = 'mars';
    s.dispatchEvent(new Event('change'));
    root.querySelector<HTMLElement>('.pl-route-row')!.click();
  });
  await expect(pl.locator('.pl-routes')).toContainText('Mars to');
  await expect(pl.locator('.pl-stop')).toHaveCount(2);
  await expect(pl.locator('select[title="Stop 1 body"]')).toHaveValue('mars');
  // Routes from the Earth that were still being looked for when the chain changed are not listed for Mars.
  await pl.locator('select[title="Stop 1 body"]').selectOption('earth');
  await pl.locator('select[title="Most flybys"]').selectOption('4');
  await pl.locator('select[title="Stop 1 body"]').selectOption('mars');
  await expect(pl.locator('.pl-routes-said')).toContainText(/^\d+ routes|^One route|^No route from Mars/, { timeout: 30_000 });
  for (const title of await rows.evaluateAll((all) => all.map((r) => r.getAttribute('title')))) expect(title).toContain('chain: Mars,');
  await pl.locator('select[title="Stop 1 body"]').selectOption('earth');
  await expect(rows.first()).toContainText('By Venus, Earth, Earth', { timeout: 30_000 });
  // A planet picked right after the chain changed, before the list has the new one, stays picked.
  await pl.evaluate((root) => {
    const set = (title: string, v: string) => {
      const s = root.querySelector<HTMLSelectElement>(`select[title="${title}"]`)!;
      s.value = v;
      s.dispatchEvent(new Event('change'));
    };
    set('Stop 2 body', 'mercury');
    set('Where the routes go', 'saturn');
  });
  await plotsReady(pl);
  await expect(pl.locator('select[title="Where the routes go"]')).toHaveValue('saturn');
  await pl.locator('select[title="Stop 2 body"]').selectOption('jupiter');
  await expect(pl.locator('select[title="Where the routes go"]')).toHaveValue('jupiter');
  await expect(rows.first()).toContainText('By Venus, Earth, Earth', { timeout: 30_000 });
  // A route taken while dates are searched for the one before it: the dates found are its own.
  await rows.first().click();
  await expect(rows.nth(1)).toBeVisible();
  await expect(rows.nth(1)).toHaveAttribute('aria-pressed', 'false');
  await rows.nth(1).click();
  await expect(rows.nth(1)).toHaveAttribute('aria-pressed', 'true');
  await searched(pl);
  await expect.poll(() => page.evaluate(() => (window as any).sendit.planner.chainUi.searching), { timeout: 120_000 }).toBe(false);
  await expect(pl.locator('.pl-chain-sum')).toHaveText(/^Whole chain/);
  const { stops, title, flown } = await pl.evaluate((root) => ({
    stops: [...root.querySelectorAll<HTMLSelectElement>('select[title^="Stop "][title$=" body"]')].map((e) => e.selectedOptions[0].text).join(', '),
    title: root.querySelector('.pl-route-row[aria-pressed="true"]')!.getAttribute('title'),
    flown: (window as any).sendit.planner.chainUi.last.result.legs.length,
  }));
  expect(title).toContain(stops);
  expect(flown).toBe(stops.split(', ').length - 1);
  expect(errors).toEqual([]);
});

test('flyby chain: the Tisserand Graph points at nothing once the pointer has left it, whatever it was on (#392)', async ({ page }) => {
  const pl = await whereNext(page);
  await viewTab(pl, 'Tisserand Graph').click();
  await expect(pl.locator('.pl-reach')).toHaveCount(1);
  const text = pl.locator('.pl-where-text .pl-room > :last-child');
  const pic = (await pl.locator('.pl-where-pic').boundingBox())!;
  await measure(pl.locator('.pl-where'), []); // (the marks are others once the map is drawn anew: not before it stays)
  const marks = await pl.locator('.pl-mark, .pl-target, .pl-map-leg').evaluateAll((all) => all.map((e) => { const r = e.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2] as const; }));
  expect(marks.length).toBeGreaterThan(5);
  const stuck: string[] = [];
  for (const [x, y] of marks) {
    // (As a hand does: onto it, a little about on it, and off the map in one go.)
    await page.mouse.move(x - 2, y - 1);
    await page.mouse.move(x, y);
    await expect(pl.locator('.pl-here')).toHaveCount(1);
    await page.mouse.move(pic.x + pic.width + 300, pic.y + pic.height + 200);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    if (await pl.locator('.pl-here').count() || !/^Thick line/.test((await text.textContent())!)) stuck.push(`${Math.round(x)}, ${Math.round(y)}: ${await text.textContent()}`);
  }
  expect(stuck).toEqual([]);
  expect(errors).toEqual([]);
});

test('flyby chain: the zoom buttons of the Tisserand Graph are never over it, and nothing moves as they come, at any size and in wider fonts', async ({ page }) => {
  const pl = await whereNext(page);
  await viewTab(pl, 'Tisserand Graph').click();
  const MAP = ['chainUi', 'where', 'map'], where = pl.locator('.pl-where'), pic = where.locator('.pl-where-pic');
  const frames = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  for (const big of [false, true]) {
    if (big) await pl.getByRole('button', { name: 'Enlarge', exact: true }).click();
    for (const [width, height] of [[1310, 865], [984, 620], [460, 740], [340, 740]]) {
      await pl.evaluate((e, [w, h]) => { Object.assign(e.style, { left: '8px', top: '40px', width: `${w}px`, height: `${h}px` }); }, [width, height]);
      for (const css of ['letter-spacing: 0', 'letter-spacing: 0.7px', 'font-family: Verdana, "DejaVu Sans"']) {
        const style = await page.addStyleTag({ content: `.pl-views :not(svg, svg *) { ${css} !important; }` });
        const at = `${big ? 'large' : 'small'}, ${width} × ${height}, ${css}`;
        await frames();
        // The word before the choice is there, but where there is no room for it.
        const word = await where.locator('.pl-where-head > label:not([hidden])').evaluate((e) => { const r = document.createRange(); r.selectNodeContents(e.firstChild!); return r.getBoundingClientRect().bottom > e.getBoundingClientRect().top + 5; });
        if (big || width !== 984) expect(word, at).toBe(true);
        const was = await zoomButtons(where);
        expect(was, at).toMatchObject({ shown: 0, wrong: [] });
        const b = (await pic.boundingBox())!;
        await zoomAt(page, MAP, [Math.round(b.x + b.width * 0.6), Math.round(b.y + b.height / 2)], 4);
        expect(await zoomButtons(where), at).toEqual({ ...was, shown: 2 });
        if (css === 'letter-spacing: 0') await page.screenshot({ path: `${SHOTS}/4y-zoom-buttons-${big ? 'large' : 'small'}-${width}.png` });
        await where.getByRole('button', { name: 'Reset zoom' }).click();
        await atRest(page, MAP);
        expect(await zoomButtons(where), at).toEqual(was);
        await style.evaluate((e) => (e as HTMLElement).remove());
      }
    }
  }
});

test('flyby chain: the Tisserand Graph zooms and moves as the plots do, with more lines the closer it is, and a click takes what is under it', async ({ page }) => {
  const pl = await whereNext(page);
  await pl.evaluate((e) => { Object.assign(e.style, { left: '8px', top: '40px', width: '1310px', height: '865px' }); });
  await viewTab(pl, 'Tisserand Graph').click();
  await pl.getByRole('button', { name: 'Enlarge', exact: true }).click();
  await plotsReady(pl);
  const MAP = ['chainUi', 'where', 'map'];
  const main = pl.locator('.pl-chain-main'), where = pl.locator('.pl-where'), pic = where.locator('.pl-where-pic'), text = where.locator('.pl-where-text .pl-room > :last-child');
  const [out, reset] = ['Zoom out', 'Reset zoom'].map((name) => where.getByRole('button', { name }));
  const view = () => mapView(page, MAP);
  const middle = (q: string) => middleOf(pl, q);
  const lines = () => where.locator('.pl-planet-line').evaluateAll((all) => all.map((e) => `${(e as SVGElement).dataset.body} ${(e as SVGElement).dataset.level}`));
  const home = await view(), few = await lines();
  await expect(out).toBeHidden();
  await expect(reset).toBeHidden();

  // The wheel alone scrolls the tab, and says how to zoom.
  // (That is there for 1.1 s, and `wheelOver` waits for the scroll to end, which on a slow runner is later: it is watched for from before.)
  await where.locator('.pl-hint').evaluate((e) => {
    (window as any).hinted = new Promise<string>((done) => {
      new MutationObserver((_, o) => { if (e.classList.contains('on')) { o.disconnect(); done(e.textContent!); } }).observe(e, { attributes: true, attributeFilter: ['class'] });
      setTimeout(() => done('no hint'), 60_000);
    });
  });
  await wheelOver(main, 60);
  expect(await page.evaluate(() => (window as any).hinted)).toMatch(/^(⌘|Ctrl) \+ scroll to zoom$/);
  expect(await view()).toEqual(home);
  await wheelOver(main, -200);

  // With Ctrl it zooms about the pointer: what is there stays there, and the tab does not scroll. Among the returns:
  const mark = '.pl-mark[data-ratio="3:4"]';
  // (In whole pixels: a turn of the wheel says where it was no closer.)
  const at = (await middle(mark)).map(Math.round) as [number, number];
  const under = async () => {
    const { x, y, area: { l, t, r, b } } = await view(), p = (await pic.boundingBox())!;
    return [x[0] + ((at[0] - p.x - l) / (r - l)) * (x[1] - x[0]), y[0] + ((p.y + b - at[1]) / (b - t)) * (y[1] - y[0])];
  };
  const there = await under();
  await zoomAt(page, MAP, at, 14);
  const near = await view();
  expect(near.zoom[0]).toBeGreaterThan(5);
  expect(near.zoom[1]).toBeCloseTo(near.zoom[0], 6);
  // To a pixel of the picture as it is now.
  (await under()).forEach((v, i) => expect(Math.abs(v - there[i])).toBeLessThan((near[i ? 'y' : 'x'][1] - near[i ? 'y' : 'x'][0]) / 500));
  await expect(text).toContainText('3:4, back at Venus after 674 days');
  expect(await main.evaluate((e) => e.scrollTop)).toBe(0);
  // Lines there were none of on the whole map.
  expect((await lines()).filter((l) => !few.includes(l)).length).toBeGreaterThan(8);
  await expect(where.locator('.pl-planet-name').first()).toBeAttached();
  // Each axis has its marks and numbers.
  const numbers = await where.locator('svg.pl-graph > text.dim').evaluateAll((all) => all.map((t) => t.getAttribute('text-anchor')));
  for (const axis of ['middle', 'end']) expect(numbers.filter((t) => t === axis).length).toBeGreaterThan(2);
  await page.screenshot({ path: `${SHOTS}/4z-returns.png` });

  // The dates change: it stays where it is. So it does small, and large again.
  await pl.locator('.pl-dot').first().press('ArrowUp');
  await plotsReady(pl);
  expect(await view()).toEqual(near);
  await pl.getByRole('button', { name: /^Undo/ }).click();
  await plotsReady(pl);
  await pl.getByRole('button', { name: 'Smaller', exact: true }).click();
  await plotsReady(pl);
  expect(await view()).toMatchObject({ x: near.x, y: near.y });
  await page.screenshot({ path: `${SHOTS}/4z-returns-small.png` });
  await pl.getByRole('button', { name: 'Enlarge', exact: true }).click();
  await plotsReady(pl);

  // Moved along with Shift, or the wheel pressed, by as much as the pointer goes; nothing is chosen by that.
  const b = (await pic.boundingBox())!;
  const mid = [b.x + b.width / 2, b.y + b.height / 2] as const;
  for (const how of ['Shift', 'middle'] as const) {
    const was = await view(), dot = await middle(mark);
    if (how === 'Shift') await page.keyboard.down('Shift');
    await page.mouse.move(...mid);
    await page.mouse.down({ button: how === 'Shift' ? 'left' : 'middle' });
    await page.mouse.move(mid[0] + 60, mid[1] + 30, { steps: 5 });
    await page.mouse.up({ button: how === 'Shift' ? 'left' : 'middle' });
    if (how === 'Shift') await page.keyboard.up('Shift');
    await atRest(page, MAP);
    const to = await middle(mark);
    expect([to[0] - dot[0], to[1] - dot[1]].map(Math.round), how).toEqual([60, 30]);
    expect((await view()).zoom[0], how).toBeCloseTo(was.zoom[0], 9);
  }
  await expect(where.locator('.pl-chosen')).toHaveCount(0);
  await expect(pl.locator('.pl-stop')).toHaveCount(3);
  // Back a step, and all of them.
  await out.click();
  await out.click();
  await atRest(page, MAP);
  expect((await view()).x[0]).toBeCloseTo(near.x[0], 12);
  await out.click();
  await atRest(page, MAP);
  expect(await view()).toEqual(home);
  expect(await lines()).toEqual(few);
  await expect(out).toBeHidden();

  // A box, far out by Jupiter and Saturn. Escape gives one up; the click that ends one takes nothing.
  /** Where an orbit is on the page, AU. */
  const spot = (rp: number, ra: number) => pic.evaluate((e, [rp, ra]) => {
    const f = (window as any).sendit.planner.chainUi.where.map.frame(), b = e.getBoundingClientRect(), s = (v: number) => -1 / Math.sqrt(v * 149597870700);
    return [b.left + f.l + ((s(rp) - f.view.x[0]) / (f.view.x[1] - f.view.x[0])) * (f.r - f.l), b.top + f.b - ((s(ra) - f.view.y[0]) / (f.view.y[1] - f.view.y[0])) * (f.b - f.t)] as [number, number];
  }, [rp, ra]);
  const [from, to] = [await spot(3, 14), await spot(8, 6)];
  const box = async () => {
    await page.mouse.move(...from);
    await page.mouse.down();
    await page.mouse.move(...to, { steps: 6 });
    await expect(where.locator('.pl-zoom-box')).toBeVisible();
    await expect(where.locator('.pl-here')).toHaveCount(0);
  };
  await box();
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(where.locator('.pl-zoom-box')).toBeHidden();
  await expect(pl).toBeVisible();
  expect(await view()).toEqual(home);
  await box();
  await page.mouse.up();
  await atRest(page, MAP);
  await expect(where.locator('.pl-chosen')).toHaveCount(0);
  const far = await view();
  const AU = 149597870700;
  expect(1 / far.x[0] ** 2 / AU).toBeCloseTo(3, 1);
  expect(1 / far.x[1] ** 2 / AU).toBeCloseTo(8, 0);
  for (const name of ['Jupiter', 'Saturn']) await expect(where.locator('.pl-planet-name', { hasText: name })).toHaveCount(1);
  await page.mouse.move(5, 5);
  await page.screenshot({ path: `${SHOTS}/4z-far-out.png` });
  // The keys go to a leg that is out of view, and bring it there.
  await pic.focus();
  await page.keyboard.press('Shift+ArrowRight');
  await atRest(page, MAP);
  await expect(where.locator('.pl-here')).toBeInViewport({ ratio: 1 });
  expect(await view()).not.toEqual(far);
  await reset.click();
  await atRest(page, MAP);
  expect(await view()).toEqual(home);

  // A click after a zoom takes the orbit that is under it, and a return there is a stop more.
  const place = await spot(0.5, 1.2);
  await zoomAt(page, MAP, place, 10);
  await page.mouse.move(place[0] + 40, place[1] - 25);
  const said = /[\d.]+ × [\d.]+ AU/;
  await expect(text).toContainText(said);
  const orbit = said.exec((await text.textContent())!)![0];
  await page.mouse.click(place[0] + 40, place[1] - 25);
  const ring = await middle('.pl-chosen');
  expect(Math.hypot(ring[0] - place[0] - 40, ring[1] - place[1] + 25)).toBeLessThan(8);
  await page.mouse.move(5, 5);
  await expect(where).toContainText(orbit);
  await reset.click();
  await atRest(page, MAP);
  await zoomAt(page, MAP, (await middle(mark)).map(Math.round) as [number, number], 6);
  await page.mouse.click(...(await middle(mark)));
  await expect(pl.locator('.pl-stop')).toHaveCount(4);
  expect(errors).toEqual([]);
});

test('flyby chain: a leg on the Tisserand Graph says which it is and what it meets, and a click chooses its orbit', async ({ page }) => {
  const pl = await whereNext(page);
  await viewTab(pl, 'Tisserand Graph').click();
  const text = pl.locator('.pl-where-text .pl-room > :last-child');
  const at = await middleOf(pl, '.pl-map-leg[data-leg="2"]');
  await page.mouse.move(...at);
  await expect(text).toContainText('Leg 2, as flown');
  // (Its closest is outside the circle Mercury has on this map: only Venus has a line there, and no leg is offered.)
  await expect(text).toContainText(/[\d.]+ × [\d.]+ AU, period \d+ days/);
  await expect(text).toContainText(/v∞ Venus [\d.]+ km\/s$/);
  await expect(pl.locator('.pl-where-pic')).toHaveCSS('cursor', 'pointer');
  await page.mouse.click(...at);
  await expect(pl.locator('.pl-chosen')).toHaveCount(1);
  await expect(pl.locator('select[title="Leg on the orbit chosen"] option').first()).toHaveText('This orbit goes between no two planets');
  await expect(pl.locator('.pl-stop')).toHaveCount(3);
  // From an orbit off the line, Shift and an arrow go back to the nearest point.
  await pl.locator('.pl-where-pic').press('PageDown');
  await expect(text).not.toContainText('Leg');
  await pl.locator('.pl-where-pic').press('Shift+ArrowRight');
  await expect(text).toContainText(/Leg \d, as flown|back at Venus|by orbit/);
  expect(await pl.locator('.pl-where svg title').count()).toBe(0);
  expect(errors).toEqual([]);
});

test('flyby chain: while the Tisserand Graph waits for the chain it is dim, says why, and takes nothing', async ({ page }) => {
  const pl = await whereNext(page);
  await viewTab(pl, 'Tisserand Graph').click();
  const [where, pic, text, note] = ['.pl-where', '.pl-where-pic', '.pl-where-text', '.pl-where .pl-map-note'].map((q) => pl.locator(q));
  await expect(pl.locator('.pl-reach')).toHaveCount(1);
  const [x, y] = await middleOf(pl, '.pl-mark[data-passes="1"]');
  await page.evaluate(() => { const { where } = (window as any).sendit.planner.chainUi; where.update(where.chain.ids, null, 'Loading planet positions…', 'now'); });
  await expect(note).toHaveText('Loading planet positions…');
  await expect(where).toHaveClass(/waiting/);
  await expect(pic).toHaveCSS('opacity', '0.35');
  await expect(text).toBeHidden();
  await page.mouse.move(x, y);
  await expect(pl.locator('.pl-here')).toHaveCount(0);
  await page.mouse.click(x, y);
  await expect(pl.locator('.pl-stop')).toHaveCount(3);
  await page.evaluate(() => { const { where } = (window as any).sendit.planner.chainUi; where.update(where.chain.ids, where.chain.result, '', 'now'); });
  await expect(where).not.toHaveClass(/waiting|noted/);
  await expect(text).toBeVisible();
  await page.mouse.move(x, y - 1);
  await expect(text).toContainText(/\d:\d, back at Venus/);
  expect(errors).toEqual([]);
});

test('flyby chain: why the Tisserand Graph waits stands over nothing and moves nothing, small and enlarged, in any layout or font', async ({ page }) => {
  const pl = await whereNext(page);
  await viewTab(pl, 'Tisserand Graph').click();
  await expect(pl.locator('.pl-reach')).toHaveCount(1);
  const wrong: string[] = [];
  for (const large of [false, true]) {
    if (large) await pl.getByRole('button', { name: 'Enlarge', exact: true }).click();
    for (const font of ['letter-spacing: 0', 'font-family: Verdana, "DejaVu Sans"']) for (const width of [400, 720, 1310]) {
      await pl.evaluate((root, { font, width }) => {
        const style = document.getElementById('wide') ?? document.head.appendChild(Object.assign(document.createElement('style'), { id: 'wide' }));
        style.textContent = `.planner .pl-where :not(svg, svg *) { ${font} !important; }`;
        Object.assign(root.style, { left: '8px', top: '40px', width: `${width}px`, height: '865px' });
      }, { font, width });
      const said = await noteTrouble(pl.locator('.pl-where'), ['chainUi', 'where', 'map'], ['Loading planet positions…', 'Planet positions are known from 1950 to 2500: part of this chain is outside']);
      wrong.push(...said.map((s) => `${width} px wide, ${large ? 'enlarged' : 'small'}, ${font}: ${s}`));
    }
  }
  expect(wrong).toEqual([]);
  expect(errors).toEqual([]);
});

test('flyby chain: the Tisserand Graph follows a drag and nothing in it moves, whatever it says, in any layout or font', async ({ page }) => {
  const pl = await whereNext(page);
  await viewTab(pl, 'Tisserand Graph').click();
  await expect(pl.locator('.pl-reach')).toHaveCount(1);
  // Every text it can say, at widths stacked and beside the results, in fonts as wide as other systems' (all in one go: no frame is waited for).
  const wrong = await pl.evaluate((root) => {
    const { map, shown } = (window as any).sendit.planner.chainUi.where;
    const out: string[] = [];
    const style = document.head.appendChild(document.createElement('style'));
    const spots = [null, ...map.layers.points.map(({ key, orbit, pump }: { key: string; orbit: object; pump?: number }) => ({ key, orbit, pump })), ...[30, 80, 120, 170].map((i) => { const { pump, ...orbit } = shown.s.pass.all[i]; return { pump, orbit }; }),
      ...map.graphNow().crosses.filter((_: unknown, i: number) => i % 5 === 0).map((c: { orbit: object; ids: string[] }) => ({ orbit: c.orbit, ids: c.ids }))];
    for (const font of ['letter-spacing: 0', 'letter-spacing: 0.3px', 'letter-spacing: 0.7px', 'font-family: Verdana, "DejaVu Sans"']) for (const picker of [0, 95]) {
      style.textContent = `.planner .pl-where :not(svg, svg *) { ${font} !important; } .planner .pl-where select { min-width: ${picker}px; }`;
      for (const width of [400, 460, 720, 984, 1310, 1387]) {
        Object.assign(root.style, { left: '8px', top: '40px', width: `${width}px`, height: '865px' });
        const say = (what: string) => out.push(`${width} px wide, ${font}, pickers at least ${picker} px: ${what}`);
        const where = root.querySelector<HTMLElement>('.pl-where')!.getBoundingClientRect();
        const parts = [...root.querySelectorAll<HTMLElement>('.pl-where-head > *, .pl-where-head select, .pl-where-pic, .pl-where-text, .pl-where-leg > *')].filter((e) => e.getClientRects().length); // (Exploring has parts of its own there, not shown now: explore.e2e.ts.)
        const rects = parts.map((e) => ({ e, r: e.getBoundingClientRect() }));
        for (const [i, { e, r }] of rects.entries()) {
          if (r.left < where.left - 0.5 || r.right > where.right + 0.5) say(`${e.className || e.title} leaves the map`);
          for (const o of rects.slice(i + 1)) if (!e.contains(o.e) && Math.min(r.right, o.r.right) - Math.max(r.left, o.r.left) > 0.5 && Math.min(r.bottom, o.r.bottom) - Math.max(r.top, o.r.top) > 0.5) say(`${e.className || e.title} and ${o.e.className || (o.e as HTMLSelectElement).title}`);
        }
        const heights = spots.map((p) => {
          map.point(p);
          const said = root.querySelector('.pl-where-text .pl-room > :last-child')!;
          if (said.scrollWidth > said.clientWidth + 1) say(`cut off: ${said.textContent}`);
          return [root.querySelector<HTMLElement>('.pl-where-pic')!.offsetHeight, root.querySelector<HTMLElement>('.pl-where-text')!.offsetHeight].join();
        });
        if (new Set(heights).size > 1) say(heights.join(' | '));
      }
    }
    map.point(null);
    style.remove();
    return out;
  });
  expect(wrong).toEqual([]);
  // In a drag of leg 1's dot the line and the numbers go along, and the picture and all around it stay.
  await pl.evaluate((e) => { Object.assign(e.style, { left: '8px', top: '40px', width: '1310px', height: '865px' }); });
  const cv = page.locator('.pl-plot[data-plot="leg-1"] .pl-canvas');
  await cv.evaluate((e) => e.scrollIntoView({ block: 'center' }));
  const b = (await cv.boundingBox())!;
  const [x, y] = (await cv.getAttribute('data-dot'))!.split(',').map(Number);
  const now = () => pl.evaluate((root) => ({
    line: root.querySelector('.pl-reach')?.getAttribute('d'), said: root.querySelector('.pl-where-first:last-child, .pl-where-text .pl-room > :last-child > div')!.textContent,
    still: ['.pl-where-pic', '.pl-where-text', '.pl-where-leg', '.pl-chain-result', '.pl-plot[data-plot="leg-1"]'].map((q) => { const r = root.querySelector(q)!.getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; }),
    ticks: [...root.querySelectorAll('.pl-where-pic svg.pl-graph > text.dim')].filter((t) => /^[\d.]+$/.test(t.textContent!)).map((t) => `${t.textContent} ${t.getAttribute('x')} ${t.getAttribute('y')}`),
  }));
  const was = await now();
  expect(was.ticks.length).toBeGreaterThan(6);
  await page.mouse.move(b.x + x, b.y + y);
  await page.mouse.down();
  let before = was;
  for (const [dx, dy] of [[8, -6], [16, -12], [-10, 8]]) {
    await page.mouse.move(b.x + x + dx, b.y + y + dy, { steps: 3 });
    await expect.poll(async () => (await now()).line).not.toBe(before.line);
    before = await now();
    expect([before.still, before.ticks]).toEqual([was.still, was.ticks]);
  }
  expect(before.said).not.toBe(was.said);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  // With no flyby left it is about the launch.
  await pl.locator('button[title="Remove stop 2"]').click();
  await expect(pl.locator('.pl-where-text')).toContainText(/Leaving Earth at v∞ .* any direction/);
  await expect(pl.locator('.pl-mark')).toHaveCount(0);
  expect(errors).toEqual([]);
});

/**
 * Venus to Mercury (mission version 5, #64) with planner choices only, as the wiki tutorial flies it: the
 * Flyby chain's Venus pass side "toward Mercury" (about 155°, between the presets) in Refine, then a
 * separation, a probe node 5 days after Venus and "Aim for a flyby" to Mercury. No burn value is typed.
 */
test('campaign: Venus to Mercury with the chain pass side, no hand-edited burns', async ({ page }) => {
  test.setTimeout(600_000);
  await fresh(page);
  await (await reveal(page, 'select.mission-select')).selectOption('venus-to-mercury');
  await settled(page);
  await toolButton(page, 'planner').click();
  const pl = page.locator('.planner');
  // 1. Flyby chain: dates and the Venus pass side toward Mercury.
  await pl.getByRole('tab', { name: 'Flyby chain' }).click();
  await pl.locator('select[title="Stop 2 body"]').selectOption('venus');
  await pl.locator('select[title="Stop 3 body"]').selectOption('mercury');
  for (const [i, d] of ['2029-12-28', '2030-06-10', '2030-10-24'].entries()) {
    await setDay(pl, `Stop ${i + 1} date`, d);
  }
  await pl.getByRole('button', { name: 'Search dates' }).click();
  await searched(pl);
  // Venus's pass side, under Side.
  await expect(pl.locator('.pl-flybys tr').nth(1).locator('td').nth(4)).toHaveText(/^1[45]\d\.\d°$/, { timeout: 120_000 });
  const dates = await Promise.all([1, 2, 3].map((i) => pl.locator(`input[aria-label="Stop ${i} date"]`).inputValue()));
  console.log(`chain dates ${dates.join(' ')}; pass side ${await pl.locator('.pl-flybys tr').nth(1).locator('td').nth(4).textContent()}`);
  // 2. Transfer to Venus on the chain's dates.
  await pl.getByRole('tab', { name: 'Transfer' }).click();
  await expect(pl.locator('select[title="Arrival body"]')).toHaveValue('venus');
  const next = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) + 86400e3).toISOString().slice(0, 10);
  await unfold(pl, 'Dates');
  await setDay(pl, 'Earliest departure', dates[0]);
  await setDay(pl, 'Latest departure', next(dates[0]));
  await setDay(pl, 'Earliest arrival', dates[1]);
  await setDay(pl, 'Latest arrival', next(dates[1]));
  await pl.getByRole('button', { name: 'Compute porkchop' }).click();
  await expect(pl.locator('.pl-status')).toContainText('transfers in', { timeout: 60_000 });
  await pl.getByRole('button', { name: 'Select minimum' }).click();
  await pl.getByRole('button', { name: 'Insert departure burn' }).click();
  await expect(pl.locator('.pl-use .pl-result')).toContainText('Inserted burn', { timeout: 60_000 });
  // 3. Refine to Venus at 5,800 km on the chain's side toward Mercury.
  await pl.locator('.pl-use input[aria-label="Closest-approach altitude, km"]').fill('5800');
  const side = pl.locator('.pl-use select[title="Pass side"]');
  const label = (await side.locator('option', { hasText: 'toward Mercury' }).textContent())!;
  const theta = Number(/([\d.]+)°/.exec(label)![1]);
  expect(theta).toBeGreaterThan(140);
  expect(theta).toBeLessThan(170);
  await side.selectOption({ label });
  await pl.getByRole('button', { name: 'Refine' }).click();
  await page.waitForFunction(() => document.querySelector('.pl-use .pl-result')?.getAttribute('data-ok') !== null, null, { timeout: 180_000 });
  console.log(`refine (${label}): ${(await pl.locator('.pl-use .pl-result').innerText()).replace(/\s*\n\s*/g, ' | ')}`);
  expect(await pl.locator('.pl-use .pl-result').getAttribute('data-ok')).toBe('true');
  const venus = await replayClosest(page, 'venus');
  expect(Math.abs(venus - 5800e3)).toBeLessThan(100e3);
  await page.screenshot({ path: `${SHOTS}/7-v2m-refined.png` });
  await pl.getByRole('button', { name: 'Close planner' }).click();
  // 4. Drop the Centaur at T+1d; a probe node at T+200d aimed at Mercury.
  await page.getByRole('button', { name: '✂ Separation at cursor' }).click();
  const sep = page.locator('input.sep-met-input').first();
  await sep.fill('T+1d');
  await sep.press('Enter');
  await settled(page);
  await page.getByRole('button', { name: '+ Node at cursor' }).click();
  const met = page.locator('.node-row.selected input.met-input, input.met-input').last();
  // About a week after the Venus pass (T+168.7d). From T+174d and T+176d the corrector's first stage (position at
  // arrival) used to stall ~223,000 km off (#172): the ~125 m/s, nearly normal correction is far from the node's
  // guess. Small burns are now seeded by their delta-v vector first; T+176d is the regression check.
  await met.fill('T+176d');
  await met.press('Enter');
  await settled(page);
  const n = await page.evaluate(() => (window as any).sendit.store.get().plan.burns.length);
  expect(n).toBe(2);
  // The new node is selected already (a tap on its row would deselect it).
  const tf = page.getByRole('button', { name: 'Aim for a flyby…' });
  if (!(await tf.isVisible())) await page.locator('.node-row').nth(1).click();
  await tf.click();
  const tool = page.locator('.aim-tool');
  await tool.locator('select[title="Flyby body"]').selectOption('mercury');
  await tool.locator('input[aria-label="Closest-approach altitude, km"]').fill('1000');
  // The chain's pass sides are offered here too.
  await expect(tool.locator('select[title="Pass side"] option', { hasText: 'toward Mercury' })).toHaveText(label);
  await tool.locator('select[title="Pass side"]').selectOption('keep');
  await tool.getByRole('button', { name: 'Aim this burn' }).click();
  await page.waitForFunction(() => document.querySelector('.aim-tool .pl-result')?.getAttribute('data-ok') !== null, null, { timeout: 300_000 });
  console.log(`aim at Mercury: ${(await tool.locator('.pl-result').innerText()).replace(/\s*\n\s*/g, ' | ')}`);
  expect(await tool.locator('.pl-result').getAttribute('data-ok')).toBe('true');
  // 5. The mission succeeds as planned.
  await settled(page);
  const ev = await page.evaluate(() => {
    const s = (window as any).sendit.store.get();
    const e = s.replay.evaluation;
    return { missionId: s.missionId, success: e?.success, dv: e?.deltaV, objectives: e?.objectives.map((o: any) => `${o.ok ? 'ok' : 'NO'} ${o.detail}`) };
  });
  console.log(`Venus to Mercury: ${JSON.stringify(ev)}`);
  await page.screenshot({ path: `${SHOTS}/7-v2m-result.png` });
  expect(ev.missionId).toBe('venus-to-mercury');
  expect(ev.success).toBe(true);
  // Nothing has been flown yet.
  await expect(page.getByText('Projected: goals met').first()).toBeVisible();
  expect(errors).toEqual([]);
});

test('flyby chain: capture at the last stop, circular or an ellipse: in the table, the total and the plots; refused altitudes, other stops, undo', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await fresh(page);
  await toolButton(page, 'planner').click();
  const pl = page.locator('.planner');
  await pl.getByRole('tab', { name: 'Flyby chain' }).click();
  await pl.locator('select[title="Stop 3 body"]').selectOption('mercury');
  await plotsReady(pl);
  const end = pl.locator('select[title="At the last stop"]');
  const pe = pl.locator('.pl-capture input').first();
  const ap = pl.locator('.pl-capture input').nth(1);
  const said = pl.locator('.pl-capture .ui-number-said:visible');
  const arrival = pl.locator('.pl-burns tr').nth(-2).locator('td');
  const num = async (l: Locator) => Number((await l.textContent())!.replace(/[^\d.]/g, ''));
  const total = () => num(pl.locator('.pl-burns .pl-total td').nth(1));
  const undo = pl.getByRole('button', { name: 'Undo the last change to the chain' });
  const commit = async (i: Locator, v: string) => { await i.fill(v); await i.press('Enter'); };
  // Flown by at first.
  await expect(end).toHaveValue('flyby');
  await expect(pe).toBeHidden();
  await expect(arrival.first()).toHaveText('Arrive at Mercury (no capture)');
  const [by, vInf] = [await total(), await arrival.nth(2).textContent()];
  const budget = (await pl.locator('.pl-plot-key').textContent())!;
  // A low circle: its burn is in the table and the total, and the plots' scale follows.
  await end.selectOption('circular');
  await expect(arrival.first()).toHaveText('Capture at Mercury (500 km alt)');
  await expect(pe).toHaveValue('500');
  await expect(ap).toBeHidden();
  const circular = await num(arrival.nth(1));
  expect(circular).toBeGreaterThan(1000);
  expect(await arrival.nth(2).textContent()).toBe(vInf);
  expect(Math.abs((await total()) - by - circular)).toBeLessThanOrEqual(1);
  await plotsReady(pl);
  await expect(pl.locator('.pl-plot-key')).not.toHaveText(budget);
  await expect.poll(async () => Math.abs((await num(pl.locator('.pl-chain-sum .cost').first())) * 1e3 - (await total()))).toBeLessThan(7);
  // An ellipse is cheaper; its altitudes can be set.
  await end.selectOption('ellipse');
  await expect(arrival.first()).toHaveText('Capture at Mercury (500 × 21,000 km alt)');
  const ellipse = await num(arrival.nth(1));
  expect(ellipse).toBeLessThan(circular - 500);
  await commit(ap, '40000');
  await expect(arrival.first()).toHaveText('Capture at Mercury (500 × 40,000 km alt)');
  await expect.poll(() => num(arrival.nth(1))).toBeLessThan(ellipse);
  // What cannot be is refused, with the limit, and nothing changes.
  for (const [i, v, why] of [[ap, '400', 'cannot be below the periapsis, 500 km alt'], [ap, '900000', 'sphere of influence ends at'], [pe, '-5', 'lowest safe altitude at Mercury is 50 km alt'], [pe, '50000', 'cannot be above the apoapsis, 40,000 km alt']] as const) {
    await commit(i, v);
    await expect(said).toContainText(why);
    await i.press('Escape');
    await expect(said).toHaveCount(0);
    await expect(pe).toHaveValue('500');
    await expect(ap).toHaveValue('40000');
  }
  await expect(arrival.first()).toHaveText('Capture at Mercury (500 × 40,000 km alt)');
  // A step stops at the other end, which would make it a circle, and at the lowest safe altitude; a run of them is one change to undo.
  // (The keys all at once: the time between them, which makes them one run, must not decide a test.)
  const run = (key: string, n: number) => pe.evaluate((i, [k, times]) => { for (let j = 0; j < Number(times); j++) i.dispatchEvent(new KeyboardEvent('keydown', { key: String(k), shiftKey: true, bubbles: true, cancelable: true })); }, [key, n]);
  await pe.focus();
  await run('ArrowUp', 3);
  await expect(arrival.first()).toHaveText('Capture at Mercury (800 × 40,000 km alt)');
  await undo.click();
  await expect(pe).toHaveValue('500');
  // (A step right after an undo is a change of its own.)
  await run('ArrowUp', 1);
  await pl.evaluate((e) => (e.querySelector('button[aria-label="Undo the last change to the chain"], button[title="Undo the last change to the chain"]') as HTMLElement).click());
  await run('ArrowUp', 1);
  await undo.click();
  await expect(pe).toHaveValue('500');
  await expect(ap).toHaveValue('40000');
  await commit(ap, '510');
  await pe.focus();
  await pe.press('ArrowUp');
  await expect(said).toContainText('510 km alt is the apoapsis');
  await expect(pe).toHaveValue('500');
  await run('ArrowDown', 6);
  await expect(pe).toHaveValue('50');
  await expect(said).toHaveText('50 km is the lowest safe altitude at Mercury.');
  await undo.click();
  await undo.click();
  await expect(pe).toHaveValue('500');
  await expect(ap).toHaveValue('40000');
  // It fits at the usual sizes: no table text outside its cell, the notes' line in view.
  for (const width of [1387, 1310, 984]) {
    await pl.evaluate((e, w) => { Object.assign(e.style, { left: '8px', top: '70px', width: `${w}px`, height: '865px' }); }, width);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const m = await pl.locator('.pl-chain-result').evaluate((r) => {
      const tables = [...r.querySelectorAll('.pl-table')].map((t) => t.getBoundingClientRect());
      const spill = [...r.querySelectorAll('td, th')].filter((c) => {
        const g = document.createRange();
        g.selectNodeContents(c);
        return g.getBoundingClientRect().right > c.getBoundingClientRect().right + 1;
      }).map((c) => c.textContent);
      const over = tables.some((a, i) => tables.some((b, j) => i < j && a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1));
      return { spill, over, wide: r.scrollWidth - r.clientWidth, notes: r.getBoundingClientRect().bottom - r.querySelector('summary')!.getBoundingClientRect().bottom };
    });
    expect([m.spill, m.over, m.wide], `${width}`).toEqual([[], false, 0]);
    expect(m.notes, `${width}`).toBeGreaterThanOrEqual(0);
    // The control leaves the stops' columns alone: dates under each other, clear of the remove button.
    const rows = await pl.locator('.pl-stop').evaluateAll((e) => e.map((s) => ['.pl-stop-date', '.pl-rm'].flatMap((c) => { const q = s.querySelector(c)!.getBoundingClientRect(); return [Math.round(q.left), Math.round(q.right)]; })));
    expect(rows[2], `${width}`).toEqual(rows[0]);
    const date = await pl.locator('.pl-stop[data-stop="3"] .pl-stop-date').evaluate((e) => e.scrollWidth - e.clientWidth);
    expect(date, `${width}`).toBe(0);
    // Its two labels are apart and inside the list, in this font and in wider ones.
    for (const css of ['letter-spacing: 0', 'letter-spacing: 0.3px', 'letter-spacing: 0.7px', 'font-family: Verdana, "DejaVu Sans"']) {
      const style = await page.addStyleTag({ content: `.pl-stops * { ${css} !important; }` });
      const gaps = await pl.locator('.pl-stops').evaluate((list) => {
        const [a, b] = [...list.querySelectorAll('.pl-capture label > span')].map((e) => { const g = document.createRange(); g.selectNodeContents(e); return g.getBoundingClientRect(); });
        return [b.left - a.right, list.getBoundingClientRect().right - b.right];
      });
      expect(gaps[0], `${width}, ${css}`).toBeGreaterThan(3);
      expect(gaps[1], `${width}, ${css}`).toBeGreaterThanOrEqual(-1);
      await style.evaluate((e) => (e as HTMLElement).remove());
    }
    await page.screenshot({ path: `${SHOTS}/4k-capture-${width}.png` });
  }
  // It is at whichever stop is last: these altitudes are possible at Venus, not at Jupiter, which gets its own.
  await pl.getByRole('button', { name: 'Remove stop 3' }).click();
  await expect(pl.locator('.pl-stop[data-stop="2"] .pl-capture')).toHaveCount(1);
  await expect(pl.locator('.pl-burns')).toContainText('Capture at Venus (500 × 40,000 km alt)', { timeout: 30_000 });
  await pl.getByRole('button', { name: 'Add Jupiter to the end of the chain' }).click();
  await expect(pl.locator('.pl-stop[data-stop="3"] .pl-capture')).toHaveCount(1);
  await expect(pe).toHaveValue('2000');
  // Undo, a change at a time, back to the flyby.
  await undo.click();
  await expect(pl.locator('.pl-stop')).toHaveCount(2);
  await undo.click();
  await expect(pe).toHaveValue('500');
  await expect(ap).toHaveValue('40000');
  await undo.click();
  await expect(ap).toHaveValue('21000');
  await undo.click();
  await expect(end).toHaveValue('circular');
  await undo.click();
  await expect(end).toHaveValue('flyby');
  await expect(arrival.first()).toHaveText('Arrive at Mercury (no capture)', { timeout: 30_000 });
  await expect.poll(total).toBe(by);
  expect(errors).toEqual([]);
});

/** What of the report and the buttons is not in view, or not whole. (Runs in the page.) */
function outcomeHidden(e: Element): string[] {
  return [...e.querySelectorAll('.pl-outcome, .pl-outcome button, .pl-chain-sum, .pl-chain > .pl-foot > .pl-row button')].filter((q) => {
    const { left, right, top, bottom } = q.getBoundingClientRect();
    const seen = [[left + 3, top + 3], [right - 3, top + 3], [left + 3, bottom - 3], [right - 3, bottom - 3]].every(([x, y]) => q.contains(document.elementFromPoint(x, y)));
    return !seen || (q.matches('.pl-outcome') && q.scrollHeight > q.clientHeight + 1);
  }).map((q) => q.className);
}

/** How "Use this chain" ended is all in view, with the buttons under it, in the window as it opens and made large, without scrolling anything. `each`: what else to look at in each size. */
async function outcomeInView(page: Page, says: RegExp[], shot?: string, each?: (size: string) => Promise<void>): Promise<void> {
  const pl = page.locator('.planner');
  const ended = pl.locator('.pl-apply-out .pl-outcome');
  for (const t of says) await expect(ended).toContainText(t);
  const [was, style] = [page.viewportSize()!, await pl.getAttribute('style')];
  // (As it opens first: the app itself places it anew when the page changes size.)
  for (const [width, height, large] of [[1440, 950, false], [1310, 900, false], [1310, 900, true], [1440, 950, true]] as const) {
    await page.setViewportSize({ width, height });
    if (large) await pl.evaluate((e, [w, h]) => { Object.assign((e as HTMLElement).style, { left: '8px', top: '40px', width: `${w - 140}px`, height: `${h - 85}px` }); }, [width, height] as const);
    const size = `${width} × ${height}${large ? ', large' : ''}`;
    // Looked at once a frame is drawn at this size, and again for 30 s while something is hidden. Not expect.poll: its limit
    // also cuts off the first look, which took over 5 s on a slow runner, and failed with nothing hidden.
    let hidden: string[];
    const until = Date.now() + 30_000;
    do {
      await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
      hidden = await pl.evaluate(outcomeHidden);
    } while (hidden.length && Date.now() < until);
    expect(hidden, size).toEqual([]);
    await each?.(size);
    if (shot) await page.screenshot({ path: `${SHOTS}/${shot}-${width}${large ? '-large' : ''}.png` });
  }
  await page.setViewportSize(was);
  await pl.evaluate((e, old) => e.setAttribute('style', old), style ?? '');
}

test('flyby chain: Use this chain with a capture ends in orbit; an engine that cannot still gets the plan, and is told', async ({ page }) => {
  test.setTimeout(600_000);
  await fresh(page);
  await (await reveal(page, 'select.mission-select')).selectOption('sandbox');
  await settled(page);
  // A stage that can leave the Earth and stop at Mars; then one with too little propellant for the second part.
  const craft = (dryMass: number) => page.evaluate((d) => (window as any).sendit.editor.setSpacecraft({ wetMass: 23000, dryMass: d, engines: [{ thrust: 100e3, isp: 450 }] }), dryMass);
  await craft(2500);
  await settled(page);
  await toolButton(page, 'planner').click();
  const pl = page.locator('.planner');
  await pl.getByRole('tab', { name: 'Flyby chain' }).click();
  await pl.getByRole('button', { name: 'Remove stop 3' }).click();
  await pl.locator('select[title="Stop 2 body"]').selectOption('mars');
  await setDay(pl, 'Stop 1 date', '2028-12-01');
  await setDay(pl, 'Stop 2 date', '2029-09-20');
  await pl.locator('select[title="At the last stop"]').selectOption('ellipse');
  const use = pl.getByRole('button', { name: /^Use this chain/ });
  const out = pl.locator('.pl-apply-out');
  const row = out.locator('tr[data-leg="capture"]');
  await expect(use).toBeEnabled({ timeout: 120_000 });
  await use.click();
  await expect(out).toHaveAttribute('data-state', /done|failed|canceled/, { timeout: 300_000 });
  console.log(`use this chain, capture: ${(await out.innerText()).replace(/\s*\n\s*/g, ' | ')}`);
  await expect(out).toHaveAttribute('data-state', 'done');
  await expect(row).toHaveAttribute('data-ok', 'true');
  await expect(row).toContainText('asked 500 × 30,000 km alt');
  await outcomeInView(page, [/^In orbit about Mars, [\d,]+ × [\d,]+ km alt\. Burns [\d,]+ m\/s in all, [\d,]+ m\/s planned\./], '8b-use-capture');
  await settled(page);
  // The page's own replay: two burns, then around Mars, apoapsis after apoapsis.
  const flown = () => page.evaluate(() => {
    const s = (window as any).sendit.store.get();
    const last = s.plan.burns.at(-1);
    const after = s.replay.result.events.filter((e: any) => e.body === 'mars' && e.t > s.plan.epoch + last.start + last.duration);
    const alt = (k: string) => after.filter((e: any) => e.kind === k).map((e: any) => e.altitude);
    return { burns: s.plan.burns.length, pe: alt('periapsis'), ap: alt('apoapsis') };
  });
  const f = await flown();
  expect(f.burns).toBe(2);
  expect(Math.abs(f.ap[0] - 30_000e3)).toBeLessThan(400e3);
  expect(Math.abs(f.pe[0] - 500e3)).toBeLessThan(20e3);
  // Not enough propellant for the capture: the legs are in the plan, the burn is not, and it says so.
  await page.evaluate(() => { const w = (window as any).sendit; w.editor.replacePlan({ ...w.store.get().plan, burns: [] }); });
  await craft(9000);
  await settled(page);
  await use.click();
  await expect(out).toHaveAttribute('data-state', /done|failed|canceled/, { timeout: 300_000 });
  console.log(`use this chain, no propellant: ${(await out.innerText()).replace(/\s*\n\s*/g, ' | ')}`);
  await expect(out).toHaveAttribute('data-state', 'failed');
  await expect(row).toContainText('not enough propellant');
  await outcomeInView(page, [/^Falls short at the capture at Mars\./, /The legs are in the plan, the capture burn is not/], '8b-use-short');
  // Which part is short, with both numbers, and what to choose instead.
  await expect(out.locator('.pl-short')).toContainText(/after the departure take at least [\d,]+ m\/s, and the spacecraft has [\d,]+ m\/s left for them\. To fly it, choose .* in the Vehicle window/);
  expect(await page.evaluate(() => (window as any).sendit.store.get().plan.burns.length)).toBe(1);
  // A leg that fails for another reason (made to here): which, why, and that nothing changed.
  await page.evaluate(() => {
    const w = (window as any).sendit;
    w.editor.replacePlan({ ...w.store.get().plan, burns: [] });
    const { client } = w.planner;
    const run = client.run.bind(client);
    client.run = (job: any, ...rest: any[]) => (job.type === 'correct' ? Promise.reject(new Error('the replay shows no approach to Mars')) : run(job, ...rest));
  });
  await settled(page);
  await use.click();
  await expect(out).toHaveAttribute('data-state', 'failed', { timeout: 300_000 });
  await outcomeInView(page, [/^Leg 1, Earth → Mars, failed\. The replay shows no approach to Mars\. Nothing was applied; the plan is unchanged\./], '8b-use-failed');
  expect(errors).toEqual([]);
});

/** #317, #320: a 2:1 return to the Earth, then Jupiter, by a launch vehicle's upper stage and the small probe. */
test('flyby chain: Use this chain flies Earth, Venus, Earth, 2:1 return and Jupiter capture with Falcon 9 and the small probe', async ({ page }) => {
  test.setTimeout(600_000);
  await page.setViewportSize({ width: 1440, height: 950 });
  await fresh(page);
  await (await reveal(page, 'select.vehicle-preset')).selectOption('falcon-9');
  await settled(page);
  const falcon = await page.evaluate(() => {
    const w = (window as any).sendit;
    w.editor.setSpacecraft({ wetMass: 2000, dryMass: 900, engines: [{ thrust: 400, isp: 320 }] });
    return w.store.get().plan.lowerStages;
  });
  expect(falcon).toHaveLength(2);
  await toolButton(page, 'planner').click();
  const pl = page.locator('.planner');
  await pl.getByRole('tab', { name: 'Flyby chain' }).click();
  await pl.evaluate((e) => { Object.assign(e.style, { left: '8px', top: '40px', width: '1310px', height: '865px' }); });
  await pl.getByRole('button', { name: 'Add Jupiter to the end of the chain' }).click();
  await pl.locator('select[title="At the last stop"]').selectOption('ellipse');
  const apoapsis = pl.locator('.pl-capture input').nth(1);
  await apoapsis.fill('5000000');
  await apoapsis.press('Enter');
  await plotsReady(pl);
  const search = async () => {
    await pl.getByRole('button', { name: /^Search dates/ }).click();
    await searched(pl);
    await plotsReady(pl);
    console.log(`Jupiter chain: ${(await pl.locator('.pl-chain :is(.pl-ends, .pl-legs, .pl-burns)').allTextContents()).join(' | ')}`);
  };
  await search();
  // The white 2:1 dot at the second pass, the Earth: from the keyboard, since a planet's diamond can lie on it.
  await viewTab(pl, 'Tisserand Graph').click();
  await pl.locator('select[title="Pass to look at"]').selectOption('2');
  const pic = pl.locator('.pl-where-pic');
  await pic.focus();
  const at = () => pic.getAttribute('aria-valuetext');
  for (const key of ['Shift+ArrowUp', 'Shift+ArrowDown']) {
    for (let i = 0; i < 20 && !/2:1, back at Earth/.test((await at())!); i++) await pic.press(key);
  }
  expect(await at()).toContain('2:1, back at Earth');
  await pic.press('Enter');
  await expect(pl.locator('.pl-stop')).toHaveCount(5);
  await expect(pl.locator('select[title="Leg 3 resonance"]')).toHaveValue('2:1');
  // (The return looks for its dates by itself; again from there is no worse.)
  await searched(pl);
  await search();
  // The sandbox's launch day is not the chain's: the report's T+ counts from the flight worked out.
  const use = pl.getByRole('button', { name: /^Use this chain/ });
  const out = pl.locator('.pl-apply-out');
  const fly = async (vehicle: string, stages: unknown) => {
    await page.evaluate((l) => (window as any).sendit.editor.setStages(l), stages);
    await settled(page);
    await use.click();
    await expect(out).toHaveAttribute('data-state', /done|failed|canceled/, { timeout: 300_000 });
    console.log(`Jupiter, ${vehicle}: ${(await out.innerText()).replace(/\s*\n\s*/g, ' | ')}`);
    await out.locator('.pl-outcome').scrollIntoViewIfNeeded();
  };
  // The probe alone cannot leave: it is told what can.
  await fly('the probe alone', null);
  await expect(out).toHaveAttribute('data-state', 'failed');
  await expect(out.locator('.pl-short')).toContainText(/The departure takes [\d,]+ m\/s, and the spacecraft has 2,506 m\/s\. To fly it, choose the vehicle preset Falcon 9/);
  await page.screenshot({ path: `${SHOTS}/8c-use-short.png` });
  await fly('Falcon 9', falcon);
  await expect(out).toHaveAttribute('data-state', 'done');
  await expect(out.locator('tr[data-ok="true"]')).toHaveCount(5);
  await expect(out.locator('.pl-by-stage')).toContainText(/upper stage: burn #1.*It is dropped a day later\. Spacecraft: burns #2 to #5/);
  await out.locator('.pl-by-stage').scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/8d-use-jupiter.png` });
  await settled(page);
  const flown = await page.evaluate(() => {
    const st = (window as any).sendit.store.get();
    const last = st.plan.burns.at(-1);
    const after = st.replay.result.events.filter((e: any) => e.body === 'jupiter' && e.kind === 'apoapsis' && e.t > st.plan.epoch + last.start + last.duration);
    // (The closest of them: distant ones count too.)
    const passes = st.replay.result.events.filter((e: any) => e.body === 'venus' && e.kind === 'periapsis').sort((a: any, b: any) => a.altitude - b.altitude).map((e: any) => (e.t - st.plan.epoch) / 86400);
    return { burns: st.plan.burns.length, ap: after[0]?.altitude, venus: passes[0] };
  });
  expect(flown.burns).toBe(5);
  expect(Math.abs(flown.ap - 5e9)).toBeLessThan(0.01 * 5e9);
  const said = Number(/T\+(\d+)d/.exec((await out.locator('tr[data-leg="1"]').textContent())!)![1]);
  expect(Math.abs(said - flown.venus)).toBeLessThan(1);
  expect(errors).toEqual([]);
});

/** A departure that takes more than the upper stage has: it burns out, is dropped, and the probe finishes. */
/** Earth, Venus, Earth, 2:1 return, Mars, Jupiter in the planner, for Falcon 9 and the small probe. `turn`: the return's crank angle, deg. */
async function marsJupiter(page: Page, days: string[], turn: number): Promise<Locator> {
  await page.setViewportSize({ width: 1440, height: 950 });
  await fresh(page);
  await (await reveal(page, 'select.vehicle-preset')).selectOption('falcon-9');
  await settled(page);
  await page.evaluate(() => (window as any).sendit.editor.setSpacecraft({ wetMass: 2000, dryMass: 900, engines: [{ thrust: 400, isp: 320 }] }));
  await settled(page);
  await toolButton(page, 'planner').click();
  const pl = page.locator('.planner');
  await pl.getByRole('tab', { name: 'Flyby chain' }).click();
  await pl.evaluate((e) => { Object.assign(e.style, { left: '8px', top: '40px', width: '1310px', height: '865px' }); });
  for (const planet of ['Earth', 'Mars', 'Jupiter']) await pl.getByRole('button', { name: `Add ${planet} to the end of the chain` }).click();
  await expect(pl.locator('.pl-stop')).toHaveCount(6);
  for (const [i, body] of ['earth', 'venus', 'earth', 'earth', 'mars', 'jupiter'].entries()) await pl.locator(`select[title="Stop ${i + 1} body"]`).selectOption(body);
  await pl.locator('select[title="Leg 3 way round"]').selectOption('resonant');
  await pl.locator('select[title="Leg 3 resonance"]').selectOption('2:1');
  // (A date can push those after it along: from the last to the first, and then once more in order.)
  for (const i of [5, 4, 3, 2, 1, 0, 1, 2, 3, 4, 5]) if (await pl.getByLabel(`Stop ${i + 1} date`).first().isEnabled()) await setDay(pl, `Stop ${i + 1} date`, days[i]);
  const crank = pl.locator('input[title="Leg 3 crank angle"]');
  await crank.evaluate((e: HTMLInputElement, v) => { e.value = v; e.dispatchEvent(new Event('input')); e.dispatchEvent(new Event('change')); }, String(turn));
  await plotsReady(pl);
  return pl;
}

test('flyby chain: the flybys’ table says what each does to the speed about the Sun, and fits', async ({ page }) => {
  const pl = await marsJupiter(page, ['2027-12-04', '2028-06-12', '2029-02-20', '2031-02-20', '2031-05-22', '2033-08-28'], 180);
  const rows = await pl.locator('.pl-flybys tr').evaluateAll((trs) => trs.map((tr) => [...tr.children].map((c) => c.textContent!)));
  console.log(`Flybys: ${rows.map((r) => r.join(', ')).join(' | ')}`);
  const k = rows[0].indexOf('Speed vs Sun');
  expect(k).toBeGreaterThan(0);
  expect(rows[4][0]).toBe('5. Mars');
  // About +1.0 km/s, though its v∞ is the same in and out; a tenth more or less for half a day.
  const mars = Number(rows[4][k].replace(/[^\d]/g, ''));
  expect(rows[4][k]).toMatch(/^\+/);
  expect(Math.abs(mars - 1000)).toBeLessThan(300);
  // As long as its texts get.
  await pl.locator('.pl-flybys tr').nth(3).evaluate((tr) => {
    const c = tr.children;
    c[2].textContent = c[3].textContent = '123,456 km alt';
    c[5].textContent = '−12,345 m/s';
    c[6].innerHTML = '<b class="bad">below surface</b>';
  });
  for (const width of [460, 720, 900, 984, 1100, 1240, 1310, 1387, 1420]) {
    await pl.evaluate((e, w) => { Object.assign(e.style, { left: '8px', top: '40px', width: `${w}px`, height: '865px' }); }, width);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const m = await pl.locator('.pl-chain-result').evaluate((r) => {
      const tables = [...r.querySelectorAll('.pl-table')].map((t) => t.getBoundingClientRect());
      const spill = [...r.querySelectorAll('.pl-flybys :is(td, th)')].filter((c) => {
        const g = document.createRange();
        g.selectNodeContents(c);
        return g.getBoundingClientRect().right > c.getBoundingClientRect().right + 1;
      }).map((c) => c.textContent);
      const over = tables.some((a, i) => tables.some((b, j) => i < j && a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1));
      return { spill, over, wide: r.scrollWidth - r.clientWidth };
    });
    await pl.locator('.pl-flybys').scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${SHOTS}/4l-flyby-speed-${width}.png` });
    expect([m.spill, m.over, m.wide], `${width}`).toEqual([[], false, 0]);
  }
  expect(errors).toEqual([]);
});

test('flyby chain: Use this chain meets Mars when the leg on to Jupiter takes least', async ({ page }) => {
  test.setTimeout(600_000);
  const pl = await marsJupiter(page, ['2027-12-05', '2028-06-12', '2029-02-20', '2031-02-20', '2031-05-22', '2033-08-28'], 180);
  await pl.getByRole('button', { name: /^Search dates/ }).click();
  await searched(pl);
  await plotsReady(pl);
  console.log(`Mars and Jupiter chain: ${(await pl.locator('.pl-chain :is(.pl-ends, .pl-legs, .pl-burns)').allTextContents()).join(' | ')}`);
  const out = pl.locator('.pl-apply-out');
  await pl.getByRole('button', { name: /^Use this chain/ }).click();
  const t0 = Date.now();
  await expect(out).toHaveAttribute('data-state', /done|failed|canceled/, { timeout: 300_000 });
  const said = (await out.innerText()).replace(/\s*\n\s*/g, ' | ');
  console.log(`Low at Mars, ${((Date.now() - t0) / 1000).toFixed(1)} s: ${said}`);
  await out.locator('.pl-outcome').scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/8h-use-low-at-mars.png` });
  await expect(out).toHaveAttribute('data-state', 'done');
  await expect(out.locator('tr[data-ok="true"]')).toHaveCount(5);
  const [, all, planned] = /Burns ([\d,]+) m\/s in all, ([\d,]+) m\/s planned/.exec(said)!.map((q) => Number(q.replace(/,/g, '')));
  expect(all).toBeLessThan(planned + 150);
  expect(errors).toEqual([]);
});

test('flyby chain: Use this chain shares a departure between the upper stage of Falcon 9 and the small probe', async ({ page }) => {
  test.setTimeout(600_000);
  const pl = await marsJupiter(page, ['2027-08-22', '2028-05-23', '2029-02-14', '2031-02-14', '2031-05-19', '2033-04-23'], 150);
  console.log(`Mars and Jupiter chain: ${(await pl.locator('.pl-chain :is(.pl-ends, .pl-legs, .pl-burns)').allTextContents()).join(' | ')}`);
  const out = pl.locator('.pl-apply-out');
  await pl.getByRole('button', { name: /^Use this chain/ }).click();
  await expect(out).toHaveAttribute('data-state', /done|failed|canceled/, { timeout: 300_000 });
  console.log(`Shared departure: ${(await out.innerText()).replace(/\s*\n\s*/g, ' | ')}`);
  await out.locator('.pl-outcome').scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/8e-use-shared.png` });
  await expect(out).toHaveAttribute('data-state', 'done');
  await expect(out.locator('tr[data-ok="true"]')).toHaveCount(5);
  await expect(out.locator('.pl-by-stage')).toContainText(/is shared: the Falcon 9 Block 5 upper stage burns out after 5,2\d\d m\/s of it and is dropped, and the spacecraft finishes the last \d{3} m\/s in \d+ min\./);
  await out.locator('.pl-by-stage').scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/8f-use-shared-stages.png` });
  await settled(page);
  const flown = await page.evaluate(() => {
    const st = (window as any).sendit.store.get();
    const pass = (body: string) => Math.min(...st.replay.result.events.filter((e: any) => e.body === body && e.kind === 'periapsis').map((e: any) => e.altitude));
    return { burns: st.plan.burns.map((b: any) => b.stage), seps: st.plan.separations.length, venus: pass('venus'), jupiter: pass('jupiter') };
  });
  expect(flown.burns.slice(0, 2)).toEqual([1, 2]);
  expect(flown.seps).toBe(1);
  // (Not at the usual 500 km: the lowest safe pass at Jupiter is higher.)
  expect(Math.abs(flown.jupiter - 1000e3)).toBeLessThan(20e3);
  expect(errors).toEqual([]);
});

/** With an orbit about Jupiter there is too little left at the end: the legs stay, and both stages are added up. */
test('flyby chain: a shared departure that leaves too little for the capture says so, and each offer changes only what its button says', async ({ page }) => {
  test.setTimeout(900_000);
  const pl = await marsJupiter(page, ['2027-08-22', '2028-05-23', '2029-02-14', '2031-02-14', '2031-05-19', '2033-04-23'], 150);
  const out = pl.locator('.pl-apply-out');
  await pl.locator('select[title="At the last stop"]').selectOption('ellipse');
  await pl.locator('.pl-capture input').nth(1).fill('643000');
  await pl.locator('.pl-capture input').nth(1).press('Enter');
  await plotsReady(pl);
  await pl.getByRole('button', { name: /^Use this chain/ }).click();
  await expect(out).toHaveAttribute('data-state', 'failed', { timeout: 300_000 });
  console.log(`Shared departure, capture: ${(await out.innerText()).replace(/\s*\n\s*/g, ' | ')}`);
  await expect(out.locator('tr[data-ok="true"]')).toHaveCount(5);
  await expect(out.locator('.pl-short')).toContainText(/Falls short at the capture at Jupiter\. The departure takes 5,9\d\d m\/s, shared by two stages.*the spacecraft 2,506 m\/s: 7,7\d\d m\/s together/);
  await out.locator('.pl-outcome').scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/8g-use-shared-short.png` });
  // The plan is then as it was before the chain.
  const now = () => page.evaluate(() => { const { plan } = (window as any).sendit.store.get(); return [plan.spacecraft.wetMass, plan.burns.length]; });
  const ap = pl.locator('.pl-capture input').nth(1);
  await out.getByRole('button', { name: 'Change capture', exact: true }).click();
  await expect(ap).not.toHaveValue('643000');
  await expect(out).toBeEmpty();
  expect(await now()).toEqual([2000, 0]);
  await ap.fill('643000');
  await ap.press('Enter');
  await plotsReady(pl);
  await pl.getByRole('button', { name: /^Use this chain/ }).click();
  await expect(out).toHaveAttribute('data-state', 'failed', { timeout: 300_000 });
  await out.getByRole('button', { name: 'Change ship', exact: true }).click();
  await expect(out).toBeEmpty();
  await expect(ap).toHaveValue('643000');
  expect(await now()).toEqual([23000, 0]);
  expect(errors).toEqual([]);
});

/** The owner's case: the sandbox's 30 t spacecraft on Falcon 9, which burns out getting it to orbit, and a tight orbit about Jupiter. */
test('flyby chain: a ship that cannot fly a chain is offered one that can, and a looser orbit; a click changes them, and it flies', async ({ page }) => {
  test.setTimeout(600_000);
  const pl = await marsJupiter(page, ['2027-12-05', '2028-06-12', '2029-02-20', '2031-02-20', '2031-05-22', '2033-08-27'], 177);
  const craft = (wetMass: number, dryMass: number, thrust: number, isp: number) => page.evaluate((c) => (window as any).sendit.editor.setSpacecraft(c), { wetMass, dryMass, engines: [{ thrust, isp }] });
  const mass = () => page.evaluate(() => (window as any).sendit.store.get().plan.spacecraft.wetMass);
  const end = pl.locator('select[title="At the last stop"]');
  const ap = pl.locator('.pl-capture input').nth(1);
  const cost = pl.locator('.pl-capture-cost');
  const out = pl.locator('.pl-apply-out');
  const use = pl.getByRole('button', { name: /^Use this chain/ });
  await expect(cost).toBeHidden();
  await end.selectOption('ellipse');
  // To begin with, an orbit that the small probe can get into.
  await expect(ap).toHaveValue('3400000');
  await expect(cost).toHaveText(/^Takes [89]\d\d m\/s; the ship has [12],\d{3} m\/s left for it$/);
  await expect(cost).not.toHaveClass(/bad/);
  await ap.fill('643000');
  await ap.press('Enter');
  await expect(cost).toHaveText(/^Takes 3,0\d\d m\/s; the ship has [12],\d{3} m\/s left for it$/);
  await expect(cost).toHaveClass(/bad/);
  await craft(30000, 12000, 200e3, 450);
  await settled(page);
  await expect(cost).toHaveText(/; the ship has nothing left for it$/);
  await cost.scrollIntoViewIfNeeded();
  expect(await cost.evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0);
  await page.screenshot({ path: `${SHOTS}/8i-capture-cost.png` });
  await expect(use).toBeEnabled({ timeout: 120_000 });
  await use.click();
  await expect(out).toHaveAttribute('data-state', 'failed', { timeout: 300_000 });
  console.log(`30 t on Falcon 9: ${(await out.innerText()).replace(/\s*\n\s*/g, ' | ')}`);
  await outcomeInView(page, [/^Falls short at leg 1, Earth → Venus\./, /burned out getting this spacecraft to orbit/, /Choose the spacecraft preset “Interplanetary probe” and capture into 2,000 × [\d,]+ km alt/, /To keep the orbit of 2,000 × 643,000 km alt, choose the spacecraft preset “Hydrolox kick stage”/], '8i-use-offers');
  // Nothing has changed yet; a click changes both, and leaves the flying to the player.
  expect(await mass()).toBe(30000);
  await expect(ap).toHaveValue('643000');
  await out.getByRole('button', { name: 'Change ship and capture' }).click();
  await expect(ap).toHaveValue('2000000');
  await expect(out).toBeEmpty();
  expect(await mass()).toBe(2000);
  expect(await page.evaluate(() => (window as any).sendit.store.get().plan.burns.length)).toBe(0);
  await expect(cost).not.toHaveClass(/bad/);
  await settled(page);
  await expect(use).toBeEnabled({ timeout: 120_000 });
  await use.click();
  await expect(out).toHaveAttribute('data-state', /done|failed|canceled/, { timeout: 300_000 });
  console.log(`As offered: ${(await out.innerText()).replace(/\s*\n\s*/g, ' | ')}`);
  await expect(out).toHaveAttribute('data-state', 'done');
  await expect(out.locator('.pl-outcome')).toContainText(/^In orbit about Jupiter/);
  await page.screenshot({ path: `${SHOTS}/8i-use-offered.png` });
  expect(errors).toEqual([]);
});

/** The longest reports of a chain that falls short, in words like chain-remedy.ts's: two parts to add up, the capture named, two offers, long names. */
const LONG_REPORTS = [
  ['Falls short at leg 1, Neptune → Mercury.', 'The departure takes 14,573 m/s, and the spacecraft has 13,389 m/s. The Delta IV Heavy + Star 48BV upper stage burned out getting this spacecraft to orbit, and the spacecraft spent 1,657 m/s finishing the climb.',
    ['Choose the spacecraft preset “Interplanetary probe” and the vehicle preset Delta IV Heavy + Star 48BV and capture into 12,000 × 2,000,000 km alt: 11,297 m/s (up to 11,656 m/s with so small an engine). The orbit asked for takes 13,088 m/s, and that ship has 12,148 m/s left for it after the departure.', 'Change ship and capture'],
    ['To keep the orbit of 12,000 × 643,000 km alt, choose the spacecraft preset “Lunar injection stage” and the vehicle preset Delta IV Heavy + Star 48BV: its stages share the departure, and the spacecraft then has about 12,299 m/s for the rest.', 'Change ship'], 'Nothing was applied; the plan is unchanged.'],
  ['Falls short at the capture at Neptune.', 'The departure takes 5,973 m/s, shared by two stages, and the corrections and burns after it at least 13,495 m/s: 19,468 m/s together. The Delta IV Heavy + Star 48BV upper stage has 5,249 m/s and the spacecraft 2,506 m/s: 7,755 m/s together.',
    ['The capture is the problem: into 2,000 × 643,000 km alt it takes 13,089 m/s, and no ship here can do that after the rest. Choose the spacecraft preset “Lunar injection stage” and the vehicle preset Delta IV Heavy + Star 48BV, and capture into 2,000 × 2,000,000 km alt: 11,298 m/s (up to 11,725 m/s with so small an engine).', 'Change ship and capture'], 'The legs are in the plan, the capture burn is not: as it is, the ship flies past Neptune.'],
] as const;

test('flyby chain: what is said of a chain that falls short is all in view with its buttons, with room to spare, in any font', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 950 });
  await fresh(page);
  await toolButton(page, 'planner').click();
  const pl = page.locator('.planner');
  await pl.getByRole('tab', { name: 'Flyby chain' }).click();
  await pl.locator('select[title="At the last stop"]').selectOption('ellipse');
  await plotsReady(pl);
  const out = pl.locator('.pl-apply-out');
  // As chain-flight-view.ts and planner-ui.ts write it, with a table of six legs under it.
  const html = LONG_REPORTS.map(([head, what, ...parts]) => {
    const offers = parts.slice(0, -1).map(([t, b], i) => `<div class="pl-remedy">${t} <button type="button" class="ui-btn small" data-remedy="${i}">${b}</button></div>`).join('');
    return `<div class="ui-note error pl-short pl-outcome"><b>${head}</b> ${what} ${offers} ${parts.at(-1)}</div><div class="pl-apply-rest"><table class="pl-table pl-apply-legs"><tr><th>Leg</th><th>Result</th></tr>${'<tr><td>Leg 1<br><small>Earth → Venus</small></td><td>closest approach <b>12,060 km alt</b> (asked 12,069 km alt) at 2028-06-12 00:27 UTC; burn #1 4578.0 m/s</td></tr>'.repeat(6)}</table></div>`;
  });
  const wide = 'font-family: Verdana, "DejaVu Sans" !important';
  const styles = ['', 'letter-spacing: 0.7px !important', wide, `${wide}; letter-spacing: 0.3px !important`, 'font-size: 14px !important', `${wide}; font-size: 14px !important`];
  const style = await page.addStyleTag({ content: ' ' });
  await out.evaluate((e, h) => { e.innerHTML = h; }, html[0]);
  // (One size after another, and in each every font with every report: only what the page lays out anew by itself.)
  await outcomeInView(page, [], undefined, async (size) => {
    for (const [i, h] of html.entries()) {
      await out.evaluate((e, t) => { e.innerHTML = t; }, h);
      for (const css of styles) {
        await style.evaluate((e, t) => { e.textContent = t; }, css && `.planner * { ${css}; }`);
        const at = `report ${i + 1}, ${size}, ${css || 'as it is'}`;
        expect(await pl.evaluate(outcomeHidden), at).toEqual([]);
        // What is left of the tab when all but the table of legs is there. The table has it while nobody else needs it.
        const room = await pl.evaluate((e) => {
          const foot = e.querySelector('.pl-chain > .pl-foot')!;
          const { offsetHeight: legs } = foot.querySelector<HTMLElement>('.pl-apply-rest')!;
          return Math.round(foot.parentElement!.clientHeight - foot.scrollHeight + legs);
        });
        console.log(`Room, ${at}: ${room} px`);
        // (The check that counts is outcomeHidden, above: all of it in view and whole. This is a margin for the fonts of other machines.)
        expect(room, `room left, ${at}`).toBeGreaterThan(24);
      }
    }
    await style.evaluate((e) => { e.textContent = ''; });
    await out.evaluate((e, t) => { e.innerHTML = t; }, html[0]);
  });
  expect(errors).toEqual([]);
});

/** "Use this chain" (#161): Earth → Venus → Mercury from the Flyby chain tab, flown leg by leg by the planner. */
test('flyby chain: Use this chain flies Earth → Venus → Mercury into nodes, on target as planned', async ({ page }) => {
  test.setTimeout(600_000);
  await fresh(page, false);
  await (await reveal(page, 'select.mission-select')).selectOption('venus-to-mercury');
  await settled(page);
  await toolButton(page, 'planner').click();
  const pl = page.locator('.planner');
  await pl.getByRole('tab', { name: 'Flyby chain' }).click();
  await pl.locator('select[title="Stop 2 body"]').selectOption('venus');
  await pl.locator('select[title="Stop 3 body"]').selectOption('mercury');
  for (const [i, d] of ['2029-12-25', '2030-06-15', '2030-10-26'].entries()) {
    await setDay(pl, `Stop ${i + 1} date`, d);
  }
  await unfold(pl, 'Budget, colors and search');
  await pl.getByRole('button', { name: 'Check these dates' }).click();
  const legDates = pl.locator('.pl-legs tr[data-leg] td:nth-child(3)');
  await expect(legDates).toHaveText(['2029-12-25 → 2030-06-15', '2030-06-15 → 2030-10-26'], { timeout: 120_000 });
  // Off and back with the arrow keys on the plot's dot: the same dates give the same chain.
  await plotsReady(pl);
  // (Every number of the chain: the ends, the legs, the burns and the flybys.)
  const line = async () => (await pl.locator('.pl-chain :is(.pl-ends, .pl-result .pl-table)').allTextContents()).join(' | ');
  const first = await line();
  for (const key of ['ArrowRight', 'ArrowLeft']) await pl.getByRole('slider', { name: /^Leg 2 dot/ }).press(key);
  await expect(legDates).toHaveText(['2029-12-25 → 2030-06-15', '2030-06-15 → 2030-10-26'], { timeout: 30_000 });
  await expect.poll(line, { timeout: 30_000 }).toBe(first);
  const use = pl.getByRole('button', { name: /^Use this chain/ });
  await expect(use).toBeVisible({ timeout: 120_000 });
  console.log(`chain: ${await line()}`);
  const before = await page.evaluate(() => (window as any).sendit.store.get().plan.burns.length);
  expect(before).toBe(0);
  await use.click();
  const out = pl.locator('.pl-apply-out');
  await expect(out).toHaveAttribute('data-state', /done|failed|canceled/, { timeout: 540_000 });
  console.log(`use this chain: ${(await out.innerText()).replace(/\s*\n\s*/g, ' | ')}`);
  await out.locator('.pl-outcome').scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/8-use-chain.png` });
  // Leg 1 (departure and the Venus flyby) is flown and applied; the report covers each leg tried.
  await expect(out.locator('tr[data-leg="1"]')).toHaveAttribute('data-ok', 'true');
  await expect(out).toContainText('Applied');
  // Both legs on target as planned: the departure and the correction after Venus. (Nothing to correct: burns have no errors until they fire.)
  await expect(out).toHaveAttribute('data-state', 'done');
  await expect(out.locator('tr[data-leg="2"]')).toHaveAttribute('data-ok', 'true');
  const after = await page.evaluate(() => (window as any).sendit.store.get().plan.burns.length);
  expect(after).toBe(2);
  const venus = await replayClosest(page, 'venus');
  const mercury = await replayClosest(page, 'mercury');
  const ev = await page.evaluate(() => {
    const e = (window as any).sendit.store.get().replay.evaluation;
    return { success: e?.success, dv: e?.deltaV, objectives: e?.objectives.map((o: any) => `${o.ok ? 'ok' : 'NO'} ${o.detail}`) };
  });
  console.log(`as planned: Venus ${(venus / 1e3).toFixed(1)} km, Mercury ${(mercury / 1e3).toFixed(1)} km; ${JSON.stringify(ev)}`);
  expect(ev.success).toBe(true);
  // Nothing has been flown yet.
  await expect(page.getByText('Projected: goals met').first()).toBeVisible();
  expect(errors).toEqual([]);
});

test('porkchop dates follow the mission and its liftoff', async ({ page }) => {
  await fresh(page);
  await (await reveal(page, 'select.mission-select')).selectOption('mars-flyby');
  await settled(page);
  await toolButton(page, 'planner').click();
  const pl = page.locator('.planner');
  await expect(pl.locator('select[title="Departure body"]')).toHaveValue('earth');
  await expect(pl.locator('select[title="Arrival body"]')).toHaveValue('mars');
  const v = async (t: string) => pl.locator(`input[aria-label="${t}"]`).inputValue();
  // Liftoff 2028-11-20, 400-day limit: departures from liftoff around the late-2028 window, arrivals by the limit.
  expect(await v('Earliest departure')).toBe('2028-11-20');
  expect(await v('Latest departure') > '2028-12-31').toBe(true);
  expect(await v('Latest arrival') <= '2029-12-25').toBe(true);
  // The view clock is minutes past liftoff, on the same date: the dates count from liftoff.
  await expect(pl.locator('.pl-status')).toContainText('Dates suggested from liftoff');
  await expect(pl.locator('.pl-status')).toContainText('window departs around');
  expect(errors).toEqual([]);
});

test('check.html still reports PASS', async ({ page }) => {
  await page.goto(`${BASE}/check.html`);
  await expect(page.locator('body')).toContainText('PASS', { timeout: 120_000 });
});

test('split across a separation: a departure the upper stage cannot complete, split so the kick stage finishes it', async ({ page }) => {
  test.setTimeout(300_000);
  await fresh(page);
  await (await reveal(page, 'select.mission-select')).selectOption('jupiter-saturn');
  // Not settled(page) here: the mission's own plan (years in the parking orbit, the 200,000-event cap) is the
  // slowest replay in the game, and this test replaces it with the departure below before using any replay.
  // Waiting for it took 20-70 s locally and past 120 s on CI WebKit (#72); the next edit cancels it instead.
  await page.waitForFunction(() => (window as any).sendit.store.get().missionId === 'jupiter-saturn');
  await toolButton(page, 'planner').click();
  const pl = page.locator('.planner');
  await pl.locator('select[title="Arrival body"]').selectOption('jupiter');
  await unfold(pl, 'Dates');
  await setDay(pl, 'Earliest departure', '2034-05-15');
  await setDay(pl, 'Latest departure', '2034-08-15');
  await setDay(pl, 'Earliest arrival', '2035-09-01');
  await setDay(pl, 'Latest arrival', '2037-03-01');
  await pl.getByRole('button', { name: 'Compute porkchop' }).click();
  await expect(pl.locator('.pl-status')).toContainText('transfers in', { timeout: 60_000 });
  await pl.getByRole('button', { name: 'Select minimum' }).click();
  // Liftoff: the proposed opportunity (the last allowed one before departure) is chosen by default.
  await pl.getByRole('button', { name: 'Insert departure burn' }).click();
  await expect(pl.locator('.pl-use .pl-result')).toContainText('Inserted burn', { timeout: 60_000 });
  await settled(page);
  // The plain message: the active stage cannot complete it; the split is offered.
  const msg = await pl.locator('.pl-use .pl-result').innerText();
  console.log(`departure: ${msg.replace(/\s*\n\s*/g, ' | ')}`);
  expect(msg).toMatch(/cannot complete this departure: it has about \d+ of the \d+ m\/s\. Split it across a separation/);
  const intent = await page.evaluate(() => { const w = (window as any).sendit; const n = w.nodesOf(); const last = n[n.length - 1]; return { dv: Math.hypot(...last.node.dv), stage: last.stage, count: n.length, seps: (w.store.get().plan.separations ?? []).length }; });
  await page.screenshot({ path: `${SHOTS}/7-split-offered.png` });
  await pl.locator('.split-btn').click();
  await expect(pl.locator('.pl-use .pl-result')).toContainText('Split: the stage burns what it has');
  await settled(page);
  const after = await page.evaluate(() => {
    const w = (window as any).sendit;
    const s = w.store.get();
    const n = w.nodesOf();
    return {
      nodes: n.map((x: any) => ({ stage: x.stage, dv: Math.hypot(...x.node.dv), start: x.burn.start, duration: x.burn.duration, short: x.short })),
      seps: (s.plan.separations ?? []).map((x: any) => x.time),
      flown: s.replay.result.burns.map((b: any) => ({ burnTime: b.burnTime, deltaV: b.deltaV })),
      planned: s.plan.burns.map((b: any) => ({ start: b.start, duration: b.duration })),
      outcome: s.replay.result.outcome,
      leavesEarth: s.replay.result.events.some((e: any) => e.kind === 'soi-exit' && e.body === 'earth') || s.replay.result.events.some((e: any) => e.body === 'jupiter'),
      errors: document.querySelectorAll('.node-row .err, .plan-errors li').length,
    };
  });
  console.log(`after split: ${JSON.stringify(after)}`);
  await page.screenshot({ path: `${SHOTS}/7-split-applied.png` });
  expect(after.nodes).toHaveLength(intent.count + 1);
  expect(after.seps).toHaveLength(intent.seps + 1);
  const [a, b] = after.nodes.slice(-2);
  // The upper stage burns out, the separation follows its cutoff, the next stage finishes in the same direction.
  expect(a.stage).toBe(intent.stage);
  expect(b.stage).toBe(intent.stage + 1);
  expect(a.short).toBe(false);
  expect(b.short).toBe(false);
  const sep = after.seps[after.seps.length - 1];
  expect(sep).toBeGreaterThan(a.start + a.duration);
  expect(b.start).toBeGreaterThan(sep);
  // The replay flies both burns (the first one to its planned length) and the total is the unsplit intent.
  const fa = after.flown[after.flown.length - 2], fb = after.flown[after.flown.length - 1];
  expect(fa.burnTime).toBeGreaterThan(a.duration * 0.99);
  expect(fb.burnTime).toBeGreaterThan(b.duration * 0.99);
  expect(Math.abs(a.dv + b.dv - intent.dv) / intent.dv).toBeLessThan(1e-6);
  expect(Math.abs(fa.deltaV + fb.deltaV - intent.dv) / intent.dv).toBeLessThan(0.02);
  expect(after.errors).toBe(0);
  expect(errors).toEqual([]);
});
