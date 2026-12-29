/**
 * The planner's moon jobs (moon-job.ts, issue #310) flown by the Rust core: from a ship on its way in to Jupiter, passes picked one
 * by one, put in the plan as burns, and what the scoring replay makes of them. The planning math by itself, about a made-up
 * planet, is in test/planning-moon-capture.test.ts.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { CoreEngine } from './core-engine';
import { loadTestCore } from './core-test-module';
import { WORLD_FINGERPRINT, type MissionPlan } from './mission-layer';
import { initialPlan, missionById, SPACECRAFT_PRESETS } from './missions';
import { nodesOf, setStages } from './nodes';
import { BODY_DATA } from './physics';
import type { MoonAsk, MoonNext, MoonNextAnswer, MoonSearchAnswer } from './moon-types';
import { tooLow } from './orbit-lasts';
import { plannerCore } from './planner-core';
import type { FromPlanner } from './protocol';
import { measuredClosest } from './transfer';

const engine: CoreEngine | null = await loadTestCore();
const DAY = 86400;
const jupiter = BODY_DATA.find((b) => b.id === 'jupiter')!;

/** Coming in to Jupiter at 5.6 km/s, 40 days out, aimed for a low pass, the way its moons go round. */
function arriving(): MissionPlan {
  const plan = setStages(initialPlan(missionById('sandbox')!, WORLD_FINGERPRINT), null, SPACECRAFT_PRESETS.find((c) => c.id === 'probe')!.craft);
  const w = 5600;
  const r = 40 * DAY * w;
  const v = Math.sqrt(w * w + (2 * jupiter.gm) / r);
  return { ...plan, epoch: 1.06e9, rtol: 1e-12, burns: [], duration: 400 * DAY, start: { kind: 'state', center: 'jupiter', state: [-r, -8e8, 0, v, 0, 0] } };
}

