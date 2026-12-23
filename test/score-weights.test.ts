/** A mission's own score weights (`scoring` in its file) are what the core scores with: the comsat counts delta-v alone (#228). */
import { describe, expect, it } from 'vitest';
import { loadTestCore } from '../src/app/core-test-module';
import { CAMPAIGN } from '../src/mission/campaign';
import { carryOver } from '../src/mission/seeds';
import { WORLD_FINGERPRINT } from '../src/mission/world';
import { defaultSite, solutionPlan } from './helpers/campaign-solutions';

const engine = await loadTestCore();
const m = CAMPAIGN.find((x) => x.id === 'geo-from-leo.comsat')!;

describe.skipIf(!engine)('score weights', () => {
  const evaluate = (site: string) => engine!.replayFull({ ...carryOver(solutionPlan(m, site, WORLD_FINGERPRINT)), model: 4 }, m.id, m, 1).evaluation!;

  it('the comsat counts delta-v alone, and its reference is par', () => {
    expect(m.scoring).toMatchObject({ deltaVWeight: 1, timeWeight: 0 });
    expect(evaluate(defaultSite(m))).toMatchObject({ success: true, score: 10_000 });
  });

  it('a flight of another length scores by its delta-v only', () => {
    const e = evaluate('baikonur');
    expect(Math.abs(e.missionTime - m.scoring.timeRef)).toBeGreaterThan(3600);
    expect(e).toMatchObject({ success: true, score: Math.floor((10_000 * m.scoring.deltaVRef) / (Math.ceil(e.deltaV * 10) / 10)) });
  });

  it('every other mission still weighs the two equally', () => {
    for (const x of CAMPAIGN) if (x.id !== m.id) expect(x.scoring, x.id).toMatchObject({ deltaVWeight: 1, timeWeight: 1 });
  });
});
