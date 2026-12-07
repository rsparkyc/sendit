/**
 * Ascent model: determinism and behaviour, flown in the Rust core through its
 * wasm export `ascent` (src/app/core-ascent.ts), which the editor's preview
 * calls. The pinned values are what the retired TypeScript model computed.
 * Skipped without the core's module (CI's unit job); core/scripts/test.sh runs it.
 */
import { describe, expect, it } from 'vitest';
import { ASCENT_BODIES, type AscentResult } from '../src/mission/ascent';
import { computeAscent } from '../src/app/core-ascent';
import { loadTestAscent } from '../src/app/core-test-module';
import { planAscent } from '../src/app/mission-layer';
import { BODY_DATA } from '../src/app/physics';
import * as STAGED from '../src/fixtures/staged-replay';
import { Hasher } from '../src/mission/exact-math';
import { launchGeometry, launchSite, launchToParams } from '../src/mission/launch';
import { checkPlanConformance, fixedLaunch, vehicleLaunch, type MissionDefinition } from '../src/mission/objectives';
import { makePlan, type MissionPlan, type Stage } from '../src/mission/plan';
import { vehicleSpec, VEHICLES, withSpacecraft } from '../src/mission/vehicles';

const EARTH = { gm: 3.986004418e14, radius: 6378136.6 };
const SC: Stage = { wetMass: 5000, dryMass: 1500, engines: [{ thrust: 20e3, isp: 320 }] };
const T = 8.5e8;
const core = await loadTestAscent();

function hashAscent(a: AscentResult): string {
  const h = new Hasher();
  if (!a.ok) return h.str(a.reason).f64(a.liftoffTW).hex();
  h.u32(a.upperStage).f64(a.upperPropellant).f64(a.massAtInsertion).f64(a.deltaV).f64(a.kick);
  for (const v of Object.values(a.losses)) h.f64(v);
  for (const s of a.stages) h.f64(s.propellantUsed).f64(s.deltaV).f64(s.time);
  return h.hex();
}

function cases(): AscentResult[] {
  const out: AscentResult[] = [];
  for (const v of VEHICLES) {
    for (const [site, az, alt] of [['cape-canaveral', 90, 200e3], ['vandenberg', 190, 600e3], ['kourou', 45, 300e3]] as const) {
      const sc = v.class === 'small' ? { ...SC, wetMass: 150, dryMass: 100 } : SC;
      out.push(computeAscent(withSpacecraft(v, sc), { ...EARTH, altitudeM: alt }, launchGeometry(launchSite(site), T, az), ASCENT_BODIES.earth));
    }
  }
  return out;
}

const hex = (x: number): string => {
  const d = new DataView(new ArrayBuffer(8));
  d.setFloat64(0, x);
  return d.getUint32(0).toString(16).padStart(8, '0') + d.getUint32(4).toString(16).padStart(8, '0');
};

