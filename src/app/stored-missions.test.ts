/**
 * Stored missions in the game (stored-missions.ts, missions.ts addStoredMissions):
 * fetched at startup, shown view-only next to the bundled historical and
 * hypothetical missions, and nothing but the bundled ones when the fetch fails.
 */
import { describe, expect, it } from 'vitest';
import type { StoredMission } from '../leaderboard/api';
import solved from '../mission/data/historical-plans.json';
import { WORLD_FINGERPRINT } from './mission-layer';
import { addStoredMissions, isHistorical, missionById, missionForLoadedPlan, MISSIONS, onMissionsChanged } from './missions';
import { fetchStoredMissions, historicalOf } from './stored-missions';

const L1_PLAN = (solved as unknown as Record<string, { plan: string }>)['l1-station'].plan;

function stored(over: Partial<StoredMission> = {}): StoredMission {
  return {
    id: 'l1-stored',
    version: 1,
    title: 'L1 station (stored)',
    vehicle: 'Falcon 9',
    description: 'Parks at Earth-Moon L1.',
    note: 'Daily trims.',
    hypothetical: true,
    plan: L1_PLAN,
    events: [],
    objectives: [],
    result: { digest: '0123456789abcdef', deltaV: 765.5, missionTime: 70 * 86400 },
    physics: 'x',
    savedAt: '2026-12-11T00:00:00.000Z',
    ...over,
  };
}

const json = (body: unknown, status = 200) => async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('fetching stored missions', () => {
  it('gives the list the server sends', async () => {
    const list = await fetchStoredMissions({ fetch: json({ physics: { model: 2, data: 'x' }, missions: [stored()] }) as typeof fetch });
    expect(list.map((m) => m.id)).toEqual(['l1-stored']);
  });
  it('gives nothing, without throwing, when offline, on an error status or on a bad body', async () => {
    const offline = (async () => {
      throw new TypeError('Failed to fetch');
    }) as typeof fetch;
    expect(await fetchStoredMissions({ fetch: offline })).toEqual([]);
    expect(await fetchStoredMissions({ fetch: json({ error: 'not-found' }, 404) as typeof fetch })).toEqual([]);
    expect(await fetchStoredMissions({ fetch: (async () => new Response('<!doctype html>', { status: 200 })) as typeof fetch })).toEqual([]);
    expect(await fetchStoredMissions({ fetch: json({ missions: 'no' }) as typeof fetch })).toEqual([]);
  });
});

describe('stored missions in the picker', () => {
  it('skip a plan this build cannot replay as verified', () => {
    expect(historicalOf(stored(), WORLD_FINGERPRINT)).not.toBeNull();
    expect(historicalOf(stored(), 'deadbeef')).toBeNull();
    expect(historicalOf(stored({ plan: 'garbage' }), WORLD_FINGERPRINT)).toBeNull();
  });

  it('join their chapter, view-only, after the bundled ones; a bundled id wins', () => {
    const before = MISSIONS.length;
    let changed = 0;
    onMissionsChanged(() => changed++);
    const h = historicalOf(stored(), WORLD_FINGERPRINT)!;
    const historic = historicalOf(stored({ id: 'old-one', title: 'Old one', hypothetical: false, events: [{ label: 'Moon flyby', date: '2027-01-15T00:00Z', altitudeKm: 100 }] }), WORLD_FINGERPRINT)!;
    const dup = historicalOf(stored({ id: 'l1-station' }), WORLD_FINGERPRINT)!;
    expect(addStoredMissions([h, historic, dup])).toEqual(['historical-l1-stored', 'historical-old-one']);
    expect(changed).toBe(1);
    expect(MISSIONS.length).toBe(before + 2);
    // Groups stay together: every chapter is one run in the list.
    const runs = MISSIONS.map((m) => m.chapter).filter((c, i, a) => i === 0 || a[i - 1] !== c);
    expect(new Set(runs).size).toBe(runs.length);
    const ids = MISSIONS.map((m) => m.id);
    expect(ids.indexOf('historical-l1-stored')).toBe(ids.indexOf('historical-l1-station') + 1);
    expect(ids.indexOf('historical-old-one')).toBeLessThan(ids.indexOf('historical-l1-station'));
    const e = missionById('historical-l1-stored')!;
    expect(e.chapter).toBe('Hypothetical missions');
    expect(e.def).toBeNull();
    expect(isHistorical(e.id)).toBe(true);
    expect(e.historical!.events).toEqual([]);
    expect(missionById('historical-old-one')!.historical!.events[0]).toMatchObject({ label: 'Moon flyby', historicalAltitudeKm: 100 });
    // A share link of the stored plan opens as that mission.
    expect(missionForLoadedPlan('historical-l1-stored', h.plan).missionId).toBe('historical-l1-stored');
    expect(addStoredMissions([h])).toEqual([]);
    expect(changed).toBe(1);
  });
});
