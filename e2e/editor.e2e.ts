/**
 * The flight-plan editor, driven through the built site in Chromium: launch
 * and inclination, tuning a trans-lunar burn into a flyby, a lunar impact,
 * solving a mission, and a share link reproducing the replay digest.
 * Screenshots go to test-results/editor/ for a human to look at.
 * Edit-to-redraw latency is measured for a 10-day lunar flight and a 2-year
 * interplanetary coast and printed.
 */
import { expect, test, type Page } from './test';
import { openWindow, reveal, setFlightLength } from './windows';
import { clickableTrajectoryPoint } from './view';
import { enterCenter, flyGeo, solveGeo } from './geo';
import { CAMPAIGN } from '../src/mission/campaign';
import { initialMissionPlan } from '../src/mission/objectives';
import { encodePlan, type MissionPlan } from '../src/mission/plan';
import { WORLD_FINGERPRINT } from '../src/mission/world';

const BASE = 'http://localhost:4173';
const SHOTS = 'test-results/editor';

test.skip(({ browserName }) => browserName === 'firefox', 'Firefox: these flows run in Chromium and WebKit; Firefox has the smaller smoke.e2e.ts (and CI Linux Firefox has no WebGL)');
// Serial: the last test looks at the console errors of all the others. (Kept whole in one CI shard: scripts/ci-shards.mjs.)
test.describe.configure({ mode: 'serial' });

interface Snapshot {
  outcome: string;
  digest: string;
  latency: number;
  replayMs: number;
  events: { kind: string; body: string; alt: number; speed: number }[];
  objectives: boolean[] | null;
  success: boolean | null;
  score: number | null;
}

const errors: string[] = [];
function watch(page: Page): void {
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(e.message));
}

/** Wait until the replay shown is of the current plan, and return it. */
async function settled(page: Page): Promise<Snapshot> {
  await page.waitForFunction(() => {
    const s = (window as any).sendit?.store.get();
    return s && s.replay && s.replay.plan === s.plan && s.replayStatus === 'idle';
  }, null, { timeout: 60_000 });
  return page.evaluate(() => {
    const s = (window as any).sendit.store.get();
    const r = s.replay;
    return {
      outcome: r.result.outcome,
      digest: r.result.digest,
      latency: r.latencyMs,
      replayMs: r.replayMs,
      events: r.result.events.filter((e: any) => e.kind !== 'apoapsis').map((e: any) => ({ kind: e.kind, body: e.body, alt: e.altitude, speed: e.speed })),
      objectives: r.evaluation ? r.evaluation.objectives.map((o: any) => o.ok) : null,
      success: r.evaluation ? r.evaluation.success : null,
      score: r.evaluation ? r.evaluation.score : null,
    };
  });
}

async function fresh(page: Page): Promise<void> {
  watch(page);
  await page.goto(`${BASE}/`);
  await page.evaluate(() => localStorage.clear());
  await settled(page); // WebKit reports the outgoing page's in-flight worker fetches as errors if it is reloaded mid-load
  await page.goto(`${BASE}/`);
  await settled(page);
}

async function enter(page: Page, selector: string, value: string): Promise<void> {
  const i = await reveal(page, selector);
  await i.fill(value);
  await i.press('Enter');
}

function moonCa(s: Snapshot): number {
  const ps = s.events.filter((e) => e.body === 'moon' && (e.kind === 'periapsis' || e.kind === 'impact'));
  return ps.length ? Math.min(...ps.map((e) => e.alt)) : Infinity;
}

async function lunarSetup(page: Page): Promise<void> {
  // Launch from Kourou into the Moon's plane (liftoff and azimuth from the launch-window helpers, entered by hand).
  await (await reveal(page, 'select[title="Launch site"]')).selectOption('kourou');
  await settled(page);
  await enter(page, 'input[title^="Liftoff"]', '2027-01-10 20:23:04 TDB');
  await settled(page);
  await enter(page, 'input[title^="Inertial launch azimuth"]', '62.7669');
  await settled(page);
}

