/**
 * #172: "Target flyby" on Mercury from a probe node placed a few days after the Venus pass of Venus to Mercury
 * (exact flight, as the issue was found). The node starts as a 5 m/s prograde guess, but the correction it needs
 * is about 125 m/s, nearly all normal and a little retrograde: the corrector's controls (two angles about the
 * guess's direction, duration, start) cannot turn a few m/s by ~90 degrees in a linear step, so its first stage
 * (position at arrival) stalled ~200,000 km off and only a restart, sometimes, rescued it. The planner now seeds
 * a small burn by its delta-v vector first (planner-core.ts seedSmallBurn): every node time converges, in the
 * first stage, without a restart.
 */
import { describe, expect, it } from 'vitest';
import { geocentricLatitudeDeg, launchSite, WORLD_FINGERPRINT, type MissionPlan } from './mission-layer';
import { initialPlan, launchOf, missionById, withLaunch, withLaunchRule } from './missions';
import { addNode, addSeparation, nodesOf } from './nodes';
import { chainLegSteps, declinationDeg } from './chain-apply';
import { loadTestCore } from './core-test-module';
import { plannerCore } from './planner-core';
import type { FromPlanner } from './protocol';
import { calendarToTdb } from './time';
import { defaultInclination, launchOpportunities } from './transfer';

const engine = await loadTestCore();
engine?.setExact(true);
const out: FromPlanner[] = [];
const core = engine ? plannerCore(engine, (m) => out.push(m)) : null!;
const DAY = 86400;
const date = (y: number, mo: number, d: number) => calendarToTdb({ year: y, month: mo, day: d, hour: 0, minute: 0, second: 0 });
const take = <T extends FromPlanner['type']>(type: T) => out.filter((x) => x.type === type).at(-1) as Extract<FromPlanner, { type: T }>;

describe.skipIf(!engine)('target flyby from a small probe node (#172)', () => {
it('Venus to Mercury: Mercury targeted from a probe node at T+170d to T+180d, without restarts', async () => {
  const seq = ['earth', 'venus', 'mercury'];
  core.chain({ type: 'chain', id: 10, seq, times: [date(2029, 12, 28), date(2030, 6, 10), date(2030, 10, 24)], windowDays: 30 });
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
  await core.correct({ type: 'correct', id: 12, plan: dep.plan, missionId: 'venus-to-mercury', burn: dep.index, target: { body: 'venus', altitude: 5800e3, theta: steps[0].theta, tArr: ch.times[1] } });
  const c = take('correct');
  expect(c.ok).toBe(true);
  let p = { ...c.plan!, duration: entry.def!.maxDuration };
  const sep = addSeparation(p, DAY);
  if (!('error' in sep)) p = sep.plan;else console.log(sep.error);
  for (const d of [170, 172, 174, 176, 178, 180]) {
    const a = addNode(p, { t: d * DAY, dv: [5, 0, 0], frame: { kind: 'orbital', body: 'sun' }, engine: 0 });
    await core.correct({ type: 'correct', id: 13, plan: a.plan, missionId: 'venus-to-mercury', burn: a.index, target: { body: 'mercury', altitude: 1000e3, theta: null, tArr: null } });
    const r = take('correct');
    console.log(`T+${d}d: ${r.ok} ${r.message}; dv ${JSON.stringify(r.plan ? nodesOf(r.plan)[a.index].node.dv.map((v) => v.toFixed(2)) : null)}; ${r.stages.map((s) => `${s.label}: ${s.converged ? 'ok' : 'NO'} ${(s.miss / 1e3).toFixed(0)} km`).join('; ')}`);
    expect(r.ok).toBe(true);
    expect(Math.abs(r.measured!.altitude - 1000e3)).toBeLessThan(10e3);
    expect(r.stages.find((s) => s.label === 'Position at arrival')?.converged).toBe(true);
    expect(r.stages.some((s) => /restart/.test(s.label))).toBe(false);
  }
}, 900_000);
});
