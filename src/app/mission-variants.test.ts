/** A mission with variants in the game's catalog: one entry in the list, its number, chapter and opening frame its own whatever the variant (#228, #233). */
import { describe, expect, it, vi } from 'vitest';
import type { Editor as EditorType } from './editor';
import type { MissionSource } from '../mission/mission-file';

// The campaign with the test's variants of geo-from-leo, solved (with the mission's own sites and limits).
vi.mock('../mission/mission-index', async (original) => {
  const { default: variants } = await import('../../test/fixtures/mission-variants.json');
  const { MISSION_FILES } = await original<{ MISSION_FILES: readonly MissionSource[] }>();
  return { MISSION_FILES: MISSION_FILES.map(([file, raw]) => [file, file === 'geo-from-leo.json' ? { ...(raw as object), variants } : raw]) };
});
vi.mock('../mission/campaign-sites', async (original) => {
  const real = await original<typeof import('../mission/campaign-sites')>();
  return { ...real, CAMPAIGN_SITES: { ...real.CAMPAIGN_SITES, 'geo-from-leo.light': real.CAMPAIGN_SITES['geo-from-leo'] } };
});

const { initialPlan, LISTED, missionById, missionForLoadedPlan, MISSIONS } = await import('./missions');
const { Editor } = await import('./editor');
const { Store } = await import('./store');
const { WORLD_FINGERPRINT, encodePlan } = await import('./mission-layer');
const { parsePlanHash, planHash } = await import('./share');
const { bodyIndex } = await import('./physics');

const HEAVY = 'geo-from-leo', LIGHT = 'geo-from-leo.light';

describe('a mission with variants', () => {
  it('is one entry of the mission list, and does not move the others', () => {
    expect(LISTED.filter((m) => m.mission === HEAVY).map((m) => m.id)).toEqual([HEAVY]);
    expect(LISTED.slice(0, 5).map((m) => `${m.chapter}: ${m.title}`)).toEqual(['Sandbox: Sandbox', 'Earth orbit: 1. Plane change', 'Earth orbit: 2. Geostationary', 'Earth orbit: 3. Escape', 'The Moon: 4. Lunar flyby']);
    expect(MISSIONS.length).toBe(LISTED.length + 1);
  });

  it('gives a variant its mission’s number, chapter and view', () => {
    expect(missionById(LIGHT)).toMatchObject({ title: '2. Geostationary: Light satellite', chapter: 'Earth orbit', mission: HEAVY, surfaceView: 'earth' });
  });

  it('tells the variants apart by what differs', () => {
    const want = [{ id: HEAVY, title: 'Heavy satellite', facts: ['Ariane 5 ECA', '10,000 kg', '10 kN'] }, { id: LIGHT, title: 'Light satellite', facts: ['Falcon 9 Block 5', '3,136 kg', '440 N'] }];
    expect(missionById(HEAVY)!.variants).toEqual(want);
    expect(missionById(LIGHT)!.variants).toEqual(want);
    expect(MISSIONS.filter((m) => m.variants.length).map((m) => m.id)).toEqual([HEAVY, LIGHT]);
  });

  it('opens in the mission’s frame, whichever variant is picked', () => {
    for (const id of [HEAVY, LIGHT]) {
      const store = new Store({ frame: { kind: 'inertial', center: 0 } } as never) as unknown as ConstructorParameters<typeof EditorType>[0];
      new Editor(store, WORLD_FINGERPRINT).selectMission(id);
      expect(store.get().missionId).toBe(id);
      expect(store.get().frame).toEqual({ kind: 'surface', center: bodyIndex('earth') });
      expect(store.get().plan.spacecraft.wetMass).toBe(id === HEAVY ? 10000 : 3136);
    }
  });

  it('travels in a link, and a plan of one variant does not pass for another', () => {
    const plan = initialPlan(missionById(LIGHT)!, WORLD_FINGERPRINT);
    const link = parsePlanHash(planHash(LIGHT, plan)!, WORLD_FINGERPRINT);
    expect(link.missionId).toBe(LIGHT);
    expect(encodePlan(link.plan!)).toBe(encodePlan(plan));
    expect(missionForLoadedPlan(LIGHT, link.plan!)).toEqual({ missionId: LIGHT, notice: null });
    expect(missionForLoadedPlan(HEAVY, link.plan!)).toMatchObject({ missionId: 'sandbox', notice: expect.stringContaining('2. Geostationary') });
  });
});