/** Wait until the app has drawn `k` more frames (screen positions read after this match the camera). */
async function frames(page: Page, k = 2): Promise<void> {
  const n0 = await page.evaluate(() => (window as any).sendit.renders());
  await page.waitForFunction(([n, kk]) => (window as any).sendit.renders() >= n + kk, [n0, k] as const);
}

async function addNodeByClick(page: Page, tMission: number): Promise<void> {
  // Look at the parking orbit from above so the click lands on it.
  await page.evaluate(() => { const w = (window as any).sendit; w.camera.setDistance(4e7, true); w.store.set({ paused: true }); });
  // Whichever camera direction shows the point at tMission clickable (body frames are pole-up: see e2e/view.ts).
  const p = await clickableTrajectoryPoint(page, [tMission]);
  const before = await page.evaluate(() => (window as any).sendit.nodesOf().length);
  // A click picks the point (no node yet); "Add node here" adds it.
  await page.mouse.click(p.x, p.y);
  await expect(page.locator('.tap-pop')).toBeVisible();
  expect(await page.evaluate(() => (window as any).sendit.nodesOf().length)).toBe(before);
  await page.locator('.tap-pop').getByRole('button', { name: 'Add node here' }).click();
  await page.waitForFunction(() => (window as any).sendit.store.get().selectedNode !== null);
}

test('launch from a site: inclination follows azimuth, range safety is enforced', async ({ page }) => {
  await fresh(page);
  const inc = page.locator('.inc-value');
  await openWindow(page, 'launch');
  await enter(page, 'input[title^="Inertial launch azimuth"]', '90');
  const at90 = await inc.textContent();
  await enter(page, 'input[title^="Inertial launch azimuth"]', '45');
  const at45 = await inc.textContent();
  await settled(page);
  expect(parseFloat(at90!)).toBeCloseTo(28.4, 0);
  expect(parseFloat(at45!)).toBeGreaterThan(50);
  // Target inclination helper.
  await enter(page, 'input[title^="Target inclination"]', '51.6');
  await page.getByRole('button', { name: /Northerly/ }).click();
  await settled(page);
  expect(parseFloat((await inc.textContent())!)).toBeCloseTo(51.6, 1);
  await page.screenshot({ path: `${SHOTS}/1-launch-inclination.png` });
  // Typed outside the corridor: the editor keeps the nearest limit and says so; nothing is refused.
  const azField = page.locator('input[title^="Inertial launch azimuth"]');
  await enter(page, 'input[title^="Inertial launch azimuth"]', '200');
  await expect(page.locator('section.start .ui-number-said:visible')).toContainText('Azimuth kept within');
  expect(await page.locator('section.start .ui-note.error').allTextContents(), 'no refusal').not.toContainEqual(expect.stringContaining('outside'));
  const kept = await page.evaluate(() => (window as any).sendit.store.get().plan.start.params[1] as number);
  expect(kept).toBeLessThan(200);
  expect(kept).toBeGreaterThan(90);
  await expect(azField).toHaveValue(kept.toFixed(1));
  await settled(page);
  expect(parseFloat((await inc.textContent())!)).toBeGreaterThan(28.4); // inclination still follows the (kept) azimuth
  // A plan that arrives with an out-of-corridor azimuth (a stored or shared plan, not typed): plan validation
  // (mission layer) refuses the launch, the editor says so, does not fly it and does not change it silently.
  await page.evaluate(() => {
    const w = (window as any).sendit;
    const plan = structuredClone(w.store.get().plan);
    plan.start.params[1] = 200;
    w.store.set({ plan });
  });
  await expect(page.locator('.launch-box .ui-note.error', { hasText: 'outside' })).toBeVisible();
  const flown = await page.evaluate(() => {
    const s = (window as any).sendit.store.get();
    return { replayIsCurrent: s.replay?.plan === s.plan, status: s.replayStatus, az: s.plan.start.params[1] };
  });
  expect(flown).toEqual({ replayIsCurrent: false, status: 'idle', az: 200 });
  await page.screenshot({ path: `${SHOTS}/1b-range-safety.png` });
});

