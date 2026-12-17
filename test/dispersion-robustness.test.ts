/**
 * Burn execution errors (issue #165): how robust is each campaign mission's
 * reference to its errors? For the default site's committed reference, a few
 * re-rolls: every burn's duration nudged by a relative 1e-12 per roll (the
 * same plan to the player, a fresh draw of every error), then
 *  - stale: the plan flown as it is (its trims were made for the old errors);
 *  - corrected: the reference's own burns nudged and its trims re-made by
 *    test/helpers/dispersion-repair.ts, as a player re-correcting would.
 * Prints one line per mission. Slow; runs only with ROBUST=1 (core build
 * needed, as for the campaign solver). ROLLS=n (default 3), ONLY=<ids>;
 * EXACT=<path> the references before their trims (the campaign-solutions.json
 * of the commit before the trims were added), which the corrected case
 * re-trims.
 */
import { describe, it } from 'vitest';
import { WORLD_FINGERPRINT } from '../src/app/mission-layer';
import { CAMPAIGN } from '../src/mission/campaign';
import type { MissionPlan } from '../src/mission/plan';
import { defaultSite, solutionPlan, SOLUTIONS } from './helpers/campaign-solutions';

const ENV = (globalThis as { process?: { env: Record<string, string | undefined> } }).process!.env;
const ROBUST = !!ENV.ROBUST;
const ROLLS = Number(ENV.ROLLS ?? 3);
const ONLY = ENV.ONLY ? ENV.ONLY.split(',') : null;
const EXACT_PATH = ENV.EXACT;

describe.skipIf(!ROBUST)('robustness to burn execution errors', { timeout: 12 * 3_600_000 }, async () => {
  if (!ROBUST) {
    it.skip('ROBUST=1', () => {});
    return;
  }
  const { fly } = await import('./helpers/campaign-solver');
  const { repair } = await import('./helpers/dispersion-repair');
  const FS = 'node:fs';
  const { readFileSync } = (await import(/* @vite-ignore */ FS)) as { readFileSync(p: string, e: string): string };
  if (!EXACT_PATH) throw new Error('EXACT=<path> required');
  const EXACT = JSON.parse(readFileSync(EXACT_PATH, 'utf8')) as Record<string, Record<string, { burns: MissionPlan['burns']; separations: NonNullable<MissionPlan['separations']> }>>;
  const goals = (x: ReturnType<typeof fly>) => x.ev.objectives.filter((o) => o.objective.kind !== 'max-delta-v' && o.objective.kind !== 'max-time').every((o) => o.ok);
  const nudge = (p: MissionPlan, r: number, n = p.burns.length): MissionPlan => ({ ...p, burns: p.burns.map((b, i) => (i < n ? { ...b, duration: b.duration * (1 + r * 1e-12) } : b)) });
  for (const m of CAMPAIGN) {
    if (ONLY && !ONLY.includes(m.id)) continue;
    it(m.id, () => {
      const site = defaultSite(m);
      if (!SOLUTIONS[m.id]?.[site]) return;
      const ref = solutionPlan(m, site, WORLD_FINGERPRINT);
      let stale = 0;
      let corrected = 0;
      let within = 0;
      const extra: number[] = [];
      const base = fly(m, ref);
      for (let r = 1; r <= ROLLS; r++) {
        const s = fly(m, nudge(ref, r));
        if (goals(s)) stale++;
        // The reference's own burns are the non-trim ones: fewer inertial spacecraft burns than the plan has.
        try {
          const own: MissionPlan = { ...ref, burns: EXACT[m.id][site].burns, separations: EXACT[m.id][site].separations };
          const q = repair(m, nudge(own, r));
          const x = fly(m, q);
          if (goals(x)) {
            corrected++;
            extra.push(x.ev.deltaV - base.ev.deltaV);
            if (x.ev.objectives.every((o) => o.ok)) within++;
          }
        } catch {
          /* not corrected */
        }
      }
      console.log(`ROBUST ${m.id} @ ${site}: stale ${stale}/${ROLLS}, re-corrected ${corrected}/${ROLLS} (within the limits ${within}/${ROLLS}), Δv vs reference ${extra.map((v) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}`).join(', ') || '—'} m/s`);
    });
  }
});
