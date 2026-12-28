/**
 * "Use this chain" with a capture at the last stop, through what the planner worker runs (planner-core.ts): the legs
 * corrected one by one, then the capture burn, and the whole plan flown by the scoring replay. It must end bound to the
 * planet, in the orbit asked for.
 */
import { describe, expect, it } from 'vitest';
import { chainRunner, day } from '../../test/helpers/chain-run';
import { realEphemeris } from '../../test/helpers/real-world';
import { defaultCapture, orbitText, type CaptureOrbit } from './capture-orbit';
import { sandboxSpheres } from './core-ascent';
import { loadTestCore } from './core-test-module';
import { WORLD_FINGERPRINT, type MissionPlan, type Spacecraft } from './mission-layer';
import { SPACECRAFT_PRESETS, initialPlan, missionById } from './missions';
import { BODY_DATA } from './physics';
import type { LegSpec } from './planning-layer';

const engine = await loadTestCore();
const run = engine ? chainRunner(engine) : null!;
const soi = (id: string) => sandboxSpheres()!.find((s) => s.body === id)!.radius;

interface Flight { seq: string[]; times: number[]; legs?: LegSpec[] }
const craft = (id: string) => SPACECRAFT_PRESETS.find((c) => c.id === id)!.craft;

/** The chain's legs as "Use this chain" flies them, up to the last closest approach. */
async function legs({ seq, times, legs: settings }: Flight, periapsis: number, stages: readonly Spacecraft[]) {
  const { f, ch } = await run.fly({ name: '', seq, dates: times, legs: settings, stages });
  expect(f.state, JSON.stringify(f.rows)).toBe('done');
  expect(f.rows.at(-1)!.asked).toBe(periapsis);
  return { ch, work: f.plan, tPeri: f.rows.at(-1)!.pass!.t };
}

const kick = craft('kick-stage');
const probe = craft('probe');
const MARS: Flight = { seq: ['earth', 'mars'], times: [day('2028-12-01'), day('2029-09-20')] };

async function captured(f: { work: MissionPlan; tPeri: number }, body: string, orbit: CaptureOrbit) {
  return run.capture({ type: 'capture', plan: f.work, missionId: 'sandbox', body, tPeri: f.tPeri, ...orbit });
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
      const planned = run.chainOf({ name: '', seq: MARS.seq, dates: MARS.times, capture: o, stages: [] });
      expect(Math.abs(planned.result.arrivalDv / c.dv - 1)).toBeLessThan(0.01);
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
    const f = await legs({ seq: ['earth', 'venus', 'earth'], times: [day('2028-01-17'), day('2028-06-15'), day('2029-10-25')], legs: [{}, { revs: 1 }] }, 500e3, [kick]);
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