test('trans-lunar burn tuned into a flyby, then a lunar impact flagged as failure; latency of a 10-day flight', async ({ page }) => {
  await fresh(page);
  await lunarSetup(page);
  await addNodeByClick(page, 3019.5);
  // Precise numeric entry: node time and prograde delta-v.
  await enterCenter(page, 3019.5);
  await enter(page, 'input[title="Prograde delta-v, m/s"]', '3100');
  let s = await settled(page);
  const ca: number[] = [moonCa(s)];
  // Coarse nudges from the keyboard: Shift is the large step (10 m/s).
  await page.locator('canvas#view').focus();
  for (let k = 0; k < 6; k++) {
    await page.keyboard.press('Shift+KeyW');
    s = await settled(page);
    ca.push(moonCa(s));
  }
  await enter(page, 'input[title="Prograde delta-v, m/s"]', '3167.2');
  s = await settled(page);
  ca.push(moonCa(s));
  console.log('closest lunar approach altitude while tuning (km):', ca.map((x) => (Number.isFinite(x) ? Math.round(x / 1000) : 'none')).join(' -> '));
  expect(moonCa(s)).toBeGreaterThan(100e3);
  expect(moonCa(s)).toBeLessThan(10_000e3);
  await openWindow(page, 'results');
  await expect(page.locator('.event-row.closest, .event-row.k-periapsis').filter({ hasText: 'Moon' }).first()).toBeVisible();
  await (await reveal(page, 'select.frame-kind')).selectOption('rotating');
  await page.evaluate(() => (window as any).sendit.camera.setDistance(1.2e9, true));
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${SHOTS}/2-lunar-flyby.png` });

  // Latency: ten fine nudges (Alt: small step, 0.1 m/s) on the 10-day flight.
  const lat: number[] = [];
  const rep: number[] = [];
  for (let k = 0; k < 10; k++) {
    await page.keyboard.press(k % 2 ? 'Alt+KeyS' : 'Alt+KeyW');
    s = await settled(page);
    await page.waitForTimeout(50);
    lat.push(await page.evaluate(() => (window as any).sendit.metrics.redrawLatencyMs));
    rep.push(s.replayMs);
  }
  console.log(`10-day lunar flight: replay ${median(rep).toFixed(0)} ms median, edit->redraw ${median(lat).toFixed(0)} ms median (max ${Math.max(...lat).toFixed(0)} ms)`);

  // Impact: the burn about 30 s later. Try a few times around that; one of them impacts (the burn has not been flown,
  // so it flies exactly as planned and the search is deterministic).
  await (await reveal(page, 'select.frame-kind')).selectOption('inertial');
  const tried: string[] = [];
  for (const ign of ['3049.5', '3044.5', '3054.5', '3039.5', '3059.5', '3034.5', '3064.5']) {
    await enterCenter(page, Number(ign));
    s = await settled(page);
    tried.push(`${ign}: ${s.outcome} (Moon ${Number.isFinite(moonCa(s)) ? Math.round(moonCa(s) / 1000) : 'none'} km)`);
    if (s.outcome === 'impact') break;
  }
  console.log('impact search:', tried.join('; '));
  expect(s.outcome, tried.join('; ')).toBe('impact');
  await openWindow(page, 'results');
  await expect(page.locator('.outcome.fail')).toContainText('IMPACT');
  await expect(page.locator('.event-row.failure').first()).toContainText('IMPACT');
  await page.locator('.event-row.failure').first().click();
  await page.locator('.event-row.failure button').first().click();
  await page.evaluate(() => (window as any).sendit.camera.setDistance(2e7, true));
  await page.waitForTimeout(2500);
  await page.screenshot({ path: `${SHOTS}/3-lunar-impact.png` });
  await expect(page.locator('.label.marker.failure .text')).toBeVisible();
});

test('solve the geostationary mission by numeric entry; objectives turn complete', async ({ page }) => {
  await fresh(page);
  await (await reveal(page, 'select.mission-select')).selectOption('geo-from-leo');
  await settled(page);
  // The reference approach: the upper stage flies the transfer, a separation drops it, the satellite circularises
  // and trims out the execution errors.
  const stages = await solveGeo(page);
  const L = await page.evaluate(() => (window as any).sendit.store.get().plan.lowerStages.length);
  expect(stages).toEqual([L - 1, L, L, L]);
  await expect(page.locator('.node-row .ui-tag')).toHaveText(['S3', 'SC', 'SC', 'SC']);
  await openWindow(page, 'results');
  await openWindow(page, 'mission');
  // Not flown yet: nothing is complete. Flown, with the errors its trims were solved against, it is.
  await expect(page.getByText('MISSION COMPLETE')).toHaveCount(0);
  await expect(page.locator('.obj.ok')).toHaveCount(0);
  // A blue dot for each goal the plan meets, a cross for the others, the same in both panels.
  const planned = await page.evaluate(() => (window as any).sendit.store.get().replay.evaluation.objectives.map((o: any) => (o.ok ? '●' : '✗')));
  expect(planned).toHaveLength(3);
  await expect(page.locator('.obj > .mark')).toHaveText(planned);
  await expect(page.locator('.evidence-list li > .mark')).toHaveText(planned);
  // The orbit's requirements, each with its own mark, the same in both panels (#219): not held as planned, since its trims
  // correct errors it has not had.
  const parts = async (panel: string) => ({ marks: await page.locator(`${panel} .opart > .mark`).allTextContents(), rows: await page.locator(`${panel} .opart > span:not(.mark)`).allTextContents() });
  const before = await parts('.objectives');
  expect(before.rows.map((x) => x.split(' ')[0])).toEqual(['Height', 'Inclination', 'Held']);
  expect(before.marks[2]).toBe(planned[0]);
  expect(await parts('.evidence-list')).toEqual(before);
  await flyGeo(page);
  const s = await settled(page);
  expect(s.success).toBe(true);
  expect(s.objectives!.every(Boolean)).toBe(true);
  await expect(page.locator('.score.success')).toContainText('MISSION COMPLETE');
  await expect(page.locator('.obj.ok')).toHaveCount(3);
  await expect(page.locator('.evidence-list li.ok')).toHaveCount(3);
  for (const panel of ['.objectives', '.evidence-list']) await expect(page.locator(`${panel} .opart.ok > .mark`)).toHaveText(['✓', '✓', '✓']);
  await expect(page.locator('.objectives .opart').last()).toContainText('3 of 3');
  await expect(page.locator('.objectives .obj').last()).toContainText(/took [\d.]+ of [\d.]+ days/);
  // Back to two revolutions before the end, all burns flown: what is done is checked already, the hold and the time are still ahead. Looking ahead changes nothing.
  await page.evaluate(() => { const w = (window as any).sendit, x = w.store.get(); w.rewindTo(x.replay.evaluation.missionTime - 2 * 86164); });
  await settled(page);
  for (const look of [false, true]) {
    if (look) await page.evaluate(() => { const w = (window as any).sendit; w.store.set({ t: w.store.get().replay.result.finalT }); });
    for (const panel of ['.objectives .obj', '.evidence-list li']) {
      await expect(page.locator(`${panel} > .mark`)).toHaveText(['●', '✓', '●']);
      await expect(page.locator(`${panel} .opart > .mark`)).toHaveText(['✓', '✓', '●']);
      // Both rows give the same moment, still to come.
      await expect(page.locator(`${panel} .opart`).last()).toContainText(/1\.\d of 3 so far; the third completes at T\+/);
      await expect(page.locator(panel).last()).toContainText(/on track to finish at T\+.* before the limit/);
      expect(await page.locator(`${panel} .opart .time-toggle`).textContent()).toBe(await page.locator(panel).last().locator('.time-toggle').textContent());
    }
  }
  await expect(page.getByText('MISSION COMPLETE')).toHaveCount(0);
  await page.evaluate(() => (window as any).sendit.flyTo(Infinity));
  await settled(page);
  await expect(page.locator('.score.success')).toContainText('MISSION COMPLETE');
  await page.evaluate(() => (window as any).sendit.camera.setDistance(1.6e8, true));
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${SHOTS}/4-geo-solved.png` });
  // The mission opens in Earth's surface frame: on geostationary orbit the craft holds still over one longitude.
  expect(await page.evaluate(() => (window as any).sendit.store.get().frame.kind)).toBe('surface');
  await openWindow(page, 'map');
  await expect(page.locator('.frame-note')).toContainText("Rotating with Earth's surface");
  await page.evaluate(() => (window as any).sendit.camera.setDistance(2.2e8, true));
  await frames(page);
  const pts = await page.evaluate(() => [1.5, 2.25, 3, 3.75, 4.5].map((d) => (window as any).sendit.screenAt(d * 86400)));
  const spread = Math.max(...pts.map((p: { x: number; y: number }) => Math.hypot(p.x - pts[0].x, p.y - pts[0].y)));
  console.log(`geo in surface frame: on-screen spread over 3 days ${spread.toFixed(1)} px`);
  expect(spread).toBeLessThan(6);
  await page.evaluate(() => (window as any).sendit.store.set({ t: (window as any).sendit.store.get().plan.epoch + 2 * 86400, paused: true }));
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${SHOTS}/4b-geo-surface-frame.png` });
});

test('share link reproduces the flight', async ({ page, browser }) => {
  await fresh(page);
  await lunarSetup(page);
  await openWindow(page, 'burn');
  await page.getByRole('button', { name: '+ Node at cursor' }).click();
  await enter(page, 'input.met-input', '3069.5');
  await enter(page, 'input[title="Prograde delta-v, m/s"]', '3170.25');
  const a = await settled(page);
  const url = await page.evaluate(() => (window as any).sendit.shareUrl());
  expect(url).toContain('#m=sandbox&p=');
  // Reload keeps work (local storage).
  await page.reload();
  expect((await settled(page)).digest).toBe(a.digest);
  // Someone else opens the link. Reduced motion: a context of the test's own has the orbit animation on, which redraws all
  // the time and, drawn in software, made everything after it several times slower (#443).
  const other = await browser.newContext({ reducedMotion: 'reduce' });
  const p2 = await other.newPage();
  watch(p2);
  await p2.goto(url);
  const b = await settled(p2);
  expect(b.digest).toBe(a.digest);
  await openWindow(p2, 'results');
  await expect(p2.locator('.digest')).toContainText(a.digest);
  await p2.screenshot({ path: `${SHOTS}/5-shared-link.png` });
  await other.close();
});

test('a corrupted link and a link from another data set are reported', async ({ page }) => {
  await fresh(page);
  const enc = await page.evaluate(() => new URL((window as any).sendit.shareUrl()).hash);
  expect(enc).toContain('#m=sandbox&p=');
  // A new page for each link, one open at a time (only the hash differs, so the app would not load again).
  const open = async (hash: string) => {
    await page.goto('about:blank');
    await page.goto(`${BASE}/${hash}`);
  };
  // A corrupted link.
  await open('#m=sandbox&p=Uxyz@@');
  await expect(page.locator('.notice')).toContainText('Could not load the shared plan', { timeout: 30_000 });
  await settled(page);
  // A link from another data set: version mismatch, refused until adopted.
  // Flip the data fingerprint bytes (offset 4..7) in the encoded plan.
  const params = new URLSearchParams(enc.slice(1));
  const bytes = Buffer.from(params.get('p')!, 'base64url');
  bytes[4] ^= 0xff;
  await open(`#m=sandbox&p=${bytes.toString('base64url')}`);
  await expect(page.locator('.notice')).toContainText('version mismatch', { timeout: 30_000 });
  const c = await settled(page);
  expect(c.outcome).toBe('version-mismatch');
  await page.screenshot({ path: `${SHOTS}/6-version-mismatch.png` });
});

