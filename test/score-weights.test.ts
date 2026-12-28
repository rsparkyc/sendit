/** A mission's own score weights (`scoring` in its file) are what the core scores with: the two geostationary missions count delta-v alone (#228, #252). */
import { describe, expect, it } from 'vitest';
import { loadTestCore } from '../src/app/core-test-module';
import { CAMPAIGN } from '../src/mission/campaign';
import { WORLD_FINGERPRINT } from '../src/mission/world';
import { defaultSite, flownSolution } from './helpers/campaign-solutions';

const engine = await loadTestCore();
const GEO = CAMPAIGN.filter((x) => x.id === 'geo-from-leo' || x.id === 'geo-from-leo.comsat');

describe.skipIf(!engine).each(GEO.map((m) => [m.id, m] as const))('score weights: %s', (_id, m) => {
  const evaluate = (site: string) => engine!.replayFull(flownSolution(m, site, WORLD_FINGERPRINT), m.id, m, 1).evaluation!;

  it('delta-v alone counts, and the reference is par', () => {
    expect(m.scoring).toMatchObject({ deltaVWeight: 1, timeWeight: 0 });
    expect(evaluate(defaultSite(m))).toMatchObject({ success: true, score: 10_000 });
  });

  it('a flight of another length scores by its delta-v only', () => {
    const e = evaluate('tanegashima');
    expect(Math.abs(e.missionTime - m.scoring.timeRef)).toBeGreaterThan(3600);
    expect(e).toMatchObject({ success: true, score: Math.floor((10_000 * m.scoring.deltaVRef) / (Math.ceil(e.deltaV * 10) / 10)) });
  });

});

describe('score weights', () => {
  it('every other mission weighs the two equally', () => {
    expect(GEO).toHaveLength(2);
    for (const x of CAMPAIGN) if (!GEO.includes(x)) expect(x.scoring, x.id).toMatchObject({ deltaVWeight: 1, timeWeight: 1 });
  });
});
