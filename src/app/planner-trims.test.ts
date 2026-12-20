/**
 * Plans of physics model 3 (every burn's error fixed in advance), where one pass of the planner can be judged
 * as flown; the last test is the game's own case (model 4, #205): nothing to trim until a burn has fired and missed.
 *
 * Correction trims (#171) through what the planner worker runs (planner-core.ts), flown WITH burn execution
 * errors (physics model 3), from a refined departure to Mars. The corrector designs the exact
 * flight, so as flown the departure's error misses Mars; its report says so (onTarget false) instead of
 * claiming success. The trims job then adds midcourse trims solved against the actual flight, and the
 * scoring replay of the trimmed plan passes Mars within the tolerance. The campaign Mars flyby (a probe that
 * trims) completes as flown; the sandbox's 200 kN stage cannot trim that finely, and the report says so.
 */
import { describe, expect, it } from 'vitest';
import { advance, ignite } from './flight';
import { geocentricLatitudeDeg, launchSite, WORLD_FINGERPRINT, type MissionPlan } from './mission-layer';
import { initialPlan, launchOf, missionById, withLaunch, withLaunchRule } from './missions';
import { addNode, addSeparation } from './nodes';
import { chainLegSteps, correctionTime, CORRECTION_GUESS_DV, declinationDeg } from './chain-apply';
import { loadTestCore } from './core-test-module';
import { plannerCore } from './planner-core';
import { porkchopRequest } from './porkchop-view';
import type { FromPlanner } from './protocol';
import { calendarToTdb } from './time';
import { defaultInclination, flownTolerance, launchOpportunities, onTarget, trimTimes } from './transfer';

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