test('a link from a launch site that was removed opens with a notice, and flies once another is picked', async ({ page }) => {
  watch(page);
  // As shared by the release before (physics model 4), when the equatorial reference site was one of the sites.
  const m = CAMPAIGN.find((x) => x.id === 'lunar-flyby')!;
  const plan = initialMissionPlan(m, WORLD_FINGERPRINT);
  const burn = { start: 3000, duration: 60, stage: 1, engine: 0, direction: [1, 0, 0], frame: { kind: 'orbital', body: 'earth' } } as const;
  const old = { ...plan, model: 4, start: { ...plan.start, site: 'equator' }, burns: [burn] } as unknown as MissionPlan;
  await page.goto(`${BASE}/#m=lunar-flyby&p=${encodePlan(old)}`);
  await expect(page.locator('.notice').filter({ hasText: 'launch site that was removed from the game' })).toBeVisible({ timeout: 30_000 });
  const site = await reveal(page, 'select[title="Launch site"]');
  await expect(site).toHaveValue(''); // none stands in for it
  await expect(site.locator('option[value="equator"]')).toHaveCount(0);
  await expect(page.locator('.float-win[data-panel="launch"]')).toContainText('was removed from the game: pick another site');
  const state = () => page.evaluate(() => { const s = (window as any).sendit.store.get(); return { mission: s.missionId, site: s.plan.start.site, burns: s.plan.burns.length, flown: !!s.replay }; });
  expect(await state()).toEqual({ mission: 'lunar-flyby', site: 'equator', burns: 1, flown: false });
  for (const w of ['vehicle', 'burn', 'planner', 'results', 'orbit'] as const) await openWindow(page, w); // each has to cope with no flight
  await page.screenshot({ path: `${SHOTS}/8-removed-site.png` });
  await (await reveal(page, 'select[title="Launch site"]')).selectOption('kourou');
  await settled(page);
  expect(await state()).toEqual({ mission: 'lunar-flyby', site: 'kourou', burns: 1, flown: true });
});

