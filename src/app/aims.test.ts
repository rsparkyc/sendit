/** The remembered passes (aims.ts): kept beside the plan in links and storage, never in it. */
import { describe, expect, it } from 'vitest';
import { aimsAhead, cleanAims, decodeAims, encodeAims, suggestedAltitude, withAim, type Aim } from './aims';
import { WORLD_FINGERPRINT } from './mission-layer';
import { initialPlan, missionById, MISSIONS } from './missions';
import { parsePlanHash, parseSavedEditor, planHash, serializeEditor } from './share';

const DAY = 86400;
const venus: Aim = { body: 'venus', altitude: 800e3, theta: 12.34, t: 1e9 };
const mercury: Aim = { body: 'mercury', altitude: 500e3, theta: null, t: 1e9 + 100 * DAY };

describe('remembered passes', () => {
  it('a pass planned again replaces itself; another of the same body much later does not', () => {
    const a = withAim(withAim([], mercury), venus);
    expect(a).toEqual([venus, mercury]);
    expect(withAim(a, { ...venus, altitude: 900e3, t: venus.t + DAY }).map((x) => x.altitude)).toEqual([900e3, 500e3]);
    expect(withAim(a, { ...venus, t: venus.t + 225 * DAY })).toHaveLength(3);
    expect(withAim(a, { ...venus, t: NaN })).toBe(a);
    expect(aimsAhead(a, venus.t)).toEqual([mercury]);
  });
  it('travels in links and storage beside the plan, whose encoding does not change', () => {
    const plan = initialPlan(MISSIONS[0], WORLD_FINGERPRINT);
    const plain = planHash('sandbox', plan)!, link = planHash('sandbox', plan, ['TLI'], [venus, mercury])!;
    expect(new URLSearchParams(link.slice(1)).get('p')).toBe(new URLSearchParams(plain.slice(1)).get('p'));
    expect(plain).not.toContain('&a=');
    expect(parsePlanHash(link, WORLD_FINGERPRINT).aims).toEqual([venus, mercury]);
    expect(parsePlanHash(plain, WORLD_FINGERPRINT).aims).toEqual([]);
    expect(parseSavedEditor(serializeEditor('sandbox', plan, [], [], [venus]))!.aims).toEqual([venus]);
    expect(parseSavedEditor(serializeEditor('sandbox', plan, []))!.aims).toEqual([]);
  });
  it('drops whatever it cannot use', () => {
    for (const bad of [null, '', '{', '[]', '[1,2]', '{"body":"venus"}', '[["nowhere",1,2,3]]', '[["venus",-5,0,1]]', '[["venus","x",0,1]]']) expect(decodeAims(bad)).toEqual([]);
    expect(cleanAims([{ ...venus, theta: -90, extra: '<b>' }])).toEqual([{ ...venus, theta: 270 }]);
    expect(encodeAims([])).toBeNull();
  });
  it('suggests an altitude that counts for the mission', () => {
    for (const id of ['lunar-flyby', 'venus-flyby', 'mars-flyby', 'venus-to-mercury', 'jupiter-saturn', 'lunar-free-return']) {
      const def = missionById(id)!.def!;
      for (const o of def.objectives.flatMap((x) => (x.kind === 'sequence' ? x.steps : [x]))) {
        if (o.kind !== 'flyby') continue;
        const alt = suggestedAltitude(def, o.body);
        expect(alt).toBeGreaterThan(o.minAltitude ?? 0);
        expect(alt).toBeLessThanOrEqual(o.maxAltitude ?? Infinity);
      }
    }
    expect(suggestedAltitude(null, 'venus')).toBe(500e3);
  });
});