describe('trim times', () => {
  it('early, 75 % and late for a long coast; early and late for a short one', () => {
    const t = trimTimes(0, 200 * DAY);
    expect(t.length).toBe(3);
    expect(t[0]).toBe(10 * DAY);
    expect(t[1]).toBe(150 * DAY);
    expect(t[2]).toBe(198 * DAY);
    const s = trimTimes(0, 3 * DAY);
    expect(s.length).toBe(2);
    expect(s[1]).toBeCloseTo(2.7 * DAY, 6);
    expect(trimTimes(0, 3600)).toEqual([]);
  });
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
async function refined(missionId: string, arrival: string, dep: [number, number], arr: [number, number], altitude: number, model = 3) {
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
  let plan: MissionPlan = { ...initialPlan(entry, WORLD_FINGERPRINT), model };
  const l = launchOf(plan)!;
  const inc = defaultInclination(geocentricLatitudeDeg(launchSite(l.site)), (g.dla[k] * 180) / Math.PI);
  const op = launchOpportunities(l.site, vInf, tDep, inc, tDep - 2 * DAY, tDep).filter((o) => o.allowed && o.t < tDep - 3 * 3600).at(-1)!;
  plan = withLaunchRule(entry, withLaunch(plan, { ...l, time: op.t, azimuthDeg: op.azimuthDeg }));
  core.departure({ type: 'departure', id: 2, plan, departure: 'earth', vInf, tDep, tArr });
  const d = take('departure');
  const target = { body: arrival, altitude, theta: null, tArr };
  await core.correct({ type: 'correct', id: 3, plan: d.plan, missionId, burn: d.index, target });
  const c = take('correct');
  console.log(`${missionId} refine: ${c.message}; predicted ${((c.predicted ?? NaN) / 1e3).toFixed(1)} km; on target as flown: ${c.onTarget}`);
  expect(c.ok).toBe(true);
  // Honest: on target only if the flight as flown is.
  expect(c.onTarget).toBe(onTarget(c.measured, altitude));
  if (model !== 3) return { c, t: null!, def: entry.def ?? null };
  await core.trims({ type: 'trims', id: 4, plan: c.plan!, missionId, after: d.index, target: { ...target, tArr: null } });
  const t = take('trims');
  console.log(`${missionId} trims: ${t.message}\n  ${t.log.join('\n  ')}\n  ${t.trims.map((x) => `#${x.index + 1} ${x.dv.toFixed(2)} m/s`).join(', ')}; ${(t.ms / 1000).toFixed(1)} s`);
  return { c, t, def: entry.def ?? null };
}

describe.skipIf(!engine)('correction trims, flown with execution errors (the Rust core)', () => {
  it('campaign Mars flyby: refine misses as flown and says so; the probe\'s trims complete the mission as flown', async () => {
    const { c, t, def } = await refined('mars-flyby', 'mars', [date(2028, 9, 1), date(2029, 3, 1)], [date(2029, 5, 1), date(2030, 3, 1)], 2000e3);
    expect(c.onTarget).toBe(false);
    expect(t.ok).toBe(true);
    expect(t.separation).not.toBeNull();
    expect(t.trims.length).toBeGreaterThanOrEqual(3);
    expect(t.onTarget).toBe(true);
    expect(Math.abs(t.measured!.altitude - 2000e3)).toBeLessThan(flownTolerance(2000e3));
    const ev = engine!.replayFull(t.plan!, 'mars-flyby', def, 1);
    console.log(`mars-flyby evaluation: ${JSON.stringify(ev.evaluation?.objectives.map((o) => `${o.ok} ${o.detail}`))}`);
    expect(ev.evaluation?.success).toBe(true);
  }, 600_000);

  it('Venus to Mercury as Use this chain flies it, with trims: completes as flown', async () => {
    const seq = ['earth', 'venus', 'mercury'];
    core.chain({ type: 'chain', id: 10, seq, times: [date(2029, 12, 25), date(2030, 6, 15), date(2030, 10, 26)], windowDays: null });
    const ch = take('chain');
    const steps = chainLegSteps(seq, ch.times, ch.result, ch.sides);
    if ('error' in steps) throw new Error(steps.error);
    const entry = missionById('venus-to-mercury')!;
    let work: MissionPlan = { ...initialPlan(entry, WORLD_FINGERPRINT), model: 3 };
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
    let total = 0;
    for (const st of steps) {
      if (st.leg > 1) {
        const a = addNode({ ...work, duration: Math.max(work.duration, st.tArr + 2 * DAY - work.epoch) }, { t: correctionTime(prev, st.tArr) - work.epoch, dv: [CORRECTION_GUESS_DV, 0, 0], frame: { kind: 'orbital', body: 'sun' }, engine: 0 });
        work = a.plan;
        burn = a.index;
      }
      const target = { body: st.body, altitude: st.altitude, theta: st.theta, tArr: st.tArr };
      await core.correct({ type: 'correct', id: 12, plan: work, missionId: 'venus-to-mercury', burn, target });
      const c = take('correct');
      console.log(`leg ${st.leg}: ${c.message} (exact ${((c.predicted ?? NaN) / 1e3).toFixed(1)} km, on target as flown ${c.onTarget})`);
      expect(c.ok).toBe(true);
      work = { ...c.plan!, duration: Math.min(c.plan!.duration, entry.def!.maxDuration) };
      if (st.leg === 1) {
        const db = work.burns[dep.index];
        const sep = addSeparation(work, db.start + db.duration + DAY);
        if (!('error' in sep)) work = sep.plan;
      }
      await core.trims({ type: 'trims', id: 13, plan: work, missionId: 'venus-to-mercury', after: burn, target: { ...target, tArr: null } });
      const t = take('trims');
      console.log(`leg ${st.leg} trims: ${t.message}\n  ${t.log.join('\n  ')}`);
      expect(t.ok).toBe(true);
      expect(t.onTarget).toBe(true);
      total += t.trims.reduce((q, x) => q + x.dv, 0);
      work = { ...t.plan!, duration: Math.min(t.plan!.duration, entry.def!.maxDuration) };
      prev = t.measured!.t;
    }
    const ev = engine!.replayFull(work, 'venus-to-mercury', entry.def ?? null, 1);
    console.log(`venus-to-mercury: trims ${total.toFixed(1)} m/s; ${JSON.stringify(ev.evaluation?.objectives.map((o) => `${o.ok} ${o.detail}`))}`);
    expect(ev.evaluation?.success).toBe(true);
  }, 900_000);

  it('Earth to Mars 2026 in the sandbox (a 200 kN stage): honest about what its trims reach as flown', async () => {
    const { c, t } = await refined('sandbox', 'mars', [date(2026, 9, 1), date(2026, 12, 31)], [date(2027, 6, 1), date(2027, 11, 1)], 500e3);
    expect(c.onTarget).toBe(false);
    expect(t.ok).toBe(true);
    // The big engine's cutoff error (~4 m/s) two days out is hundreds of km; the verdict follows the replay.
    expect(t.onTarget).toBe(onTarget(t.measured, 500e3));
    expect(Math.abs(t.measured!.altitude - 500e3)).toBeLessThan(Math.abs(c.measured!.altitude - 500e3));
  }, 600_000);

  it('model 4: a burn ahead is on target as planned and has nothing to trim; once it has fired and missed, the trims aim the flight again', async () => {
    const { c } = await refined('mars-flyby', 'mars', [date(2028, 9, 1), date(2029, 3, 1)], [date(2029, 5, 1), date(2030, 3, 1)], 2000e3, 4);
    expect(c.onTarget).toBe(true);
    const target = { body: 'mars', altitude: 2000e3, theta: null, tArr: null };
    await core.trims({ type: 'trims', id: 20, plan: c.plan!, missionId: 'mars-flyby', after: 0, target });
    const none = take('trims');
    expect(none.ok).toBe(false);
    expect(none.message).toMatch(/nothing to trim. Fly burn #1/);
    // The clock reaches the burn and it fires; two days later its error is there to correct.
    const at = advance({ plan: c.plan!, now: null }, 1e9, null);
    expect(at.stop).toBe('burn');
    const fired = ignite(c.plan!, () => '0123456789abcdef');
    const now = at.now + 2 * DAY;
    await core.trims({ type: 'trims', id: 21, plan: { ...fired, now }, missionId: 'mars-flyby', after: 0, target });
    const t = take('trims');
    console.log(`model 4 trims after the burn: ${t.message}\n  ${t.log.join('\n  ')}`);
    expect(t.ok).toBe(true);
    expect(t.onTarget).toBe(true);
    // What was flown is untouched, and every trim is ahead of now, not yet flown.
    expect(t.plan!.burns[0]).toEqual(fired.burns[0]);
    for (const b of t.plan!.burns.slice(1)) {
      expect(b.start).toBeGreaterThan(now);
      expect(b.seed).toBeUndefined();
    }
  }, 600_000);
});
