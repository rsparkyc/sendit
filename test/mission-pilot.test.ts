/**
 * Can every campaign mission be won by playing it (issue #207)? The test pilot (helpers/pilot.ts) flies each one step by
 * step, seeing only the best estimate. Here: a few fixed seeds of the quick missions. The wide run, with the table of
 * success, delta-v and time against the limits: scripts/fly-campaign.sh (PILOT=<flights per mission>, ONLY=<ids>,
 * PILOT_OUT=<file> for the JSON, SITE=<launch site>, IDLE=<hours before the first correction>).
 */
import { describe, expect, it } from 'vitest';
import { loadTestCore } from '../src/app/core-test-module';
import { CAMPAIGN } from '../src/mission/campaign';
import { validatePlan } from '../src/mission/plan';
import { designPlan, flyMission, type Flown } from './helpers/pilot';

const ENV = (globalThis as { process?: { env: Record<string, string | undefined> } }).process!.env;
const WIDE = Number(ENV.PILOT ?? 0);
const FROM = Number(ENV.PILOT_FROM ?? 0);
/** Other launch sites than the mission's own (a site id), and a player who only looks this many hours after the first burn. */
const SITE = ENV.SITE || undefined;
const IDLE = Number(ENV.IDLE ?? 0) * 3600;
const ONLY = ENV.ONLY ? ENV.ONLY.split(',') : null;
const engine = await loadTestCore();

describe.skipIf(!engine || !WIDE)('the pilot flies the campaign many times', { timeout: 12 * 3_600_000 }, () => {
  for (const m of CAMPAIGN) {
    if (ONLY && !ONLY.includes(m.id)) continue;
    it(m.id, async () => {
      const FS = 'node:fs';
      const { appendFileSync } = (await import(/* @vite-ignore */ FS)) as { appendFileSync(p: string, s: string): void };
      for (let n = FROM; n < FROM + WIDE; n++) {
        let line: object;
        const t0 = performance.now();
        try {
          const f: Flown = await flyMission(engine!, m, n, designPlan(m, SITE), IDLE);
          line = { id: m.id, n, ...(SITE ? { site: SITE } : {}), success: f.success, goals: f.goals, dv: f.ev.deltaV, time: f.ev.missionTime, detail: f.ev.objectives.map((o) => `${o.ok ? 'ok' : 'NO'} ${o.detail}`), corrections: f.corrections, log: f.log, ms: performance.now() - t0 };
        } catch (e) {
          line = { id: m.id, n, success: false, goals: false, error: e instanceof Error ? e.stack : String(e) };
        }
        appendFileSync(ENV.PILOT_OUT ?? '/dev/stdout', `${JSON.stringify(line)}\n`);
      }
    });
  }
});

/** Flights of each mission flown here, from its own launch site or the one after the @: fixed seeds, the quick missions. */
const QUICK: Record<string, number[]> = { 'lunar-flyby': [1, 2], 'geo-from-leo': [1], 'geo-from-leo@baikonur': [1, 2], 'earth-escape': [1], 'mars-flyby': [1], 'venus-to-mercury': [1] };

describe.skipIf(!engine || !!WIDE)('the pilot wins by waiting for tracking and correcting', { timeout: 300_000 }, () => {
  for (const [name, seeds] of Object.entries(QUICK)) {
    const [id, site] = name.split('@');
    it(name, async () => {
      const m = CAMPAIGN.find((x) => x.id === id)!;
      for (const n of seeds) {
        const f = await flyMission(engine!, m, n, designPlan(m, site));
        expect(f.ev.objectives.filter((o) => !o.ok).map((o) => o.detail), `flight ${n}:\n${f.log.join('\n')}`).toEqual([]);
        // What the leaderboard takes: every burn flown, with its seed, to the end.
        expect(f.plan.burns.every((b) => /^[0-9a-f]{16}$/.test(b.seed ?? ''))).toBe(true);
        expect(validatePlan(f.plan)).toEqual([]);
        // Only real burns: none below what the engine can do.
        for (const c of f.corrections) expect(c.dv).toBeGreaterThan(0.05);
      }
    });
  }
  it('the same seeds fly the same flight; without corrections a lunar flyby misses', async () => {
    const m = CAMPAIGN.find((x) => x.id === 'lunar-flyby')!;
    const [a, b] = [await flyMission(engine!, m, 2), await flyMission(engine!, m, 2)];
    expect(a.plan).toEqual(b.plan);
    expect(a.corrections.length).toBeGreaterThan(0);
    const kept = a.plan.burns.filter((_, i) => i === 0);
    const { separations: _s, ...rest } = a.plan;
    void _s;
    expect(engine!.replayFull({ ...rest, burns: kept, separations: [] }, m.id, m, 1).evaluation!.success).toBe(false);
  });
});
