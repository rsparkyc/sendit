/**
 * Tracking (issue #206): after a burn the player sees an estimate and a band that narrow as the clock runs, and only
 * then: not by scrubbing, not by reloading. The statistics are in test/tracking.test.ts. Seeds are injected.
 */
import { expect, test, type Page } from './test';
import { settled as flightSettled } from './flight';
import { planHash } from '../src/app/share';
import { CAMPAIGN } from '../src/mission/campaign';
import { WORLD_FINGERPRINT } from '../src/mission/world';
import { solutionPlan } from '../test/helpers/campaign-solutions';

const SHOTS = process.env.SHOTS_206 ?? 'test-results/tracking';
test.skip(({ browserName }) => browserName !== 'chromium', 'runs in Chromium');
test.use({ viewport: { width: 1440, height: 900 } });

const HOUR = 3600, MIN = 60;
const settled = async (page: Page) => { await flightSettled(page); await page.waitForFunction(() => (window as any).sendit.bandSettled(), null, { timeout: 60_000 }); };
/** What is on the map and in the panels about the flight: a hash of the line, the levels, the band's width at mission time `met`. */
const picture = (page: Page, met: number) => page.evaluate((m) => {
  const w = (window as any).sendit, s = w.store.get(), r = s.replay, b = w.band();
  let h = 0;
  for (const x of r.samples) h = (h * 31 + x) % 1e15;
  return { line: h, levels: r.tracking?.levels ?? null, legs: b?.legs.map((l: any) => l.burn) ?? [], width: w.positionSpread(m) ?? 0 };
}, met);
const flyTo = async (page: Page, met: number) => { await page.evaluate((t) => (window as any).sendit.flyTo(t), met); await settled(page); };

test('a burn’s result is found out by playing on, not by looking ahead or reloading', async ({ page }) => {
  test.setTimeout(240_000);
  page.on('dialog', (d) => void d.accept());
  await page.goto('http://localhost:4173/');
  await page.evaluate(() => localStorage.clear());
  await page.goto('http://localhost:4173/');
  await settled(page);
  await page.evaluate(() => (window as any).sendit.editor.selectMission('sandbox'));
  await settled(page);
  await page.evaluate(() => { const w = (window as any).sendit; w.editor.addNode(6000, { kind: 'orbital', body: 'earth' }, [2400, 0, 0]); w.store.set({ selectedNode: null }); });
  await settled(page);
  await page.getByRole('tab', { name: 'Nodes' }).first().click();
  const b = await page.evaluate(() => { const x = (window as any).sendit.store.get().plan.burns[0]; return { start: x.start, end: x.start + x.duration }; });
  const seeds = (s: string) => page.evaluate((x) => (window as any).sendit.setSeeds([x]), s);
  const track = page.locator('.cb-track'), row = page.locator('.node-row').first();
  await expect(track).toBeHidden();

  // Just cut off: the estimate is the burn as planned, whatever its seed.
  const T = b.end + 5 * HOUR;
  await seeds('1111111111111111');
  await flyTo(page, b.end + 10);
  await expect(track).toContainText(/^Tracking Burn 1: ±[\d.,]+ k?m now, 100% of the error left, known in about \d+ (min|h)$/);
  await expect(row).toContainText('estimated');
  const cut = await picture(page, T);
  expect(cut).toMatchObject({ levels: [0], legs: [-1] });
  await page.screenshot({ path: `${SHOTS}/1-cutoff.png` });
  await page.evaluate((t) => (window as any).sendit.rewindTo(t), b.start - 100);
  await settled(page);
  await seeds('2222222222222222');
  await flyTo(page, b.end + 10);
  expect(await picture(page, T)).toEqual(cut);

  // Looking ahead changes nothing.
  await page.evaluate((m) => { const s = (window as any).sendit.store; const t = s.get().plan.epoch + m; s.set({ t, loadingTarget: t }); }, T);
  await settled(page);
  await page.waitForTimeout(500);
  expect(await picture(page, T)).toEqual(cut);
  await page.screenshot({ path: `${SHOTS}/2-scrubbed.png` });

  // Time passing does: the band narrows.
  await flyTo(page, b.end + 10 * MIN);
  const orbit = await picture(page, T);
  expect(orbit.levels![0]).toBeGreaterThan(5);
  expect(orbit.width).toBeLessThan(0.7 * cut.width);
  await expect(track).toContainText(/±[\d.,]+ k?m now, \d\d% of the error left/);
  await page.screenshot({ path: `${SHOTS}/3-ten-minutes.png` });
  await flyTo(page, b.end + 25 * MIN);
  const later = await picture(page, T);
  expect(later.width).toBeLessThan(0.6 * orbit.width);
  await page.screenshot({ path: `${SHOTS}/4-twenty-five-minutes.png` });

  // The same after a reload.
  await page.waitForTimeout(400);
  await page.reload();
  await settled(page);
  expect(await picture(page, T)).toEqual(later);
  // Played at warp to the end of tracking: the true flight.
  await page.evaluate(() => { const w = (window as any).sendit; w.store.set({ warpIndex: 4 }); w.togglePlay(); });
  await page.waitForFunction(() => (window as any).sendit.store.get().replay.tracking === null, null, { timeout: 60_000 });
  await page.evaluate(() => (window as any).sendit.togglePlay());
  await settled(page);
  await expect(track).toBeHidden();
  await page.getByRole('tab', { name: 'Nodes' }).first().click();
  await expect(row).toContainText('actual');
  expect((await picture(page, T)).legs).toEqual([]);
  await page.screenshot({ path: `${SHOTS}/5-known.png` });
  // Rewound into the tracking: what was known then, not more.
  await page.evaluate((t) => (window as any).sendit.rewindTo(t), b.end + 25 * MIN);
  await settled(page);
  expect(await picture(page, T)).toEqual(later);
});

/** A lunar flyby: what its closest approach can still be is said with it, and shrinks. */
test('a closest approach is given with its ±, which narrows', async ({ page }) => {
  test.setTimeout(240_000);
  page.on('dialog', (d) => void d.accept());
  const m = CAMPAIGN.find((x) => x.id === 'lunar-flyby')!;
  const plan = solutionPlan(m, 'cape-canaveral', WORLD_FINGERPRINT);
  await page.goto(`http://localhost:4173/${planHash(m.id, plan, [])}`);
  await settled(page);
  await page.evaluate(() => { const w = (window as any).sendit; w.rewindTo(-Infinity); w.setSeeds(['1111111111111111']); });
  await settled(page);
  const end = plan.burns[0].start + plan.burns[0].duration;
  const range = () => page.evaluate(() => { const e = (window as any).sendit.encounters().find((x: any) => x.body === 'moon'); return e.within; });
  await flyTo(page, end + 10);
  const at0 = await range();
  const pm = async () => page.evaluate(() => /Closest to (?:the )?Moon [^±]*(±[\d.,]+ (?:million )?k?m)/.exec(document.body.innerText)?.[1] ?? null);
  const a = await pm();
  expect(a).not.toBeNull();
  await page.screenshot({ path: `${SHOTS}/6-moon-cutoff.png` });
  await flyTo(page, Math.min(end + 2 * HOUR, plan.burns[1].start - 60));
  expect(await range()).toBeLessThan(at0);
  expect(await pm()).not.toBe(a);
});
