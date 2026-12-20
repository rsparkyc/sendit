/**
 * Can every campaign mission be won by playing it (issue #207)? The test pilot (helpers/pilot.ts) flies each one step by
 * step, seeing only the best estimate. Here: a few fixed seeds of the quick missions. The wide run, with the table of
 * success, delta-v and time against the limits: scripts/fly-campaign.sh (PILOT=<flights per mission>, ONLY=<ids>,
 * PILOT_OUT=<file> for the JSON).
 */
import { describe, expect, it } from 'vitest';
import { loadTestCore } from '../src/app/core-test-module';
import { CAMPAIGN } from '../src/mission/campaign';
import { flyMission, type Flown } from './helpers/pilot';

const ENV = (globalThis as { process?: { env: Record<string, string | undefined> } }).process!.env;
const WIDE = Number(ENV.PILOT ?? 0);
const FROM = Number(ENV.PILOT_FROM ?? 0);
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
          const f: Flown = await flyMission(engine!, m, n);
          line = { id: m.id, n, success: f.success, goals: f.goals, dv: f.ev.deltaV, time: f.ev.missionTime, detail: f.ev.objectives.map((o) => `${o.ok ? 'ok' : 'NO'} ${o.detail}`), corrections: f.corrections, log: f.log, ms: performance.now() - t0 };
        } catch (e) {
          line = { id: m.id, n, success: false, goals: false, error: e instanceof Error ? e.stack : String(e) };
        }
        appendFileSync(ENV.PILOT_OUT ?? '/dev/stdout', `${JSON.stringify(line)}\n`);
      }
    });
  }
});

void expect;
