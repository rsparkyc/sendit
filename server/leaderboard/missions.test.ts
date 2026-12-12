/**
 * Stored missions (missions.ts, #137) end to end on the in-memory harness:
 * the operator's save (a direct invocation, through save-mission.ts as the CLI
 * sends it), the server's replay of the reference plan (the test reference
 * verifier with the stand-in flight, test-kit.ts), the table rows, and the
 * public list. The real Rust verifier on the L1 plan: core/ts/stored-mission.vec.ts.
 */
import { describe, expect, it } from 'vitest';
import solved from '../../src/mission/data/historical-plans.json';
import { HISTORICAL_FACTS } from '../../src/mission/historical';
import { vehicleSpec } from '../../src/mission/vehicles';
import { encodePlan } from '../../src/mission/plan';
import type { SaveMissionRequest } from '../../src/leaderboard/api';
import { unmarshalItem } from './dynamo';
import { handle, type UrlEvent } from './http';
import { MISSION_PK } from './missions';
import { planOf, saveEvent, saveMission, saveRequestOf } from './save-mission';
import { Harness, plan, TEST_MISSION } from './test-kit';

const L1_PLAN = (solved as unknown as Record<string, { plan: string }>)['l1-station'].plan;

/** The L1 station as an operator would write its file, with the plan given as a share link. */
function l1File(): Record<string, unknown> {
  const f = HISTORICAL_FACTS['l1-station'];
  return { id: 'l1-station-stored', title: f.title, vehicle: vehicleSpec(f.vehicle).name, description: f.description, note: f.caveat, hypothetical: true, plan: `https://sendit.example/#m=historical-l1-station&p=${L1_PLAN}` };
}

/** The submit function, invoked directly (as Lambda Invoke from the operator's CLI). */
const invoke = (h: Harness) => (ev: UrlEvent) => handle(h.service, ev, h.config.maxBodyBytes, (o) => h.logs.push(o), 'submit');

function req(h: Harness, over: Partial<SaveMissionRequest> = {}): SaveMissionRequest {
  return { id: 'showcase', title: 'Showcase', vehicle: 'Test rocket', description: 'A test showcase.', note: '', hypothetical: true, plan: encodeOf(h, [100]), ...over };
}

function encodeOf(h: Harness, burns: number[]): string {
  return encodePlan(plan(h.engine, { burns }));
}

function missionRows(h: Harness) {
  return [...h.db.items.values()].filter((i) => (i.pk as { S: string }).S.startsWith('MISSION#'));
}

