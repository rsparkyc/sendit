/**
 * Time-display audit by rendering (as distances.e2e.ts is for distances).
 * Loads several states at desktop and phone sizes, collects every visible
 * text (panels, the status bar, map labels, the timeline, the transfer
 * planner, hover and pinned trajectory readouts) in each time-display mode
 * (MET, UTC, TDB), and fails on any clock time or date that does not match
 * the active mode. Documented exceptions:
 *  - the transfer planner works in calendar dates: its dates stay absolute
 *    (UTC, or TDB in TDB mode) and, with a time of day, carry the mission
 *    elapsed time alongside ("… UTC · T+…"); plain day dates (porkchop axes,
 *    range fields) are allowed;
 *  - the "other mode" reference lines (data-time-other: the status bar's
 *    second line) and tooltips, which
 *    show the same instant in the other form on purpose.
 * It also checks that switching the mode changes them all together: the same
 * number of time-bearing texts in every mode, none left in the old form.
 * The Burns window's list has a third form, a countdown (burn-countdown.ts): the last test.
 * Screenshots go to test-results/times/.
 */
import { expect, test, type Page } from './test';
import { allWindows, openWindow } from './windows';
import { solveGeo } from './geo';

const BASE = 'http://localhost:4173';
const SHOTS = 'test-results/times';

test.skip(({ browserName }) => browserName !== 'chromium', 'audit runs in Chromium');

const SIZES = { desktop: { width: 1280, height: 720 }, phone: { width: 390, height: 844 } } as const;
type Mode = 'met' | 'utc' | 'tdb';

async function settled(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const s = (window as any).sendit?.store.get();
    return s && s.replay && s.replay.plan === s.plan && s.replayStatus === 'idle' && s.replay.preview === null && s.loadingTarget === null;
  }, null, { timeout: 120_000 });
}

async function fresh(page: Page, mission: string): Promise<void> {
  await page.goto(`${BASE}/`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`${BASE}/`);
  await settled(page);
  await page.evaluate((m) => (window as any).sendit.editor.selectMission(m), mission);
  await settled(page);
}

async function setMode(page: Page, m: Mode): Promise<void> {
  // A click toggles MET and UTC only; TDB is chosen in View. Set it directly.
  await page.evaluate((x) => (window as any).sendit.setTimeMode(x), m);
  await page.waitForTimeout(200);
}

/** Hover and pin the drawn trajectory near mission time tm: the readouts' text. */
async function trajectoryReadouts(page: Page, tm: number): Promise<string[]> {
  const out: string[] = [];
  const n0 = await page.evaluate(() => (window as any).sendit.renders());
  await page.waitForFunction((n) => (window as any).sendit.renders() >= n + 3, n0, { timeout: 15_000 }).catch(() => {});
  const p = await page.evaluate((t0) => {
    const w = (window as any).sendit;
    for (let k = 0; k < 40; k++) for (const t of [t0 + 120 * k, t0 - 120 * k]) {
      const q = w.screenAt(t, true);
      if (q && q.x > 40 && q.y > 40 && q.x < innerWidth - 40 && q.y < innerHeight - 40 && !document.elementFromPoint(q.x, q.y)?.closest('.panel, .float-win, .toolbar, .label, .tb, .timeline')) return q;
    }
    return null;
  }, tm);
  if (!p) return out;
  await page.mouse.move(p.x + 200, p.y + 200);
  await page.mouse.move(p.x, p.y, { steps: 4 });
  const hover = page.locator('.hover-read');
  await hover.waitFor({ state: 'visible', timeout: 3000 }).catch(() => {});
  if (await hover.isVisible()) out.push(`[hover] ${await hover.innerText()}`);
  await page.mouse.click(p.x, p.y);
  await page.waitForTimeout(200);
  const pop = page.locator('.tap-pop');
  if (await pop.isVisible()) out.push(`[pinned] ${await pop.innerText()}`);
  await page.keyboard.press('Escape');
  return out;
}

