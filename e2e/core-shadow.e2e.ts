import { expect, test } from '@playwright/test';

// The Rust core behind its feature flag (src/app/core-flag.ts): off by default (the module is never fetched),
// and with ?core=shadow every full replay the game flies is also flown in the core and compared bit for bit.
const BASE = 'http://localhost:4173';

test('the Rust core is off by default: the module is never fetched', async ({ page }) => {
  const wasm: string[] = [];
  page.on('request', (r) => { if (r.url().endsWith('.wasm')) wasm.push(r.url()); });
  await page.goto(`${BASE}/`);
  await page.waitForFunction(() => ((window as any).sendit?.replayStats?.runs ?? 0) > 0, null, { timeout: 60_000 });
  expect(await page.evaluate(() => (window as any).sendit.coreStats.mode)).toBe('off');
  expect(wasm).toEqual([]);
});

test('?core=shadow: the game\'s replays are bit-identical in the Rust core', async ({ page }) => {
  const warnings: string[] = [];
  page.on('console', (m) => { if (m.type() === 'warning' && m.text().includes('sendit core')) warnings.push(m.text()); });
  await page.goto(`${BASE}/?core=shadow`);
  await page.waitForFunction(() => {
    const c = (window as any).sendit?.coreStats;
    return c && (c.compared > 0 || c.errors > 0);
  }, null, { timeout: 90_000 });
  const c = await page.evaluate(() => ({ ...(window as any).sendit.coreStats }));
  expect({ mode: c.mode, mismatches: c.mismatches, errors: c.errors, warnings }, JSON.stringify(c)).toEqual({ mode: 'shadow', mismatches: 0, errors: 0, warnings: [] });
  expect(c.compared).toBeGreaterThan(0);
});

test('?core=on: the game flies its replays in the Rust core', async ({ page }) => {
  const warnings: string[] = [];
  page.on('console', (m) => { if (m.type() === 'warning' && m.text().includes('sendit core')) warnings.push(m.text()); });
  await page.goto(`${BASE}/?core=on`);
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
});

test('?core=on falls back to the TypeScript when the module cannot load', async ({ page }) => {
  await page.route('**/sendit_core*.wasm', (r) => r.fulfill({ status: 404, body: 'gone' }));
  await page.goto(`${BASE}/?core=on`);
  await page.waitForFunction(() => ((window as any).sendit?.coreStats?.tsRuns ?? 0) > 0, null, { timeout: 90_000 });
  const c = await page.evaluate(() => ({ ...(window as any).sendit.coreStats }));
  expect(c.coreRuns).toBe(0);
  expect(c.fallbacks).toBeGreaterThan(0);
  expect(c.last).toContain('core module did not load');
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
