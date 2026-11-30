import { expect, test, type Page } from './test';

// The Rust core behind its feature flag (src/app/core-flag.ts): 'on' by default (the game flies its replays, chunks
// and planner in the core), 'shadow' with ?core=shadow (every full replay the game settles on is also flown in the
// core and compared bit for bit; the game shows the TypeScript's result), 'off' with ?core=off or localStorage (the
// module is never fetched). Every other spec runs in the default 'on' mode, and e2e/test.ts fails it on any core
// error or fallback.
const BASE = 'http://localhost:4173';

const compared = (page: Page) => page.waitForFunction(() => {
  const c = (window as any).sendit?.coreStats;
  return c && (c.compared > 0 || c.errors > 0);
}, null, { timeout: 90_000 });

test('?core=shadow: the game\'s replays are bit-identical in the Rust core, the shown result is the TypeScript\'s, and the console stays quiet', async ({ page }) => {
  const warnings: string[] = [];
  const infos: string[] = [];
  const reports: string[] = [];
  page.on('console', (m) => {
    if (!m.text().includes('sendit core')) return;
    if (m.type() === 'warning') warnings.push(m.text());
    else infos.push(m.text());
  });
  page.on('request', (r) => { if (r.url().includes('/core-report')) reports.push(r.url()); });
  await page.goto(`${BASE}/?core=shadow`);
  await compared(page);
  const c = await page.evaluate(() => ({ ...(window as any).sendit.coreStats }));
  expect({ mode: c.mode, mismatches: c.mismatches, errors: c.errors, coreRuns: c.coreRuns, warnings }, JSON.stringify(c)).toEqual({ mode: 'shadow', mismatches: 0, errors: 0, coreRuns: 0, warnings: [] });
  expect(c.compared).toBeGreaterThan(0);
  expect(c.tsRuns).toBeGreaterThan(0);
  expect(reports).toEqual([]);
  expect(await page.evaluate(() => (window as any).sendit.coreReports.sent)).toBe(0);
  // Matching comparisons are logged only with the debug toggle.
  expect(infos).toEqual([]);
});

test('?core-debug=1: shadow logs one line per comparison', async ({ page }) => {
  const infos: string[] = [];
  page.on('console', (m) => { if (m.text().includes('sendit core (shadow)')) infos.push(m.text()); });
  await page.goto(`${BASE}/?core=shadow&core-debug=1`);
  await compared(page);
  await expect.poll(() => infos.length).toBeGreaterThan(0);
  expect(infos[0]).toContain('bit-identical');
});

for (const how of ['?core=off', 'localStorage'] as const) {
  test(`${how}: the Rust core is off and the module is never fetched`, async ({ page }) => {
    const wasm: string[] = [];
    page.on('request', (r) => { if (r.url().endsWith('.wasm')) wasm.push(r.url()); });
    if (how === 'localStorage') await page.addInitScript(() => localStorage.setItem('sendit.core', 'off'));
    await page.goto(`${BASE}/${how === '?core=off' ? '?core=off' : ''}`);
    await page.waitForFunction(() => ((window as any).sendit?.replayStats?.runs ?? 0) > 0, null, { timeout: 60_000 });
    await page.waitForTimeout(3000); // past the shadow mode's deferred module fetch
    expect(await page.evaluate(() => (window as any).sendit.coreStats.mode)).toBe('off');
    expect(wasm).toEqual([]);
  });
}

test('the URL overrides localStorage', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('sendit.core', 'off'));
  await page.goto(`${BASE}/?core=shadow`);
  await compared(page);
  expect(await page.evaluate(() => (window as any).sendit.coreStats.mode)).toBe('shadow');
});

test('shadow: a core that cannot load is reported, and the game plays on in TypeScript', async ({ page }) => {
  test.info().annotations.push({ type: 'core-errors-expected', description: 'the module is made to 404' });
  await page.route('**/sendit_core*.wasm', (r) => r.fulfill({ status: 404, body: 'gone' }));
  await page.goto(`${BASE}/?core=shadow`);
  await page.waitForFunction(() => { const c = (window as any).sendit?.coreStats; return c && c.errors > 0 && c.tsRuns > 0; }, null, { timeout: 90_000 });
  const c = await page.evaluate(() => ({ ...(window as any).sendit.coreStats }));
  expect(c.errors).toBeGreaterThan(0);
  expect(c.last).toContain('core module did not load');
  expect(c.tsRuns).toBeGreaterThan(0);
  const r = await page.evaluate(() => (window as any).sendit.coreReports.recent[0]);
  expect(r).toMatchObject({ kind: 'error', mode: 'shadow', surface: 'replay' });
});