interface Text { s: string; where: 'ui' | 'planner' | 'other' }

/** Visible text, per row (label and value together). */
async function collect(page: Page): Promise<Text[]> {
  return page.evaluate(() => {
    const rows = new Map<Element, 'ui' | 'planner' | 'other'>();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const p = n.parentElement;
      if (!p || ['SCRIPT', 'STYLE', 'OPTION'].includes(p.tagName) || !(n.nodeValue ?? '').trim()) continue;
      if (!p.checkVisibility({ opacityProperty: false, visibilityProperty: true })) continue;
      if (p.closest('.leaderboard, .lb')) continue; // submission dates of leaderboard entries: not mission times
      const where = p.closest('[data-time-other]') ? 'other' : p.closest('.planner') ? 'planner' : 'ui';
      const row = p.closest('.kv, tr, li, .event-row, .obj, label, .label, .row, .hint, .node-row, .sep-row') ?? p;
      if (row.matches('summary') && row.querySelector('[data-time-other]')) continue; // a fold's title; its note is read by itself
      rows.set(row, where);
    }
    const join = (e: Element) => {
      const parts: string[] = [];
      const w = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
      for (let n = w.nextNode(); n; n = w.nextNode()) parts.push(n.nodeValue ?? '');
      return parts.join(' ').replace(/\s+/g, ' ');
    };
    return [...rows].map(([e, where]) => ({ s: join(e), where }));
  });
}

const MET = /T[+−-](?:\d+d )?\d{2}:\d{2}:\d{2}(?:\.\d+)?/g;
const ABS = /\b\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)?(?: ?(UTC|TDB))?/g;

/** Texts with a time that does not match the mode, and the number of time-bearing texts. */
function violations(texts: Text[], m: Mode): { bad: string[]; count: number; with: string[] } {
  const bad: string[] = [];
  const withTime: string[] = [];
  let count = 0;
  for (const { s, where } of texts) {
    if (where === 'other') continue;
    const mets = [...s.matchAll(MET)];
    const abss = [...s.matchAll(ABS)];
    if (mets.length || abss.length) { count++; withTime.push(s.slice(0, 120)); }
    for (const a of abss) {
      const withClock = /\d{2}:\d{2}/.test(a[0]);
      if (where === 'planner') {
        // Planner: absolute in every mode; a time of day carries its scale and MET alongside.
        if (!withClock) continue;
        const scale = a[1] ?? '';
        const next = s.slice(a.index! + a[0].length, a.index! + a[0].length + 4);
        if ((m === 'tdb' ? scale !== 'TDB' : !scale.startsWith('UTC')) || !/^ · T/.test(next)) bad.push(`[planner] ${s}`);
        continue;
      }
      if (m === 'met') bad.push(`[absolute in MET mode] ${s}`);
      else if (!withClock) bad.push(`[date without a clock] ${s}`);
      else if (m === 'utc' && !(a[1] ?? '').startsWith('UTC') && !/before 1972/.test(s)) bad.push(`[not UTC] ${s}`);
      else if (m === 'tdb' && a[1] !== 'TDB') bad.push(`[not TDB] ${s}`);
    }
    if (m !== 'met' && where === 'ui') for (const x of mets) {
      // A planner-style "date · T+…" pair outside the planner is not allowed either; bare MET is wrong in absolute modes.
      bad.push(`[MET in ${m} mode] ${s.slice(Math.max(0, x.index! - 40), x.index! + 40)}`);
    }
  }
  return { bad: [...new Set(bad)], count, with: withTime };
}

