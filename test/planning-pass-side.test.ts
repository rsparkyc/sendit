// Pass side from a flyby chain's required turn (planning/flyby.ts turnSide, #64): the side the
// planner offers as "<body> pass toward <next body>" and the campaign solver flies.
import { describe, expect, it } from 'vitest';
import { J2000_BODIES } from '../src/physics/solar-system';
import { utcToTdb } from '../src/planning/bodies';
import { evaluateChain, turnSide } from '../src/planning/flyby';
import { add, cross, ECLIPTIC_POLE_ICRF, scale, sub, unit } from '../src/planning/kepler';
import { realEphemeris } from './helpers/real-world';

const DEG = 180 / Math.PI;

describe('turnSide', () => {
  // B-plane axes of an incoming asymptote S: T = unit(S x pole), R = S x T (planning/departure.ts bPlane).
  const S = unit(cross(ECLIPTIC_POLE_ICRF, [1, 0.3, -0.2]));
  const T = unit(cross(S, ECLIPTIC_POLE_ICRF));
  const R = cross(S, T);
  const v = 9000;
  /** Outgoing v-infinity after a pass on side theta that turns the path by `turnDeg` (away from B). */
  const turned = (thetaDeg: number, turnDeg: number) => {
    const th = thetaDeg / DEG;
    const a = turnDeg / DEG;
    const B = add(scale(T, Math.cos(th)), scale(R, Math.sin(th)));
    return scale(sub(scale(S, Math.cos(a)), scale(B, Math.sin(a))), v);
  };
  const angDiff = (a: number, b: number) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));

  it.each([0, 45, 90, 155, 180, 270, 359])('recovers a side of %d deg', (theta) => {
    const s = turnSide(scale(S, v), turned(theta, 30));
    expect(angDiff(s, theta)).toBeLessThan(1e-6);
    expect(s).toBeGreaterThanOrEqual(0);
    expect(s).toBeLessThan(360);
  });

  it('does not depend on the turn angle or on a change of speed (powered pass)', () => {
    expect(angDiff(turnSide(scale(S, v), turned(155, 5)), 155)).toBeLessThan(1e-6);
    expect(angDiff(turnSide(scale(S, v), scale(turned(155, 60), 1.1)), 155)).toBeLessThan(1e-6);
  });

  it('no turn gives 0', () => {
    expect(turnSide(scale(S, v), scale(S, 2 * v))).toBe(0);
  });
});

describe.skipIf(!realEphemeris)('Venus to Mercury (mission version 5) chain', () => {
  it('asks for a Venus pass side near 155 deg, between the presets', () => {
    const ephem = realEphemeris!;
    ephem.ensure(utcToTdb(2029, 12, 1), 0);
    const r = evaluateChain(ephem, J2000_BODIES, ['earth', 'venus', 'mercury'], [utcToTdb(2029, 12, 28), utcToTdb(2030, 6, 15), utcToTdb(2030, 10, 24)]);
    const s = turnSide(r.flybys[0].vInfIn, r.flybys[0].vInfOut);
    expect(s).toBeGreaterThan(140);
    expect(s).toBeLessThan(170);
  }, 600000);
});
