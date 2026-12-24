/**
 * The correction tool (#207) through what the planner worker runs (planner-core.ts): a refined departure to Mars is on
 * target as planned; its burn fires with an error, and one correction at a time, from the best estimate, brings it
 * back. What it says the pass can be off by must be true of the flights that can still happen.
 */
import { describe, expect, it } from 'vitest';
import { ignite } from './flight';
import { geocentricLatitudeDeg, launchSite, WORLD_FINGERPRINT, type MissionPlan } from './mission-layer';
import { initialPlan, launchOf, missionById, withLaunch, withLaunchRule } from './missions';
import { addNode, addSeparation } from './nodes';
import { chainLegSteps, correctionTime, CORRECTION_GUESS_DV, declinationDeg } from './chain-apply';
import { loadTestCore } from './core-test-module';
import { plannerCore } from './planner-core';
import { porkchopRequest } from './porkchop-view';
import type { FromPlanner, ToPlanner } from './protocol';
import { Tracker } from './estimate';
import { designPlan } from '../../test/helpers/pilot';
import type { CompleteMission } from '../mission/objectives';
import { planningLevels } from './tracking';
import { seedStream } from '../../test/helpers/pilot';
import { calendarToTdb } from './time';
import { defaultInclination, flownTolerance, launchOpportunities, onTarget } from './transfer';

const engine = await loadTestCore();
const out: FromPlanner[] = [];
const core = engine ? plannerCore(engine, (m) => out.push(m)) : null!;
const DAY = 86400;
const date = (y: number, mo: number, d: number) => calendarToTdb({ year: y, month: mo, day: d, hour: 0, minute: 0, second: 0 });
const take = <T extends FromPlanner['type']>(type: T) => {
  const m = out.filter((x) => x.type === type || x.type === 'error').at(-1);
  if (!m || m.type === 'error') throw new Error(m ? (m as { message: string }).message : `no ${type}`);
  return m as Extract<FromPlanner, { type: T }>;
};

describe('flown tolerance', () => {
  it('on target: within 5 % of the altitude, at least 10 km, and not an impact', () => {
    expect(flownTolerance(500e3)).toBe(25e3);
    expect(flownTolerance(100e3)).toBe(10e3);
    expect(onTarget({ altitude: 520e3, impact: false }, 500e3)).toBe(true);
    expect(onTarget({ altitude: 530e3, impact: false }, 500e3)).toBe(false);
    expect(onTarget({ altitude: 500e3, impact: true }, 500e3)).toBe(false);
    expect(onTarget(null, 500e3)).toBe(false);
  });
});

/** Porkchop minimum, launch opportunity, departure node, refine: as the Transfer tab does. */
async function refined(missionId: string, arrival: string, dep: [number, number], arr: [number, number], altitude: number) {
  await core.porkchop(1, porkchopRequest('earth', arrival, dep[0], dep[1], arr[0], arr[1], 120, 120));
  const g = take('porkchop').grid;
  let k = -1;
  for (let q = 0; q < g.c3.length; q++) if (Number.isFinite(g.c3[q]) && (k < 0 || g.c3[q] < g.c3[k])) k = q;
  const i = k % g.nDep;
  const tDep = g.depTimes[i];
  const tArr = g.arrTimes[(k - i) / g.nDep];
  const v = g.vInfDep[k];
  const vInf = [v * Math.cos(g.dla[k]) * Math.cos(g.rla[k]), v * Math.cos(g.dla[k]) * Math.sin(g.rla[k]), v * Math.sin(g.dla[k])];
  const entry = missionById(missionId)!;
  let plan: MissionPlan = initialPlan(entry, WORLD_FINGERPRINT);
  const l = launchOf(plan)!;
  const inc = defaultInclination(geocentricLatitudeDeg(launchSite(l.site)), (g.dla[k] * 180) / Math.PI);
  const op = launchOpportunities(l.site, vInf, tDep, inc, tDep - 2 * DAY, tDep).filter((o) => o.allowed && o.t < tDep - 3 * 3600).at(-1)!;
  plan = withLaunchRule(entry, withLaunch(plan, { ...l, time: op.t, azimuthDeg: op.azimuthDeg }));
  core.departure({ type: 'departure', id: 2, plan, departure: 'earth', vInf, tDep, tArr });
  const d = take('departure');
  const target = { body: arrival, altitude, theta: null, tArr };
  await core.correct({ type: 'correct', id: 3, plan: d.plan, missionId, burn: d.index, target });
  const c = take('correct');
  expect(c.ok).toBe(true);
  // Honest: on target only if the flight as flown is.
  expect(c.onTarget).toBe(onTarget(c.measured, altitude));
  return { c, def: entry.def ?? null };
}