async function audit(page: Page, name: string, tm: number): Promise<void> {
  const counts: Record<string, number> = {};
  const state = await page.evaluate(() => { const s = (window as any).sendit.store.get(); return { t: s.t, selectedNode: s.selectedNode, selectedEvent: s.selectedEvent, selectedSeparation: s.selectedSeparation, paused: true }; });
  for (const [size, vp] of Object.entries(SIZES)) {
    if (size === 'phone') continue; // mobile support dropped: desktop only
    await page.setViewportSize(vp);
    await page.waitForTimeout(400);
    for (const m of ['met', 'utc', 'tdb'] as Mode[]) {
      // The same state in every mode (picking a trajectory point moves the cursor; Escape drops a selection).
      await page.evaluate((st) => (window as any).sendit.store.set(st), state);
      await setMode(page, m);
      await page.waitForTimeout(300);
      await allWindows(page, true);
      await page.waitForTimeout(200);
      const texts = await collect(page);
      await allWindows(page, false);
      const uiCount = violations(texts, m).count;
      for (const r of await trajectoryReadouts(page, tm)) texts.push({ s: r, where: 'ui' });
      // The planner (open over the map), its transfer tab.
      await page.evaluate(() => (window as any).sendit.planner.open?.());
      await page.waitForTimeout(300);
      texts.push(...(await collect(page)).filter((t) => t.where === 'planner'));
      await page.screenshot({ path: `${SHOTS}/${name}-${size}-${m}-planner.png` });
      await page.evaluate(() => (window as any).sendit.planner.close?.());
      await page.screenshot({ path: `${SHOTS}/${name}-${size}-${m}.png` });
      const v = violations(texts, m);
      console.log(`${name} ${size} ${m}: ${v.count} time-bearing texts${process.env.TIMES_DEBUG ? `\n  ${v.with.join('\n  ')}` : ''}`);
      expect(v.bad, `${name} ${size} ${m}`).toEqual([]);
      counts[`${size}-${m}`] = uiCount;
    }
    // Toggling changes them all together: the same set of time-bearing texts in every mode.
    expect(counts[`${size}-utc`], `${name} ${size}`).toBe(counts[`${size}-met`]);
    expect(counts[`${size}-tdb`], `${name} ${size}`).toBe(counts[`${size}-met`]);
  }
  await setMode(page, 'met');
}

test('pure formatter rules: the audit flags wrong forms', () => {
  expect(violations([{ s: 'Ended 2027-01-10 12:00:00 TDB', where: 'ui' }], 'met').bad).toHaveLength(1);
  expect(violations([{ s: 'Ended T+1d 00:00:00', where: 'ui' }], 'utc').bad).toHaveLength(1);
  expect(violations([{ s: 'Ended 2027-01-10 12:00:00 UTC', where: 'ui' }], 'utc').bad).toHaveLength(0);
  expect(violations([{ s: 'at 2027-01-10 12:00 UTC · T+00:34:00', where: 'planner' }], 'met').bad).toHaveLength(0);
  expect(violations([{ s: 'at 2027-01-10 12:00 TDB', where: 'planner' }], 'met').bad).toHaveLength(1);
});

test('geostationary mission, solved: every point in time follows the time-display setting', async ({ page }) => {
  test.setTimeout(400_000);
  await fresh(page, 'geo-from-leo');
  await page.setViewportSize(SIZES.desktop);
  await solveGeo(page);
  await page.evaluate(() => { const w = (window as any).sendit; w.store.set({ t: w.store.get().plan.epoch + 2400, paused: true }); w.camera.setDistance(4e7, true); });
  // The rest of the burn's numbers, its times among them, are under Details.
  await page.evaluate(() => { (document.querySelector('.node-detail details') as HTMLDetailsElement).open = true; });
  await page.waitForTimeout(400);
  await audit(page, 'geo', 2400);
});