for (const size of ['desktop', 'phone'] as const) {
test(`on by default (${size}): the game flies its replays in the Rust core`, async ({ page }) => {
  if (size === 'phone') await page.setViewportSize({ width: 360, height: 780 });
  const warnings: string[] = [];
  page.on('console', (m) => { if (m.type() === 'warning' && m.text().includes('sendit core')) warnings.push(m.text()); });
  await page.goto(`${BASE}/`);
  await page.waitForFunction(() => {
    const c = (window as any).sendit?.coreStats;
    return c && (c.coreRuns > 0 || c.errors > 0);
  }, null, { timeout: 90_000 });
  const c = await page.evaluate(() => ({ ...(window as any).sendit.coreStats }));
  expect({ mode: c.mode, errors: c.errors, fallbacks: c.fallbacks, tsRuns: c.tsRuns, warnings }, JSON.stringify(c)).toEqual({ mode: 'on', errors: 0, fallbacks: 0, tsRuns: 0, warnings: [] });
  expect(c.coreRuns).toBeGreaterThan(0);
  // The chunk pool's workers build in the core too (worker.ts); the coefficients are the same bits.
  await page.waitForFunction(() => ((window as any).sendit?.pool?.stats?.core ?? 0) > 0, null, { timeout: 90_000 });
  const p = await page.evaluate(() => ({ ...(window as any).sendit.pool.stats, buildMs: undefined }));
  expect({ typescript: p.typescript, coreErrors: p.coreErrors }, JSON.stringify(p)).toEqual({ typescript: 0, coreErrors: 0 });
  // The game is playable: the mission panel shows a result.
  await expect(page.locator('.digest').first()).not.toBeEmpty();
});
}

test('on by default: falls back to the TypeScript when the module cannot load, and reports it', async ({ page }) => {
  test.info().annotations.push({ type: 'core-errors-expected', description: 'the module is made to 404' });
  await page.route('**/sendit_core*.wasm', (r) => r.fulfill({ status: 404, body: 'gone' }));
  await page.goto(`${BASE}/`);
  await page.waitForFunction(() => ((window as any).sendit?.coreStats?.tsRuns ?? 0) > 0, null, { timeout: 90_000 });
  const c = await page.evaluate(() => ({ ...(window as any).sendit.coreStats }));
  expect(c.coreRuns).toBe(0);
  expect(c.fallbacks).toBeGreaterThan(0);
  expect(c.mode).toBe('on');
  expect(c.last).toContain('core module did not load');
  const r = await page.evaluate(() => (window as any).sendit.coreReports.recent[0]);
  expect(r).toMatchObject({ kind: 'error', mode: 'on' });
  // The chunk pool falls back too: its workers build in TypeScript.
  await page.waitForFunction(() => ((window as any).sendit?.pool?.stats?.typescript ?? 0) > 0, null, { timeout: 90_000 });
  const p = await page.evaluate(() => ({ ...(window as any).sendit.pool.stats, buildMs: undefined }));
  expect(p.core).toBe(0);
  expect(p.coreErrors).toBeGreaterThan(0);
});

test('?core=on: the planner corrects in the Rust core, to the same plan as the TypeScript', async ({ browser }) => {
  test.setTimeout(240_000);
  const warnings: string[] = [];
  // A fresh context per engine: the page saves its plan on unload, so a reload in the same context would
  // start the second run from the first run's corrected plan (and the added node would overlap it).
  let page = await browser.newPage();
  const settled = () => page.waitForFunction(() => {
    const s = (window as any).sendit?.store.get();
    return s && s.replay && s.replay.plan === s.plan && s.replayStatus === 'idle' && s.replay.preview === null;
  }, null, { timeout: 120_000 });
  // "Target this flyby" on a lunar transfer burn (as planner.e2e.ts), once per engine.
  const correct = async (mode: 'off' | 'on') => {
    await page.close();
    page = await browser.newPage();
    page.on('console', (m) => { if (m.type() === 'warning' && m.text().includes('sendit core')) warnings.push(m.text()); });
    await page.goto(`${BASE}/?core=${mode}`);
    await settled();
    await page.evaluate(() => {
      const w = (window as any).sendit;
      const t = Date.UTC(2027, 0, 10, 20, 23, 4) / 1000 - Date.UTC(2000, 0, 1, 12) / 1000;
      w.editor.setLaunch({ site: 'kourou', time: t, azimuthDeg: 62.7669, altitudeM: 200e3 });
      w.editor.addNode(3019.5, { kind: 'orbital', body: 'earth' }, [3100, 0, 0]);
    });
    await settled();
    await page.locator('.node-row').first().click();
    await page.getByRole('button', { name: 'Target flyby…' }).click();
    const pl = page.locator('.planner');
    await pl.locator('select[title="Flyby body"]').selectOption('moon');
    await pl.locator('.pl-target input[title="Closest-approach altitude, km"]').fill('300');
    await pl.getByRole('button', { name: 'Target this flyby' }).click();
    await page.waitForFunction(() => document.querySelector('.pl-target .pl-result')?.getAttribute('data-ok') !== null, null, { timeout: 120_000 });
    expect(await pl.locator('.pl-target .pl-result').getAttribute('data-ok')).toBe('true');
    return page.evaluate(() => ({ burns: JSON.stringify((window as any).sendit.store.get().plan.burns), stats: { ...(window as any).sendit.plannerCoreStats } }));
  };
  const ts = await correct('off');
  expect(ts.stats.core).toBe(0);
  const core = await correct('on');
  await page.close();
  expect({ errors: core.stats.errors, typescript: core.stats.typescript, warnings }, JSON.stringify(core.stats)).toEqual({ errors: 0, typescript: 0, warnings: [] });
  expect(core.stats.core).toBeGreaterThan(10);
  // The corrected plan (every burn's numbers) is the TypeScript planner's.
  expect(core.burns).toBe(ts.burns);
});
