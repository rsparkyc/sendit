/**
 * The campaign reference solver (issue #51): every campaign mission solved
 * from scratch from every offered launch site on the mission's launch vehicle
 * with the solvers of test/helpers/campaign-solvers.ts (porkchop, departure
 * planner and burn corrector, the ascent model's parking-altitude choice,
 * tuning on the replay), on the Rust core, then flown as a player's plan.
 * Each mission's solutions are written as one line
 *   SITE_SOLUTION <mission> <json>
 * to LOGS_DIR/solve/<mission>.log (default campaign-solve-logs/, not committed);
 * scripts/gen-campaign-sites.py turns those into
 * test/fixtures/campaign-solutions.json and the CAMPAIGN_SITES table.
 *
 * REFLY=1 skips the solving and re-flies the committed solutions instead,
 * writing LOGS_DIR/refly/ (a fast check that the tables are what the core
 * makes of the fixture: `python3 scripts/gen-campaign-sites.py --check
 * campaign-solve-logs/refly`).
 *
 * REPAIR=1 (burn execution errors, issue #165) re-flies the committed
 * solutions with trims added by test/helpers/dispersion-repair.ts, so they
 * succeed under their actual errors, and writes them as solved
 * (LOGS_DIR/solve/, which gen-campaign-sites.py reads as usual).
 *
 * Slow (tens of minutes; outer-planet flights take years of replay), so it
 * runs only with SOLVE=1. Use scripts/solve-campaign.sh, which builds the core
 * first and regenerates the tables afterwards:
 *   scripts/solve-campaign.sh [mission,...]
 * ONLY=<mission,...> and SITES=<site,...> narrow it.
 */
import { describe, expect, it } from 'vitest';
import { WORLD_FINGERPRINT } from '../src/app/mission-layer';
import { CAMPAIGN } from '../src/mission/campaign';
import { LAUNCH_SITES } from '../src/mission/launch';
import type { MissionPlan } from '../src/mission/plan';
import { SOLUTIONS, solutionPlan } from './helpers/campaign-solutions';

const ENV = (globalThis as { process?: { env: Record<string, string | undefined>; cwd(): string } }).process!.env;
const SOLVE = !!ENV.SOLVE;
const REFLY = !!ENV.REFLY;
const REPAIR = !!ENV.REPAIR;
const ONLY = ENV.ONLY ? ENV.ONLY.split(',') : null;
const SITES = ENV.SITES ? ENV.SITES.split(',') : LAUNCH_SITES.map((s) => s.id);
const LOGS = ENV.LOGS_DIR ?? 'campaign-solve-logs';

describe.skipIf(!SOLVE)('campaign reference solver', { timeout: 12 * 3_600_000 }, async () => {
  // Loaded only when solving: the helpers need the core module (vitest still collects a skipped suite).
  if (!SOLVE) {
    it.skip('solves the campaign (SOLVE=1)', () => {});
    return;
  }
  const { describeRun } = await import('./helpers/campaign-solver');
  const { SOLVERS, solutionLiteral } = await import('./helpers/campaign-solvers');
  const { repairUntilOk } = await import('./helpers/dispersion-repair');
  const FS = 'node:fs';
  const { mkdirSync, writeFileSync } = (await import(/* @vite-ignore */ FS)) as { mkdirSync(p: string, o: { recursive: boolean }): void; writeFileSync(p: string, d: string): void };
  const DIR = `${LOGS}/${REFLY ? 'refly' : 'solve'}`;
  mkdirSync(DIR, { recursive: true });
  for (const m of CAMPAIGN) {
    if (ONLY && !ONLY.includes(m.id)) continue;
    if (!ONLY && !REFLY && !REPAIR && !SOLVERS[m.id]) continue;
    it(m.id, async () => {
      const solve = REFLY
        ? (site: string): MissionPlan => solutionPlan(m, site, WORLD_FINGERPRINT)
        : REPAIR
          ? (site: string): MissionPlan => {
              const log: string[] = [];
              try {
                return repairUntilOk(m, solutionPlan(m, site, WORLD_FINGERPRINT), log).plan;
              } finally {
                console.log(`${m.id} @ ${site} repair:\n  ${log.join('\n  ')}`);
              }
            }
          : SOLVERS[m.id];
      if (!solve) throw new Error(`${m.id}: no solver registered (test/helpers/campaign-solvers.ts)`);
      const out: Record<string, unknown> = {};
      const lines: string[] = [];
      for (const site of SITES) {
        if (!m.launchSites!.find((o) => o.site === site)?.offered) continue;
        if ((REFLY || REPAIR) && !SOLUTIONS[m.id]?.[site]) continue;
        const t0 = Date.now();
        try {
          const s = solutionLiteral(m, await solve(site));
          const d = `${site}: ${describeRun(m, s.x)} (${((Date.now() - t0) / 1000).toFixed(0)} s)`;
          console.log(d);
          lines.push(d);
          out[site] = s.ok ? { ...s.lit, dv: s.dv, ascent: s.ascent, flight: s.flight, time: s.time } : { failed: describeRun(m, s.x), ...s.lit };
        } catch (e) {
          console.log(`${m.id} @ ${site}: ${(e as Error).stack}`);
          out[site] = { failed: (e as Error).message };
        }
      }
      const line = `SITE_SOLUTION ${m.id} ${JSON.stringify(out)}`;
      console.log(line);
      writeFileSync(`${DIR}/${m.id}.log`, [...lines, line, ''].join('\n'));
      expect(Object.values(out).every((x) => !(x as { failed?: string }).failed)).toBe(true);
    });
  }
});
