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
import { exactExp, Hasher } from '../src/mission/exact-math';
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

describe('exact math', () => {
  it('exactExp is accurate and inverts exactLn', () => {
    for (let i = 0; i <= 1000; i++) {
      const x = -700 + 1.4 * i;
      expect(Math.abs(exactExp(x) / Math.exp(x) - 1)).toBeLessThan(1e-15);
    }
    expect(exactExp(0)).toBe(1);
  });
});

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

  it('works with no atmosphere (data per body)', () => {
    const a = computeAscent([{ wetMass: 8000, dryMass: 2000, engines: [{ thrust: 45e3, isp: 311 }] }, SC], { gm: 4.9028e12, radius: 1737.4e3, altitudeM: 18e3 }, { alongTrack: 4.6, crossTrack: 0 }, ASCENT_BODIES.moon);
    expect(a.ok).toBe(true);
    if (a.ok) expect(a.losses.drag).toBe(0);
  });
});


const GOLDEN_ASCENT = '6da26c29d9751b7f';