const TOL = flownTolerance(2000e3);
/** What tracking knows of a flight at `now`, as the page hands it to the planner. */
const levelsAt = (p: MissionPlan, now: number) => {
  const tracking = new Tracker(engine!).at(p, 'mars-flyby', missionById('mars-flyby')!.def!, now);
  return planningLevels(p, { plan: p, tracking });
};
const ask = async (plan: MissionPlan, now: number, x: Partial<Extract<ToPlanner, { type: 'correction' }>> = {}) => {
  core.setTracking(levelsAt(plan, now));
  await core.correction({ type: 'correction', id: 20, plan, missionId: 'mars-flyby', now, target: { body: 'mars', altitude: 2000e3, theta: null, tArr: null }, at: null, replace: null, nextStop: null, ...x });
  return take('correction');
};

describe.skipIf(!engine)('one correction at a time, from the best estimate (the Rust core)', () => {
  it('Mars flyby: nothing to correct as planned; after a burn that missed, one correction, worth more the longer it waits for tracking', async () => {
    const { c, def } = await refined('mars-flyby', 'mars', [date(2028, 9, 1), date(2029, 3, 1)], [date(2029, 5, 1), date(2030, 3, 1)], 2000e3);
    expect(c.onTarget).toBe(true);
    expect(c.side).not.toBeNull();
    const fired = ignite(c.plan!, () => '0123456789abcdef');
    const cutoff = fired.burns[0].start + fired.burns[0].duration;
    const on = (t: number) => ({ plan: { ...fired, now: t }, now: t });

    // Five minutes after it: nobody knows yet how it went, and the tool says so instead of knowing.
    const early = on(cutoff + 300);
    const r0 = await ask(early.plan, early.now);
    expect(r0.ok).toBe(true);
    expect(r0.before!.off).toBeGreaterThan(10 * TOL);
    // Worked out now for a burn days ahead: today's doubt stays in it, whatever tracking finds out until then.
    const ahead = await ask(early.plan, early.now, { at: early.now + 10 * DAY });
    expect(ahead.after!.tracking).toBeCloseTo(r0.after!.tracking, -5);
    expect(ahead.after!.again).toBeLessThan(0.2 * ahead.after!.within);
    // The flight as estimated an hour on is the same for another seed: nothing of the true one leaks into the plan.
    const other = { ...ignite(c.plan!, () => 'fedcba9876543210'), now: cutoff + 1 };
    const same = { ...fired, now: cutoff + 1 };
    const [p, q] = [await ask(same, cutoff + 1), await ask(other, cutoff + 1)];
    expect([p.dv, p.verdict, p.before, p.after, p.options]).toEqual([q.dv, q.verdict, q.before, q.after, q.options]);

    // Ten days on it is known: one burn, which leaves only its own error.
    const late = on(cutoff + 10 * DAY);
    const r = await ask(late.plan, late.now);
    expect(r.verdict).toBe('worth');
    expect(r.dv).toBeGreaterThan(1);
    expect(r.separation).not.toBeNull();
    expect(Math.abs(r.after!.altitude - 2000e3)).toBeLessThan(TOL);
    expect(r.after!.within).toBeLessThan(0.1 * r.before!.off);
    expect(r.after!.tracking).toBeLessThan(0.1 * r.after!.own);
    expect(r.after!.within).toBeLessThan(r0.after!.within);
    // It adds one burn, ahead of now, and leaves the past alone.
    expect(r.plan!.burns.length).toBe(2);
    expect(r.plan!.burns[0]).toEqual(fired.burns[0]);
    expect(r.index).toBe(1);
    expect(r.plan!.burns[1].start).toBeGreaterThan(late.now);
    expect(r.plan!.burns[1].seed).toBeUndefined();
    // The table of times says the same of this one as the burn itself does.
    expect(Math.abs(r.options[0].dv / r.dv - 1)).toBeLessThan(0.05);
    // Waiting: later costs more and misses by less.
    expect(r.options.length).toBeGreaterThan(3);
    expect(r.options.at(-1)!.dv).toBeGreaterThan(r.options[0].dv);
    expect(r.options.at(-1)!.within).toBeLessThan(r.options[0].within);

    // The ± it gives is true: of 60 flights with seeds of their own, 95 % pass within it.
    const seeds = seedStream(7);
    let within = 0;
    for (let i = 0; i < 60; i++) {
      const flight = engine!.replayFull({ ...r.plan!, burns: r.plan!.burns.map((b, k) => (k ? { ...b, seed: seeds() } : b)), now: r.plan!.duration }, 'mars-flyby', def, 1);
      const e = flight.result.events.find((x) => x.body === 'mars' && (x.kind === 'periapsis' || x.kind === 'impact' || x.kind === 'atmosphere-entry'))!;
      if (Math.abs(e.altitude - 2000e3) <= r.after!.within) within++;
    }
    expect(within).toBeGreaterThanOrEqual(52);
    expect(within).toBeLessThanOrEqual(60);
  }, 600_000);

  it('lunar flyby: the table of times agrees with the burn, where the Earth bends the approach', async () => {
    const m = missionById('lunar-flyby')!.def as CompleteMission;
    // The second is only 100 km off: it takes a fraction of a m/s, not the few m/s of a two-body first aim (#243).
    for (const [seed, least, most] of [['0123456789abcdef', 1, 6], ['2222222222222222', 0.05, 0.5]] as const) {
      const fired = ignite(designPlan(m), () => seed);
      const now = fired.burns[0].start + fired.burns[0].duration + 12 * 3600;
      const plan = { ...fired, now };
      core.setTracking(planningLevels(plan, { plan, tracking: new Tracker(engine!).at(plan, m.id, m, now) }));
      await core.correction({ type: 'correction', id: 21, plan, missionId: m.id, now, target: { body: 'moon', altitude: 2000e3, theta: null, tArr: null }, at: null, replace: null, nextStop: null });
      const r = take('correction');
      expect(r.dv).toBeGreaterThan(least);
      expect(r.dv).toBeLessThan(most);
      expect(Math.abs(r.options[0].dv / r.dv - 1)).toBeLessThan(0.1);
    }
  }, 120_000);

  it('says no instead of planning a burn for nothing', async () => {
    const { c } = await refined('mars-flyby', 'mars', [date(2028, 9, 1), date(2029, 3, 1)], [date(2029, 5, 1), date(2030, 3, 1)], 2000e3);
    const fired = ignite(c.plan!, () => '0123456789abcdef');
    const now = fired.burns[0].start + fired.burns[0].duration + 10 * DAY;
    // Aimed where the flight goes anyway: on target, and no 0.00 m/s burn.
    const there = (await ask({ ...fired, now }, now)).before!;
    const r = await ask({ ...fired, now }, now, { target: { body: 'mars', altitude: there.altitude, theta: null, tArr: there.t } });
    expect(r.ok).toBe(true);
    expect(r.verdict).toBe('fine');
    expect(r.plan).toBeNull();
    // A burn flown cannot be aimed again, and a pass that never comes cannot be corrected.
    expect((await ask({ ...fired, now }, now, { replace: 0 })).message).toMatch(/already been flown/);
    expect((await ask({ ...fired, now }, now, { target: { body: 'jupiter', altitude: 1e9, theta: null, tArr: null } })).message).toMatch(/nowhere near Jupiter/);
    const before = there.t - fired.epoch;
    expect((await ask({ ...fired, now }, now, { at: before })).message).toMatch(/too late/);
  }, 600_000);

  it('Venus to Mercury as Use this chain flies it: only the burns the design needs, both legs on target as planned', async () => {
    const seq = ['earth', 'venus', 'mercury'];
    core.chain({ type: 'chain', id: 10, seq, times: [date(2029, 12, 25), date(2030, 6, 15), date(2030, 10, 26)], windowDays: null });
    const ch = take('chain');
    const steps = chainLegSteps(seq, ch.times, ch.result, ch.sides);
    if ('error' in steps) throw new Error(steps.error);
    const entry = missionById('venus-to-mercury')!;
    let work: MissionPlan = initialPlan(entry, WORLD_FINGERPRINT);
    const vInf = ch.result.departureVInf;
    const tDep = ch.times[0];
    const l = launchOf(work)!;
    const inc = defaultInclination(geocentricLatitudeDeg(launchSite(l.site)), declinationDeg(vInf));
    const op = launchOpportunities(l.site, vInf, tDep, inc, tDep - 2 * DAY, tDep + DAY).filter((o) => o.allowed && o.t < tDep - 3 * 3600).at(-1)!;
    work = withLaunchRule(entry, withLaunch(work, { ...l, time: op.t, azimuthDeg: op.azimuthDeg }));
    core.departure({ type: 'departure', id: 11, plan: work, departure: 'earth', vInf: [vInf[0], vInf[1], vInf[2]], tDep, tArr: ch.times[1] });
    const dep = take('departure');
    work = { ...dep.plan, duration: Math.min(dep.plan.duration, entry.def!.maxDuration) };
    let burn = dep.index;
    let prev = 0;
    for (const st of steps) {
      if (st.leg > 1) {
        const a = addNode({ ...work, duration: Math.max(work.duration, st.tArr + 2 * DAY - work.epoch) }, { t: correctionTime(prev, st.tArr) - work.epoch, dv: [CORRECTION_GUESS_DV, 0, 0], frame: { kind: 'orbital', body: 'sun' }, engine: 0 });
        work = a.plan;
        burn = a.index;
      }
      const target = { body: st.body, altitude: st.altitude, theta: st.theta, tArr: st.tArr };
      await core.correct({ type: 'correct', id: 12, plan: work, missionId: 'venus-to-mercury', burn, target });
      const c = take('correct');
      expect(c.ok).toBe(true);
      work = { ...c.plan!, duration: Math.min(c.plan!.duration, entry.def!.maxDuration) };
      if (st.leg === 1) {
        const db = work.burns[dep.index];
        const sep = addSeparation(work, db.start + db.duration + DAY);
        if (!('error' in sep)) work = sep.plan;
      }
      expect(c.onTarget).toBe(true);
      prev = c.measured!.t;
    }
    expect(work.burns.length).toBe(2);
    // (Flown with no errors, which no real flight is: mission-pilot.test.ts flies it as a player must.)
    const ev = engine!.replayFull(work, 'venus-to-mercury', entry.def ?? null, 1);
    expect(ev.evaluation?.success).toBe(true);
  }, 900_000);
});