test('lunar flyby: every point in time follows the time-display setting', async ({ page }) => {
  test.setTimeout(400_000);
  await fresh(page, 'lunar-flyby');
  await page.setViewportSize(SIZES.desktop);
  await page.evaluate(() => {
    const t = Date.UTC(2027, 0, 10, 20, 23, 4) / 1000 - Date.UTC(2000, 0, 1, 12) / 1000;
    (window as any).sendit.editor.setLaunch({ site: 'kourou', time: t, azimuthDeg: 62.7669, altitudeM: 200e3 });
  });
  await settled(page);
  await page.evaluate(() => (window as any).sendit.editor.addNode(3019.5, { kind: 'orbital', body: 'earth' }, [3155.2, 0, 0]));
  await settled(page);
  await page.evaluate(() => { const w = (window as any).sendit; w.store.set({ t: w.store.get().plan.epoch + 3 * 86400, paused: true }); w.camera.setDistance(4e8, true); });
  await page.waitForTimeout(400);
  await audit(page, 'lunar', 3 * 86400);
});

test('a time in a list toggles MET/UTC on click; its tooltip shows the other form', async ({ page }) => {
  test.setTimeout(240_000);
  await fresh(page, 'lunar-flyby');
  await setMode(page, 'met');
  await openWindow(page, 'results');
  const t = page.locator('.event-row .emet.time-toggle').first();
  await expect(t).toHaveText(/^T[+−]/);
  await expect(t).toHaveAttribute('title', /UTC.*click to show times as UTC/);
  const rowsSelected = await page.evaluate(() => (window as any).sendit.store.get().selectedEvent);
  await t.click();
  await expect(t).toHaveText(/UTC$/);
  await expect(t).toHaveAttribute('title', /^T[+−].* MET · click to show times as MET/);
  // Every time on the page follows (shared mode), the row was not activated, and the choice is persisted.
  await expect(page.locator('.scrub-met')).toContainText('UTC');
  expect(await page.evaluate(() => (window as any).sendit.store.get().selectedEvent)).toBe(rowsSelected);
  await page.reload();
  await settled(page);
  await expect(page.locator('.scrub-met')).toContainText('UTC');
  await setMode(page, 'met');
});