test('2-year interplanetary coast: edit-to-redraw latency', async ({ page }) => {
  await fresh(page);
  await (await reveal(page, 'select[title="How the flight starts"]')).selectOption('state');
  await settled(page);
  await (await reveal(page, 'select[title="Body the orbit is about"]')).selectOption('sun');
  await enter(page, 'input[aria-label="Periapsis altitude, km"]', '148900000');
  await enter(page, 'input[aria-label="Apoapsis altitude, km"]', '228000000');
  await setFlightLength(page, '730');
  let s = await settled(page);
  await openWindow(page, 'burn');
  await page.getByRole('button', { name: '+ Node at cursor' }).click();
  await enter(page, 'input.met-input', '20d');
  s = await settled(page);
  await page.locator('canvas#view').focus(); // plain W / S: the medium step, 1 m/s
  const lat: number[] = [];
  const rep: number[] = [];
  for (let k = 0; k < 10; k++) {
    await page.keyboard.press(k % 2 ? 'KeyS' : 'KeyW');
    s = await settled(page);
    await page.waitForTimeout(50);
    lat.push(await page.evaluate(() => (window as any).sendit.metrics.redrawLatencyMs));
    rep.push(s.replayMs);
  }
  console.log(`2-year coast: replay ${median(rep).toFixed(0)} ms median, edit->redraw ${median(lat).toFixed(0)} ms median (max ${Math.max(...lat).toFixed(0)} ms), outcome ${s.outcome}`);
  await (await reveal(page, 'select.frame-kind')).selectOption('barycentric');
  await page.evaluate(() => (window as any).sendit.camera.setDistance(8e11, true));
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${SHOTS}/7-two-year-coast.png` });
});

test('no console errors in the editor flows', () => {
  const real = errors.filter((e) => !/GL Driver Message|GPU stall/.test(e));
  expect(real, real.join('\n')).toEqual([]);
});

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}
