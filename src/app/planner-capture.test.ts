/**
 * "Use this chain" with a capture at the last stop, through what the planner worker runs (planner-core.ts): the legs
 * corrected one by one, then the capture burn, and the whole plan flown by the scoring replay. It must end bound to the
 * planet, in the orbit asked for.
 */
import { describe, expect, it } from 'vitest';
import { arrivalOrbit, defaultCapture, orbitText, type CaptureOrbit } from './capture-orbit';
import { chainLegSteps, correctionTime, CORRECTION_GUESS_DV, declinationDeg } from './chain-apply';
import { sandboxSpheres } from './core-ascent';
import { loadTestCore } from './core-test-module';
import { geocentricLatitudeDeg, launchSite, WORLD_FINGERPRINT, type MissionPlan, type Spacecraft } from './mission-layer';
import { SPACECRAFT_PRESETS, initialPlan, launchOf, missionById, withLaunch, withLaunchRule } from './missions';
import { addNode, addSeparation, setStages } from './nodes';
import { BODY_DATA } from './physics';
import { realEphemeris } from '../../test/helpers/real-world';
import type { LegSpec } from './planning-layer';
import { plannerCore } from './planner-core';
import type { FromPlanner } from './protocol';
import { calendarToTdb } from './time';
import { defaultInclination, launchOpportunities } from './transfer';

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
const soi = (id: string) => sandboxSpheres()!.find((s) => s.body === id)!.radius;

interface Flight { seq: string[]; times: number[]; legs?: LegSpec[] }
const craft = (id: string) => SPACECRAFT_PRESETS.find((c) => c.id === id)!.craft;

/** The chain's legs as useChain (planner-ui.ts) flies them, up to the last closest approach. */
async function legs({ seq, times, legs: settings }: Flight, periapsis: number, stages: readonly Spacecraft[]) {
  core.chain({ type: 'chain', id: 1, seq, times, windowDays: null, legs: settings });
  const ch = take('chain');
  const steps = chainLegSteps(seq, ch.times, ch.result, ch.sides, periapsis);
  if ('error' in steps) throw new Error(steps.error);
  const entry = missionById('sandbox')!;
  let work: MissionPlan = setStages(initialPlan(entry, WORLD_FINGERPRINT), stages.length > 1 ? stages.slice(0, -1) : null, stages[stages.length - 1]);
  const v = ch.result.departureVInf;
  const l = launchOf(work)!;
  const inc = defaultInclination(geocentricLatitudeDeg(launchSite(l.site)), declinationDeg(v));
  const op = launchOpportunities(l.site, v, ch.times[0], inc, ch.times[0] - 2 * DAY, ch.times[0] + DAY).filter((o) => o.allowed && o.t < ch.times[0] - 3 * 3600).at(-1)!;
  work = withLaunchRule(entry, withLaunch(work, { ...l, time: op.t, azimuthDeg: op.azimuthDeg }));
  core.departure({ type: 'departure', id: 2, plan: work, departure: seq[0], vInf: [...v], tDep: ch.times[0], tArr: ch.times[1] });
  const dep = take('departure');
  expect(dep.warning).toBeNull();
  work = dep.plan;
  let burn = dep.index;
  let prev = NaN;
  for (const s of steps) {
    if (s.leg > 1) {
      const a = addNode({ ...work, duration: Math.max(work.duration, s.tArr + 2 * DAY - work.epoch) }, { t: correctionTime(prev, s.tArr) - work.epoch, dv: [CORRECTION_GUESS_DV, 0, 0], frame: { kind: 'orbital', body: 'sun' }, engine: 0 });
      work = a.plan;
      burn = a.index;
    }
    await core.correct({ type: 'correct', id: 3, plan: work, missionId: 'sandbox', burn, target: { body: s.body, altitude: s.altitude, theta: s.theta, tArr: s.tArr } });
    const c = take('correct');
    expect(c.onTarget, `leg ${s.leg}: ${c.message}`).toBe(true);
    work = c.plan!;
    prev = c.measured!.t;
    if (s.leg === 1) {
      const sep = addSeparation(work, work.burns[burn].start + work.burns[burn].duration + DAY);
      if (!('error' in sep)) work = sep.plan;
    }
  }
  return { ch, work, tPeri: prev };
}

const kick = craft('kick-stage');
const probe = craft('probe');
const MARS: Flight = { seq: ['earth', 'mars'], times: [date(2028, 12, 1), date(2029, 9, 20)] };

async function captured(f: { work: MissionPlan; tPeri: number }, body: string, orbit: CaptureOrbit) {
  await core.capture({ type: 'capture', id: 4, plan: f.work, missionId: 'sandbox', body, tPeri: f.tPeri, ...orbit });
  return take('capture');
}

