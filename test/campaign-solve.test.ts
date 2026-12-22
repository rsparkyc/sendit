/**
 * The campaign reference solver (issue #51): every campaign mission solved
 * from scratch from every offered launch site on the mission's launch vehicle
 * by the strategy its file names (test/helpers/campaign-solvers.ts: porkchop,
 * departure planner and burn corrector, the ascent model's parking-altitude
 * choice, tuning on the replay), on the Rust core, given the trims that make
 * it succeed under its burns' execution errors (dispersion-repair.ts, issue
 * #165), then flown as a player's plan. Each mission's solutions are written
 * as one line
 *   SITE_SOLUTION <mission> <json>
 * to LOGS_DIR/solve/<mission>.log (default campaign-solve-logs/, not committed),
 * and what the mission files say about limits and sites to LOGS_DIR/solve/missions.json;
 * scripts/gen-campaign-sites.py turns those into
 * test/fixtures/campaign-solutions.json and the CAMPAIGN_SITES table.
 *
 * REFLY=1 skips the solving and re-flies the committed solutions instead,
 * writing LOGS_DIR/refly/ (a fast check that the tables are what the core
 * makes of the fixture).
 *
 * REPAIR=1 re-makes only the trims, on the committed solutions, and writes the
 * result as solved (LOGS_DIR/solve/).
 *
 * Slow (tens of minutes; outer-planet flights take years of replay), so it
 * runs only with SOLVE=1. Use scripts/solve-campaign.sh, which gives the core
 * the missions as their files now are and regenerates the tables afterwards:
 *   scripts/solve-campaign.sh [mission,...]
 * ONLY=<mission,...> and SITES=<site,...> narrow it.
 */
import { describe, expect, it, vi } from 'vitest';
import { WORLD_FINGERPRINT } from '../src/app/mission-layer';
import { CAMPAIGN } from '../src/mission/campaign';
import { LAUNCH_SITES } from '../src/mission/launch';
import type { MissionPlan } from '../src/mission/plan';
import { SOLUTIONS, solutionPlan } from './helpers/campaign-solutions';
import { SETTINGS } from './helpers/solver-campaign';

// A mission that has never been solved has to load here (solver-campaign.ts).
vi.mock('../src/mission/campaign', async () => (await import('./helpers/solver-campaign')).solverCampaign);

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
  const { solveMission, solutionLiteral } = await import('./helpers/campaign-solvers');
  const { repairUntilOk } = await import('./helpers/dispersion-repair');
  const FS = 'node:fs';
  const { mkdirSync, writeFileSync } = (await import(/* @vite-ignore */ FS)) as { mkdirSync(p: string, o: { recursive: boolean }): void; writeFileSync(p: string, d: string): void };
  const DIR = `${LOGS}/${REFLY ? 'refly' : 'solve'}`;
  mkdirSync(DIR, { recursive: true });
  // What gen-campaign-sites.py needs from the mission files, for the whole campaign in play order.
  const files = CAMPAIGN.map((m) => {
    const { limits, notOffered } = SETTINGS.get(m.id)!;
    return { id: m.id, maxDuration: m.maxDuration, ...limits, notOffered: Object.fromEntries(notOffered) };
  });
  writeFileSync(`${DIR}/missions.json`, JSON.stringify({ sites: LAUNCH_SITES.map((s) => s.id), missions: files }, null, 1));
  const unknown = [...(ONLY ?? []).filter((id) => !SETTINGS.has(id)), ...SITES.filter((id) => !LAUNCH_SITES.some((s) => s.id === id))];
  if (unknown.length) throw new Error(`no such mission or launch site: ${unknown.join(', ')}`);
  for (const m of CAMPAIGN) {
    if (ONLY && !ONLY.includes(m.id)) continue;
    it(m.id, async () => {
      const settings = SETTINGS.get(m.id)!;
      const solve = async (site: string): Promise<MissionPlan> => {
        if (REFLY) return solutionPlan(m, site, WORLD_FINGERPRINT);
        const log: string[] = [];
        try {
          return REPAIR ? repairUntilOk(m, solutionPlan(m, site, WORLD_FINGERPRINT), log).plan : await solveMission(m, settings.solver, site, log);
        } finally {
          console.log(`${m.id} @ ${site} trims:\n  ${log.join('\n  ')}`);
        }
      };
      const out: Record<string, unknown> = {};
      const lines: string[] = [];
      for (const site of SITES) {
        if (settings.notOffered.has(site)) continue;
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
