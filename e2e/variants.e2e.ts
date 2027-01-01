/**
 * A mission with variants (#228): one entry in the mission list, a picker on the mission's panel, and links,
 * reload and the leaderboard that keep to the variant. On a build with a fixture variant (variant-site.ts).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import missionData from '../core/data/mission-data.json' with { type: 'json' };
import { answer, question } from './ask';
import { settled } from './flight';
import { buildHarness, serve } from './leaderboard-build';
import { expect, openContext, test, type Page } from './test';
import { variantSite } from './variant-site';

const SHOTS = 'test-results/variants';
const HEAVY = 'geo-from-leo', LIGHT = 'geo-from-leo.light';

test.skip(({ browserName }) => browserName === 'firefox', 'Firefox has the smaller smoke.e2e.ts');
test.use({ windows: ['results', 'mission'] });
// Serial: each worker would build the whole site again. (Kept whole in one CI shard: scripts/ci-shards.mjs.)
test.describe.configure({ mode: 'serial' });

let site: Awaited<ReturnType<typeof variantSite>>;
test.beforeAll(async ({}, info) => {
  site = await variantSite(`variants-${info.workerIndex}`);
});
test.afterAll(() => site?.close());

const missionSelect = (page: Page) => page.locator('select.mission-select');
const picker = (page: Page) => page.getByRole('combobox', { name: 'Variant' });
const state = (page: Page) => page.evaluate(() => { const s = (window as any).sendit.store.get(); return { mission: s.missionId as string, frame: s.frame, wet: s.plan.spacecraft.wetMass as number, burns: s.plan.burns.length as number }; });

async function open(page: Page, mission: string): Promise<void> {
  await page.goto(`${site.url}/`);
  await settled(page);
  await missionSelect(page).selectOption(mission);
  await settled(page);
}

test('the list has the mission once; its variants are in a picker that a mission without any does not have', async ({ page }) => {
  await open(page, 'plane-change');
  await expect(picker(page)).toBeHidden();
  const listed = await missionSelect(page).locator('option').allTextContents();
  expect(listed.filter((t) => /Geostationary/.test(t))).toEqual(['2. Geostationary']);
  expect(listed).toContain('3. Escape');
  await missionSelect(page).selectOption(HEAVY);
  await expect(picker(page)).toBeVisible();
  await expect(picker(page)).toHaveValue(HEAVY);
  await expect(picker(page).locator('option')).toHaveText(['Heavy satellite · Ariane 5 ECA · 10,000 kg · 10 kN', 'Light satellite · Falcon 9 Block 5 · 3,136 kg · 440 N']);
  // The whole of the longest one fits in the closed picker (its arrow takes about 20 px).
  await picker(page).selectOption(LIGHT);
  await settled(page);
  expect(await picker(page).evaluate((e: HTMLSelectElement) => {
    const c = document.createElement('canvas').getContext('2d')!;
    c.font = getComputedStyle(e).font;
    return e.clientWidth - 20 - c.measureText(e.selectedOptions[0].text).width;
  })).toBeGreaterThan(0);
  await page.screenshot({ path: `${SHOTS}/picker-light.png` });
});

test('picking one opens it like a mission, asks before a plan is lost, and survives reload and a link', async ({ page, browser }) => {
  await open(page, HEAVY);

  // Nothing planned: nothing to ask. The mission's own frame, the variant's spacecraft and briefing.
  await picker(page).selectOption(LIGHT);
  await expect(question(page)).toHaveCount(0);
  await settled(page);
  expect(await state(page)).toMatchObject({ mission: LIGHT, frame: { kind: 'surface' }, wet: 3136 });
  await expect(missionSelect(page)).toHaveValue(HEAVY);
  await expect(page.locator('.panel.mission .blurb')).toHaveText(/^Take a light satellite to .* on a Falcon 9\.$/);

  await page.evaluate(() => { (window as any).sendit.editor.addNode(3000, { kind: 'orbital', body: 'earth' }, [100, 0, 0]); });
  await settled(page);
  await picker(page).selectOption(HEAVY);
  await expect(picker(page)).toHaveValue(LIGHT); // while the question is open too
  expect(await answer(page, false)).toBe('Start “2. Geostationary” with a fresh plan?');
  expect(await state(page)).toMatchObject({ mission: LIGHT, burns: 1 });
  await expect(picker(page)).toHaveValue(LIGHT);
  await missionSelect(page).selectOption('plane-change');
  expect(await answer(page, false)).toMatch(/^Start “.+” with a fresh plan\?$/);
  await expect(missionSelect(page)).toHaveValue(HEAVY);

  await page.reload();
  await settled(page);
  expect(await state(page)).toMatchObject({ mission: LIGHT, burns: 1 });
  await expect(picker(page)).toHaveValue(LIGHT);

  // In a browser that has never been here.
  const link = await page.evaluate(() => (window as any).sendit.shareUrl() as string);
  expect(link).toContain(`#m=${LIGHT}&`);
  const other = await openContext(browser);
  const guest = await other.newPage();
  await guest.goto(link);
  await settled(guest);
  expect(await state(guest)).toMatchObject({ mission: LIGHT, burns: 1 });
  await expect(picker(guest)).toHaveValue(LIGHT);
  await other.close();

  await picker(page).selectOption(HEAVY);
  await answer(page, true);
  await settled(page);
  expect(await state(page)).toMatchObject({ mission: HEAVY, burns: 0, wet: 10000 });
});

test('the leaderboard is the variant’s own', async ({ page }, info) => {
  const harness = await buildHarness(`variants-leaderboard-${info.workerIndex}`);
  const checkpoints = new Uint8Array(readFileSync(resolve(import.meta.dirname, '../src/data/checkpoints-1950-2100.bin')));
  const mission = missionData.campaign.find((m) => m.id === HEAVY)!;
  const seen = await serve(page, harness.makeLeaderboard(checkpoints, { missions: [{ ...mission, id: LIGHT, version: 1, title: 'Geostationary: Light satellite' }] }));
  await open(page, HEAVY);
  for (const [id, title, version] of [[LIGHT, '2. Geostationary: Light satellite', 1], [HEAVY, '2. Geostationary', mission.version]] as const) {
    await picker(page).selectOption(id);
    await settled(page);
    seen.length = 0;
    await page.getByRole('button', { name: 'Leaderboard', exact: true }).last().click();
    await expect(page.locator('dialog.lb .lb-title')).toHaveText(`Leaderboard · ${title}`);
    await expect(page.locator('dialog.lb .lb-list')).toHaveText('No entries yet. Be the first.');
    const board = new URL(seen.find((x) => x.startsWith('GET') && /board\?/.test(x))!.slice(4), 'http://x').searchParams;
    expect([board.get('mission'), board.get('version')]).toEqual([id, String(version)]);
    await page.locator('dialog.lb .lb-close').click();
  }
});