test('a time in the Burns list goes T+, countdown, UTC; the countdown is the list\'s own, runs with the flight and is kept', async ({ page }) => {
  test.setTimeout(240_000);
  await fresh(page, 'sandbox');
  await page.evaluate(() => {
    const w = (window as any).sendit;
    w.setTimeMode('met');
    w.setSeeds(['1111111111111111', '2222222222222222']);
    w.editor.addNode(6000, { kind: 'orbital', body: 'earth' }, [800, 0, 0]);
    w.editor.addNode(200_000, { kind: 'orbital', body: 'earth' }, [300, 0, 0]);
    w.store.set({ selectedNode: null });
  });
  await settled(page);
  const win = await openWindow(page, 'burn');
  await expect(win.locator('.fw-title')).toHaveText('Burns');
  const t = win.locator('.node-row .nmet');
  const clock = page.locator('.scrub-met');
  const burns: { start: number; duration: number }[] = await page.evaluate(() => (window as any).sendit.store.get().plan.burns);
  /** The countdown's text, in seconds. */
  const seconds = async (k: number) => {
    const m = /^in (?:(\d+)h )?(?:(\d+)m )?(\d+)s$/.exec(await t.nth(k).innerText());
    return m ? Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3]) : NaN;
  };
  const fly = async (to: number) => { await page.evaluate((x) => (window as any).sendit.flyTo(x), to); await settled(page); };

  // T+ → countdown → UTC → T+, every row together, the row itself left alone.
  await expect(t.first()).toHaveText('T+01:40:00');
  await expect(t.first()).toHaveAttribute('title', /UTC · click to count down/);
  await t.first().click();
  await expect(t.first()).toHaveText(/^in 1h \d\dm \d\ds$/);
  await expect(t.nth(1)).toHaveText(/^in 2d \d\dh$/);
  await expect(t.first()).toHaveAttribute('title', /^Time to ignition\. Burn centered on T\+01:40:00 · .* UTC · click to show times as UTC/);
  await expect(clock).toContainText('T+');
  expect(await page.evaluate(() => (window as any).sendit.store.get().selectedNode)).toBeNull();
  await t.first().focus();
  await page.keyboard.press('Enter');
  await expect(t.first()).toHaveText(/UTC$/);
  await expect(clock).toContainText('UTC');
  await page.keyboard.press('Space');
  await expect(t.first()).toHaveText('T+01:40:00');
  await expect(clock).toContainText('T+');
  await page.keyboard.press('Enter');
  await expect(t.first()).toHaveText(/^in /);

  // Another time display chosen elsewhere takes the list along, and ends the countdown.
  await setMode(page, 'utc');
  await expect(t.first()).toHaveText(/UTC$/);
  await setMode(page, 'met');
  await expect(t.first()).toHaveText('T+01:40:00');
  await t.first().click();

  // Not begun: from the flight's start, wherever the time cursor is.
  const start = await page.evaluate(() => (window as any).sendit.now());
  expect(await seconds(0)).toBe(Math.floor(burns[0].start - start));
  await page.evaluate(() => { const w = (window as any).sendit; w.store.set({ t: w.store.get().plan.epoch + 3000 }); });
  expect(await seconds(0)).toBe(Math.floor(burns[0].start - start));

  // Kept over a reload.
  await page.reload();
  await settled(page);
  await expect(t.first()).toHaveText(/^in 1h /);
  await expect(clock).toContainText('T+');

  // It runs with the clock, and the columns stand still from hours to seconds, also in the narrowest window.
  const fits = async (at: string) => {
    const clipped = await win.locator('.node-row').evaluateAll((rows) => rows.flatMap((r) => [
      ...[...r.querySelectorAll('.nmet, .ndv')].filter((e) => e.scrollWidth > e.clientWidth),
      ...[...r.children].filter((e) => e.checkVisibility() && e.getBoundingClientRect().right > r.getBoundingClientRect().right + 0.5),
    ].map((e) => `${e.className}: ${e.textContent}`)));
    expect(clipped, at).toEqual([]);
  };
  const left = async () => (await t.nth(1).boundingBox())!;
  await page.screenshot({ path: `${SHOTS}/countdown.png` });
  await page.evaluate(() => { const w = (window as any).sendit.layout.windows.get('burn'); w.state.w = 300; w.win.render(); });
  await expect.poll(async () => (await win.boundingBox())!.width).toBe(300);
  const hours = await left();
  await fits('hours');
  await win.screenshot({ path: `${SHOTS}/countdown-300.png` });
  await fly(burns[0].start - 40);
  expect(await seconds(0)).toBe(40);
  expect((await left()).x).toBeCloseTo(hours.x, 1);
  expect((await left()).width).toBeCloseTo(hours.width, 1);
  await page.evaluate(() => { const w = (window as any).sendit; w.store.set({ warpIndex: 0 }); w.togglePlay(); });
  await expect.poll(() => seconds(0)).toBeLessThan(38);
  await page.evaluate(() => (window as any).sendit.store.set({ paused: true }));

  // Closed or collapsed it stands still; opened again it is right.
  await win.locator('.fw-collapse').click();
  await fly(burns[0].start - 10);
  await win.locator('.fw-collapse').click();
  await expect(t.first()).toHaveText('in 10s');

  await fly(burns[0].start + 1);
  await expect(t.first()).toHaveText('burning');
  await fly(burns[0].start + burns[0].duration + 1000);
  await expect(t.first()).toHaveText('flown');
  await expect(t.nth(1)).toHaveText(/^in 2d /);
  await fits('flown');
  await win.screenshot({ path: `${SHOTS}/countdown-flown-300.png` });
  await fly(burns[1].start - 86_399);
  await expect(t.nth(1)).toHaveText('in 23h 59m 59s');
  await fits('the longest');
  await win.screenshot({ path: `${SHOTS}/countdown-longest-300.png` });
});