describe('stored missions', () => {
  it('seeds the L1 station from a share link: replayed, stored, listed', async () => {
    const h = new Harness();
    const r = await saveMission(saveRequestOf(l1File()), invoke(h));
    expect(r.created).toBe(true);
    expect(r.mission).toMatchObject({ id: 'l1-station-stored', version: 1, hypothetical: true, plan: L1_PLAN, physics: h.engine.physicsVersion, savedAt: new Date(h.clock).toISOString() });
    expect(r.mission.result.digest).toEqual(expect.any(String));
    expect(h.flights).toBe(1);

    const rows = missionRows(h);
    expect(rows).toHaveLength(1);
    const row = unmarshalItem(rows[0]);
    expect(row).toMatchObject({ pk: MISSION_PK, sk: 'M#l1-station-stored', version: 1 });
    // In no leaderboard index.
    expect(Object.keys(row).sort()).toEqual(['m', 'pk', 'sk', 'version']);

    const list = await h.call('GET', '/api/leaderboard/stored-missions', { role: 'read' });
    expect(list.status).toBe(200);
    expect(list.headers['cache-control']).toBe('public, max-age=60');
    expect(list.body.physics).toEqual({ model: h.engine.model, data: h.engine.fingerprint });
    expect(list.body.missions).toEqual([r.mission]);
  });

  it('a second save replaces the mission with the next version', async () => {
    const h = new Harness();
    await saveMission(req(h), invoke(h));
    h.clock += 1000;
    const r = await saveMission(req(h, { title: 'Showcase, revised', plan: encodeOf(h, [120]) }), invoke(h));
    expect(r.created).toBe(false);
    expect(r.mission).toMatchObject({ version: 2, title: 'Showcase, revised' });
    expect(missionRows(h)).toHaveLength(1);
    const list = await h.call('GET', '/api/leaderboard/stored-missions');
    expect(list.body.missions.map((m: { version: number }) => m.version)).toEqual([2]);
  });

  it('is refused through the site, and the read function does not serve it', async () => {
    const h = new Harness();
    const body = req(h);
    const viaSite = await h.call('POST', '/api/leaderboard/admin/missions', { body, role: 'submit' });
    expect(viaSite.status).toBe(403);
    expect(viaSite.body.error).toBe('forbidden');
    const viaRead = await h.call('POST', '/api/leaderboard/admin/missions', { body, role: 'read', direct: true });
    expect(viaRead.status).toBe(404);
    expect(h.flights).toBe(0);
    expect(missionRows(h)).toHaveLength(0);
  });

  it('refuses a plan the leaderboard would refuse, with the same error, and stores nothing', async () => {
    const h = new Harness();
    const cases: [Partial<SaveMissionRequest>, number, string][] = [
      [{ plan: 'not-a-plan' }, 422, 'invalid-plan'],
      [{ plan: encodePlan(plan(h.engine, { rtol: 1e-6 })) }, 422, 'rule-violation'],
      // The stand-in flight fails a plan without burns.
      [{ plan: encodePlan(plan(h.engine, { burns: [] })) }, 422, 'objectives-not-met'],
      [{ plan: encodePlan(plan(h.engine, { data: 'deadbeef' })) }, 409, 'version-mismatch'],
    ];
    for (const [over, status, error] of cases) {
      const r = await h.call('POST', '/api/leaderboard/admin/missions', { body: req(h, over), role: 'submit', direct: true });
      expect([r.status, r.body.error], JSON.stringify(over).slice(0, 60)).toEqual([status, error]);
    }
    expect(missionRows(h)).toHaveLength(0);
  });

  it('checks the request shape and refuses a campaign mission id', async () => {
    const h = new Harness();
    const bad: Record<string, unknown>[] = [
      { ...req(h), id: 'Bad Id' },
      { ...req(h), title: '' },
      { ...req(h), hypothetical: 'yes' },
      { ...req(h), extra: 1 },
      { ...req(h), events: [{ label: 'x', date: 'never', altitudeKm: 1 }] },
      { ...req(h), objectives: ['flyby'] },
      { ...req(h), id: TEST_MISSION.id },
    ];
    for (const body of bad) {
      const r = await h.call('POST', '/api/leaderboard/admin/missions', { body, role: 'submit', direct: true });
      expect([r.status, r.body.error], JSON.stringify(body).slice(0, 80)).toEqual([400, 'bad-request']);
    }
    expect(h.flights).toBe(0);
  });

  it('lists only missions verified under the current physics', async () => {
    const h = new Harness();
    await saveMission(req(h), invoke(h));
    const physics = { model: h.engine.model, fingerprint: `${h.engine.fingerprint}-next` };
    const { testEngine } = await import('./test-kit');
    h.setEngine(testEngine({ catalog: [TEST_MISSION], physics }));
    const list = await h.call('GET', '/api/leaderboard/stored-missions');
    expect(list.body.missions).toEqual([]);
  });

  it('leaves the leaderboard alone', async () => {
    const h = new Harness();
    await saveMission(saveRequestOf(l1File()), invoke(h));
    const s = await h.submit(1, plan(h.engine, { burns: [150] }));
    expect(s.status).toBe(200);
    expect(s.body.ranks.combined.rank).toBe(1);
    const b = await h.board('combined');
    expect(b.body.entries).toHaveLength(1);
    const missions = await h.call('GET', '/api/leaderboard/missions');
    expect(missions.body.missions.map((m: { id: string }) => m.id)).toEqual([TEST_MISSION.id]);
  });

  it('reads the plan out of a share link', () => {
    expect(planOf(`https://x.example/#m=sandbox&p=${L1_PLAN}&n=abc`)).toBe(L1_PLAN);
    expect(planOf(`#p=${L1_PLAN}`)).toBe(L1_PLAN);
    expect(planOf(L1_PLAN)).toBe(L1_PLAN);
    expect(() => planOf('https://x.example/#m=sandbox')).toThrow(/no plan/);
    expect(saveEvent(saveRequestOf(l1File())).requestContext).toEqual({ http: { method: 'POST' } });
  });
});