/** Energy (J/kg) about a body where a replay of the plan ends, and its distances (km altitude) after the burn. */
function flown(plan: MissionPlan, body: string) {
  const r = engine!.replayFull(plan, 'sandbox', null, 1).result;
  const i = BODY_DATA.findIndex((b) => b.id === body);
  const b = new Float64Array(6);
  ephemeris().bodyState(i, r.finalT, b);
  const y = r.finalState;
  const d = Math.hypot(y[0] - b[0], y[1] - b[1], y[2] - b[2]);
  const v2 = (y[3] - b[3]) ** 2 + (y[4] - b[4]) ** 2 + (y[5] - b[5]) ** 2;
  return { outcome: r.outcome, energy: v2 / 2 - ephemeris().gm[i] / d };
}
const ephemeris = () => realEphemeris!;

describe.skipIf(!engine || !realEphemeris)('capture at the last stop, flown', () => {
  it('Earth to Mars: into a circular orbit and a loose ellipse, with a strong engine and in a burn of an hour and a half', async () => {
    const orbits = [defaultCapture('mars', 'circular', soi('mars')), defaultCapture('mars', 'ellipse', soi('mars'))];
    const strong = await legs(MARS, 500e3, [kick]);
    for (const o of orbits) {
      const c = await captured(strong, 'mars', o);
      console.log(`Mars, asked ${orbitText('mars', o)}: ${c.dv.toFixed(0)} m/s in ${(c.duration / 60).toFixed(1)} min, flown ${orbitText('mars', c.orbit!)}`);
      expect(c.ok, c.message).toBe(true);
      expect(c.orbit!.flown).toBe(true);
      expect(Math.abs(c.orbit!.periapsis - o.periapsis)).toBeLessThan(10e3);
      expect(Math.abs(c.orbit!.apoapsis - o.apoapsis)).toBeLessThan(0.01 * (o.apoapsis + 3396e3));
      // One ordinary burn more, the last; what was there is as it was.
      expect(c.plan!.burns.length).toBe(strong.work.burns.length + 1);
      expect(c.plan!.burns.slice(0, -1)).toEqual(strong.work.burns);
      const f = flown(c.plan!, 'mars');
      expect(f.outcome).toBe('completed');
      expect(f.energy).toBeLessThan(0);
      expect(flown(strong.work, 'mars').energy).toBeGreaterThan(0);
      // The chain's estimate is this burn: an instant one, on the patched conic.
      core.chain({ type: 'chain', id: 1, ...MARS, windowDays: null, arrivalOrbit: arrivalOrbit('mars', o) });
      expect(Math.abs(take('chain').result.arrivalDv / c.dv - 1)).toBeLessThan(0.01);
    }
    const rocket = initialPlan(missionById('venus-to-mercury')!, WORLD_FINGERPRINT).lowerStages!;
    const weak = await legs(MARS, 500e3, [...rocket, probe]);
    const c = await captured(weak, 'mars', orbits[1]);
    expect(c.ok, c.message).toBe(true);
    expect(c.duration).toBeGreaterThan(3600);
    expect(Math.abs(c.orbit!.periapsis - 500e3)).toBeLessThan(10e3);
    // What cannot be done says why, and gives no plan.
    const no = await captured(weak, 'mars', orbits[0]);
    expect([no.ok, no.plan]).toEqual([false, null]);
    expect(no.message).toMatch(/engine is too weak/);
  }, 300_000);

  it('a flyby chain, Earth, Venus, Earth with a revolution: into a loose ellipse; a low circle needs more propellant than there is', async () => {
    const f = await legs({ seq: ['earth', 'venus', 'earth'], times: [date(2028, 1, 17), date(2028, 6, 15), date(2029, 10, 25)], legs: [{}, { revs: 1 }] }, 500e3, [kick]);
    const o = defaultCapture('earth', 'ellipse', soi('earth'));
    const c = await captured(f, 'earth', o);
    console.log(`Earth, asked ${orbitText('earth', o)}: ${c.dv.toFixed(0)} m/s in ${(c.duration / 60).toFixed(1)} min, flown ${orbitText('earth', c.orbit!)}`);
    expect(c.ok, c.message).toBe(true);
    expect(Math.abs(c.orbit!.periapsis - o.periapsis)).toBeLessThan(10e3);
    expect(Math.abs(c.orbit!.apoapsis - o.apoapsis)).toBeLessThan(0.02 * o.apoapsis);
    expect(flown(c.plan!, 'earth').energy).toBeLessThan(0);
    const no = await captured(f, 'earth', defaultCapture('earth', 'circular', soi('earth')));
    expect([no.ok, no.plan]).toEqual([false, null]);
    expect(no.message).toMatch(/^not enough propellant: the capture takes [\d]+ m\/s and the active stage has about [\d]+ m\/s left$/);
  }, 300_000);
});