describe.skipIf(!core)('ascent model (the core)', () => {
  it("the staged fixture's ascent, through the editor's planAscent, is the replay's (src/fixtures/staged-replay.ts ASCENT_HEX)", () => {
    const plan = { ...STAGED.PLAN, format: 2 } as unknown as Parameters<typeof planAscent>[0];
    const a = planAscent(plan, BODY_DATA);
    if (!a || !a.ok) throw new Error(`no ascent: ${JSON.stringify(a)}`);
    expect({ upperPropellant: hex(a.upperPropellant), deltaV: hex(a.deltaV) }).toEqual({ upperPropellant: STAGED.ASCENT_HEX.upperPropellant, deltaV: STAGED.ASCENT_HEX.deltaV });
  });

  it('is bit-reproducible, pinned (changing the model or its constants needs a PHYSICS_MODEL bump)', () => {
    const a = cases().map(hashAscent);
    const b = cases().map(hashAscent);
    expect(b).toEqual(a);
    const all = new Hasher();
    for (const x of a) all.str(x);
    // GOLDEN: regenerate only together with a PHYSICS_MODEL bump.
    expect(all.hex()).toBe(GOLDEN_ASCENT);
  });

  it('charges more for higher and more inclined orbits, less for launching east near the equator', () => {
    const f9 = withSpacecraft(vehicleSpec('falcon-9'), SC);
    const left = (site: string, az: number, alt: number) => {
      const a = computeAscent(f9, { ...EARTH, altitudeM: alt }, launchGeometry(launchSite(site), T, az), ASCENT_BODIES.earth);
      if (!a.ok) throw new Error(a.reason);
      return a.upperPropellant;
    };
    expect(left('cape-canaveral', 90, 200e3)).toBeGreaterThan(left('cape-canaveral', 90, 400e3));
    expect(left('cape-canaveral', 90, 400e3)).toBeGreaterThan(left('cape-canaveral', 90, 1000e3));
    expect(left('cape-canaveral', 90, 200e3)).toBeGreaterThan(left('cape-canaveral', 45, 200e3));
    expect(left('kourou', 90, 200e3)).toBeGreaterThan(left('cape-canaveral', 90, 200e3));
    expect(left('vandenberg', 180, 200e3)).toBeLessThan(left('cape-canaveral', 45, 200e3));
    const a = computeAscent(f9, { ...EARTH, altitudeM: 200e3 }, launchGeometry(launchSite('cape-canaveral'), T, 90), ASCENT_BODIES.earth);
    if (!a.ok) throw new Error(a.reason);
    const L = a.losses;
    console.log('Falcon 9 to 200 km from the Cape, due east:', JSON.stringify({ deltaV: a.deltaV, ...L }));
    // Breakdown adds up to the delivered delta-v within the integration error.
    const sum = L.orbitalSpeed + L.rotation + L.gravity + L.drag + L.steering + L.backPressure + L.circularization;
    expect(Math.abs(sum - a.deltaV)).toBeLessThan(5);
    expect(L.gravity - L.climb).toBeGreaterThan(800);
    expect(L.gravity - L.climb).toBeLessThan(1600);
  });

  it('refuses a vehicle that cannot reach orbit, with a reason', () => {
    const weak = computeAscent([vehicleSpec('electron').stages[0], { wetMass: 100, dryMass: 100, engines: [{ thrust: 1, isp: 1 }] }], { ...EARTH, altitudeM: 200e3 }, { alongTrack: 400, crossTrack: 0 }, ASCENT_BODIES.earth);
    expect(weak.ok).toBe(false);
    if (!weak.ok) expect(weak.reason).toMatch(/cannot reach/);
    const heavy = computeAscent(withSpacecraft(vehicleSpec('falcon-9'), { ...SC, wetMass: 1e6, dryMass: 1e6 }), { ...EARTH, altitudeM: 200e3 }, { alongTrack: 400, crossTrack: 0 }, ASCENT_BODIES.earth);
    expect(heavy.ok).toBe(false);
    if (!heavy.ok) expect(heavy.reason).toMatch(/thrust-to-weight/);
  });

  it('lets the spacecraft finish the ascent when the lower stages fall short (#83)', () => {
    // Falcon 9 from SLC-40, due east to 200 km, with a 30 t spacecraft: the lower stages run dry
    // about 640 m/s short; the spacecraft (T/W 0.68) closes the gap on its own propellant.
    const big: Stage = { wetMass: 30000, dryMass: 12000, engines: [{ thrust: 200e3, isp: 450 }] };
    const stages = withSpacecraft(vehicleSpec('falcon-9'), big);
    const n = stages.length;
    const a = computeAscent(stages, { ...EARTH, altitudeM: 200e3 }, launchGeometry(launchSite('cape-canaveral'), T, 90), ASCENT_BODIES.earth);
    if (!a.ok) throw new Error(a.reason);
    expect(a.upperStage).toBe(n - 1);
    expect(a.stages.length).toBe(n);
    expect(a.stages.slice(0, n - 1).every((s) => s.separated && s.propellantLeft === 0)).toBe(true);
    const sc = a.stages[n - 1];
    expect(sc.separated).toBe(false);
    expect(sc.propellantUsed).toBeGreaterThan(0);
    expect(sc.deltaV).toBeGreaterThan(0);
    expect(a.upperPropellant).toBe(sc.propellantLeft);
    expect(a.massAtInsertion).toBe(12000 + a.upperPropellant);
    // Delta-v left on the spacecraft at insertion.
    const left = 450 * 9.80665 * Math.log(a.massAtInsertion / 12000);
    console.log('spacecraft finishes the ascent:', JSON.stringify({ shareDv: sc.deltaV, left, prop: a.upperPropellant }));
    expect(left).toBeGreaterThan(3300);
    expect(left).toBeLessThan(4044);
    const sum = a.stages.reduce((s, x) => s + x.deltaV, 0);
    expect(Math.abs(sum - a.deltaV)).toBeLessThan(1e-6);
  });

  it('still refuses when the spacecraft runs dry too (#83)', () => {
    const tiny: Stage = { wetMass: 30000, dryMass: 29900, engines: [{ thrust: 200e3, isp: 450 }] };
    const a = computeAscent(withSpacecraft(vehicleSpec('falcon-9'), tiny), { ...EARTH, altitudeM: 200e3 }, launchGeometry(launchSite('cape-canaveral'), T, 90), ASCENT_BODIES.earth);
    expect(a.ok).toBe(false);
    if (!a.ok) expect(a.reason).toMatch(/lower stages run dry \d+ m\/s short of orbital speed, and the spacecraft runs dry too/);
  });

  it('works with no atmosphere (data per body)', () => {
    const a = computeAscent([{ wetMass: 8000, dryMass: 2000, engines: [{ thrust: 45e3, isp: 311 }] }, SC], { gm: 4.9028e12, radius: 1737.4e3, altitudeM: 18e3 }, { alongTrack: 4.6, crossTrack: 0 }, ASCENT_BODIES.moon);
    expect(a.ok).toBe(true);
    if (a.ok) expect(a.losses.drag).toBe(0);
  });
});


const GOLDEN_ASCENT = '6da26c29d9751b7f';
