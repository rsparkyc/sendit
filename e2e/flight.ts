/** Helpers for specs that fly: the game clock and injected seeds (window.sendit, src/app/main.ts). */
import type { Page } from '@playwright/test';
import type { MissionPlan } from '../src/mission/plan';
import { model3Seeds } from '../test/helpers/hash-seeds';

/** The flight shown is the current plan's, whole, and what is ahead is drawn. */
export async function settled(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const w = (window as any).sendit;
    const s = w?.store.get();
    return s && s.replay && s.replay.plan === s.plan && s.replayStatus === 'idle' && s.replay.preview === null && s.loadingTarget === null && w.aheadSettled();
  }, null, { timeout: 120_000 });
}

/**
 * Fly the plan to its end. Its burns get the seeds the solver flew it with (the hash of each burn as it is in the plan), so
 * a reference solution, whose trims were solved against exactly those errors, completes its mission as it did.
 * A reference typed in node by node is not the same plan to the last bit: pass the reference's own `seeds` (geo.ts flyGeo).
 */
export async function flyReference(page: Page, seeds?: string[]): Promise<void> {
  const plan = (await page.evaluate(() => (window as any).sendit.store.get().plan)) as MissionPlan;
  await page.evaluate((s) => { const w = (window as any).sendit; w.setSeeds(s); w.flyTo(Infinity); }, seeds ?? model3Seeds(plan));
  await settled(page);
}

/** Seeds and clock of the flight on the page. */
export const flight = (page: Page): Promise<{ now: number | null; seeds: (string | null)[]; cursor: number }> =>
  page.evaluate(() => { const s = (window as any).sendit.store.get(); return { now: s.now, seeds: s.plan.burns.map((b: any) => b.seed ?? null), cursor: s.t - s.plan.epoch }; });