describe.skipIf(!engine)('a tour of moons picked by hand and flown', () => {
  const plan = arriving();
  const ask: MoonAsk = { body: 'jupiter', t: plan.epoch + 40 * DAY, vInf: [0, 0, 0], altitude: null, goal: { kind: 'planet', periapsis: null, apoapsis: 1.6e9 }, longest: 1200 };
  const out: FromPlanner[] = [];
  let run: ReturnType<typeof plannerCore>;
  const answer = <T extends FromPlanner['type']>(type: T) => {
    const m = out.filter((q) => q.type === type).at(-1);
    if (!m) throw new Error(`no ${type}`);
    return m as Extract<FromPlanner, { type: T }>;
  };
  let first: MoonNextAnswer;
  let pick: MoonNext;
  let read: MoonAsk;

  beforeAll(async () => {
    run = plannerCore(engine!, (m) => { out.push(m); }, { core: 0 });
    // (The arrival as the flight has it comes with any search's answer.)
    await run.moonSearch({ type: 'moon-search', id: 1, plan, ask: { ...ask, stops: [{ moon: 'ganymede' }], only: true } });
    read = (answer('moon-search') as MoonSearchAnswer).ask;
    await run.moonNext({ type: 'moon-next', id: 2, plan: null, ask: read, tour: null });
    first = answer('moon-next');
    pick = first.options.find((q) => !q.deadEnd)!;
  }, 60_000);

  it('reads the arrival from the flight', () => {
    expect(Math.hypot(...read.vInf)).toBeGreaterThan(5500);
    expect(Math.hypot(...read.vInf)).toBeLessThan(5800);
    expect(Math.abs(read.t - ask.t)).toBeLessThan(20 * DAY);
  });

  it('tells the passes that can come next, and what they lead to', async () => {
    expect(first.ok).toBe(true);
    for (const q of first.options) {
      expect(q.smallest.apoapsis).toBeLessThanOrEqual(q.largest.apoapsis);
      expect(q.tour.stops.at(-1)).toMatchObject({ body: q.body, t: q.t, chosen: true });
    }
    await run.moonNext({ type: 'moon-next', id: 3, plan: null, ask: read, tour: pick.tour.capture });
    const { options } = answer('moon-next');
    expect(options.length).toBeGreaterThan(0);
    expect(options[0].t).toBeGreaterThan(pick.t);
    expect(options[0].tour.stops.map((z) => z.body).slice(0, 2)).toEqual(['jupiter', pick.body]);
  });

  it('flies them: the replay passes the moons picked, when and as high as the result says', async () => {
    await run.moonNext({ type: 'moon-next', id: 4, plan: null, ask: read, tour: pick.tour.capture });
    const second = (answer('moon-next') as MoonNextAnswer).options[0];
    out.length = 0;
    await run.moonFly({ type: 'moon-fly', id: 5, plan, missionId: 'sandbox', ask: { ...read, only: true }, capture: second.tour.capture });
    const f = answer('moon-fly');
    expect({ ok: f.ok, reached: f.reached, refused: f.refused, message: f.message }).toMatchObject({ ok: true, reached: 'goal', refused: [] });
    expect(f.message).toMatch(/m\/s is left/);
    // No last burn: where that leaves the ship is told all the same.
    expect(f.orbit!.apoapsis).toBeGreaterThan(f.orbit!.periapsis);
    expect(f.lasts!.ok).toBe(f.hits === null);
    expect(f.message.includes('runs into')).toBe(f.hits !== null);
    expect(f.stops.map((z) => z.body)).toEqual(['jupiter', pick.body, second.body]);
    expect(f.stops.slice(1).every((z) => z.chosen)).toBe(true);
    expect(out.some((m) => m.type === 'progress' && m.moons)).toBe(true);
    // What it says it takes is what the plan has.
    const nodes = nodesOf(f.plan);
    expect(f.totals.all).toBeCloseTo(nodes.reduce((q, n) => q + Math.hypot(...n.node.dv), 0), 3);
    expect(f.stops.flatMap((z) => z.burns.map((b) => b.index)).sort()).toEqual(nodes.map((_, i) => i));
    // A burn's time is its ignition.
    for (const b of f.stops.flatMap((z) => z.burns)) expect(b.t).toBe(f.plan.epoch + f.plan.burns[b.index!].start);
    const last = f.stops[2];
    const r = engine!.replayFull({ ...f.plan, duration: last.t - f.plan.epoch + 2 * DAY }, 'sandbox', missionById('sandbox')!.def, 1).result;
    expect(r.outcome).toBe('completed');
    expect(tooLow(r.events, ['jupiter', 'io', 'europa', 'ganymede', 'callisto'], read.t - DAY, last.t + DAY)).toBeNull();
    // (Each by itself: the two can be of the same moon.)
    for (const z of f.stops.slice(1)) {
      const near = measuredClosest(r.events.filter((e) => Math.abs(e.t - z.t) < DAY), z.body)!;
      expect(Math.abs(near.t - z.t)).toBeLessThan(120);
      expect(Math.abs(near.altitude - z.altitude)).toBeLessThan(30e3);
    }
  }, 120_000);

  it('flies another tour when one takes much more than it should, shows the first meanwhile, and keeps the cheaper', async () => {
    // (Two ways to begin, each to one pass. What they should take is set far too low, so they come out dear.)
    const starts = [...new Map(first.options.filter((q) => !q.deadEnd).map((q) => [q.t, q])).values()].slice(0, 12);
    const each: { q: MoonNext; all: number }[] = [];
    for (const q of starts) {
      await run.moonFly({ type: 'moon-fly', id: 20, plan, missionId: 'sandbox', ask: { ...read, only: true }, capture: q.tour.capture });
      const f = answer('moon-fly');
      if (f.ok) each.push({ q, all: f.totals.all });
      if (each.length === 2) break;
    }
    expect(each).toHaveLength(2);
    const [cheap, costly] = each.sort((a, b) => a.all - b.all);
    const put = (c: MoonNext, dv: number) => ({ ...c.tour.capture, dv, corrections: 0 });
    for (const [one, two] of [[costly, cheap], [cheap, costly]]) {
      out.length = 0;
      await run.moonFly({ type: 'moon-fly', id: 21, plan, missionId: 'sandbox', ask: { ...read, only: true }, capture: put(one.q, 100), others: [put(two.q, 100)] });
      const f = answer('moon-fly');
      const shown = out.flatMap((m) => (m.type === 'progress' && m.moons?.finished ? [m.moons.finished] : []));
      expect(shown.map((q) => [q.tour, q.totals.all])).toEqual([[0, one.all]]);
      expect([f.tour, f.totals.all]).toEqual([one === cheap ? 0 : 1, cheap.all]);
      expect(f.message).toMatch(/It takes [\d,]+ m\/s, where the search had 100: /);
    }
    // With no other way to begin, the same tour is flown again.
    out.length = 0;
    await run.moonFly({ type: 'moon-fly', id: 23, plan, missionId: 'sandbox', ask: { ...read, only: true }, capture: put(cheap.q, 100) });
    expect(out.filter((m) => m.type === 'progress' && m.moons?.finished)).toHaveLength(1);
    expect(answer('moon-fly')).toMatchObject({ tour: 0, ok: true, totals: { all: cheap.all }, failed: [] });
    // One that takes what it should is the answer at once.
    out.length = 0;
    await run.moonFly({ type: 'moon-fly', id: 22, plan, missionId: 'sandbox', ask: { ...read, only: true }, capture: put(costly.q, costly.all), others: [put(cheap.q, cheap.all)] });
    expect(answer('moon-fly')).toMatchObject({ tour: 0, totals: { all: costly.all } });
    expect(answer('moon-fly').message).not.toMatch(/It takes/);
  }, 120_000);

  it('just captures: past the first moon at a safe height, and up at the top, so that it lasts', async () => {
    await run.moonSearch({ type: 'moon-search', id: 8, plan, ask: { ...ask, goal: { kind: 'capture' } } });
    const { ask: from, tours } = answer('moon-search') as MoonSearchAnswer;
    await run.moonFly({ type: 'moon-fly', id: 9, plan, missionId: 'sandbox', ask: from, capture: tours[0].capture });
    const f = answer('moon-fly');
    expect({ ok: f.ok, reached: f.reached, hits: f.hits, message: f.message }).toMatchObject({ ok: true, reached: 'goal', hits: null });
    expect(f.lasts).toMatchObject({ ok: true, days: 365 });
    expect(f.stops[1].altitude).toBeGreaterThan(35e3);
    expect(f.totals.all).toBeLessThan(900);
    const r = engine!.replayFull({ ...f.plan, duration: from.t - f.plan.epoch + 400 * DAY }, 'sandbox', missionById('sandbox')!.def, 1).result;
    expect(r.outcome).toBe('completed');
  }, 120_000);

  it('says so when the arrival is aimed too far off', async () => {
    const { start } = plan;
    if (start.kind !== 'state') throw new Error('the plan starts from a state');
    const wide: MissionPlan = { ...plan, start: { ...start, state: start.state.map((v, k) => (k === 1 ? 2.2e9 : v)) as typeof start.state } };
    await run.moonFly({ type: 'moon-fly', id: 7, plan: wide, missionId: 'sandbox', ask: read, capture: pick.tour.capture, others: [pick.tour.capture], tries: 2 });
    const f = answer('moon-fly');
    expect(f).toMatchObject({ ok: false, reached: 'nothing', stops: [] });
    expect(f.message).toMatch(/too far to correct/);
    expect(f.failed).toHaveLength(1);
  }, 60_000);

  it('stops when canceled', async () => {
    const job = run.moonFly({ type: 'moon-fly', id: 6, plan, missionId: 'sandbox', ask: read, capture: pick.tour.capture });
    run.aborts.get(6)!.abort(new Error('canceled'));
    await expect(job).rejects.toThrow('canceled');
  }, 60_000);
});
