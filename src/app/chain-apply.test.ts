import { describe, expect, it } from 'vitest';
import { ARRIVAL_ALTITUDE, chainLegSteps, declinationDeg, flybyAltitude } from './chain-apply';
import { DAY } from './time';

const fb = (rpPowered: number, minRadius = 6.1e6, radius = 6.05e6) => ({ rpPowered, minRadius, radius });

/** The rest of a chain's result: legs that arrive at 5 km/s about bodies at rest. */
const some = { legs: Array(3).fill({ v2: [3e3, 4e3, 0] }) as never[], states: Array(4).fill([0, 0, 0, 0, 0, 0]) };

describe('chain-apply', () => {
  it('flyby altitude: powered periapsis, not below the lowest safe altitude', () => {
    expect(flybyAltitude(fb(11.85e6))).toBeCloseTo(5.8e6, 3);
    expect(flybyAltitude(fb(6.0e6))).toBeCloseTo(0.05e6, 3);
    expect(flybyAltitude(fb(NaN))).toBeNull();
  });

  it('legs of Earth → Venus → Mercury: flyby at the chain altitude and side, arrival at the default', () => {
    const t = [0, 170 * DAY, 303 * DAY];
    const s = chainLegSteps(['earth', 'venus', 'mercury'], t, { ...some, ok: true, flybys: [{ ...fb(11.85e6), mismatch: -40, periapsisDv: 12 } as never] }, [155]);
    expect(s).toEqual([
      { leg: 1, from: 'earth', body: 'venus', tArr: t[1], altitude: expect.closeTo(5.8e6, 3), theta: 155, vInf: [3e3, 4e3, 0], burn: 0 },
      { leg: 2, from: 'venus', body: 'mercury', tArr: t[2], altitude: ARRIVAL_ALTITUDE, theta: null, vInf: [3e3, 4e3, 0], burn: -12 },
    ]);
  });

  it('with a capture the last body is passed at its periapsis', () => {
    const s = chainLegSteps(['earth', 'venus', 'mars'], [0, 1, 2], { ...some, ok: true, flybys: [fb(7e6) as never] }, [0], 300e3);
    expect(Array.isArray(s) && s.map((x) => x.altitude)).toEqual([expect.closeTo(0.95e6, 3), 300e3]);
  });

  it('a direct chain is one leg; a failed or inconsistent chain is refused', () => {
    expect(chainLegSteps(['earth', 'mars'], [0, 200 * DAY], { ...some, ok: true, flybys: [] }, [])).toHaveLength(1);
    expect(chainLegSteps(['earth', 'mars'], [0, 200 * DAY], { ...some, ok: false, flybys: [] }, [])).toHaveProperty('error');
    expect(chainLegSteps(['earth', 'venus', 'mars'], [0, 1, 2], { ...some, ok: true, flybys: [] }, [])).toHaveProperty('error');
    expect(chainLegSteps(['earth', 'venus', 'mars'], [0, 1, 2], { ...some, ok: true, flybys: [fb(NaN) as never] }, [0])).toHaveProperty('error');
    expect(chainLegSteps(['earth', 'mars'], [5, 5], { ...some, ok: true, flybys: [] }, [])).toHaveProperty('error');
  });

  it('a non-finite side keeps the side flown', () => {
    const s = chainLegSteps(['earth', 'venus', 'mars'], [0, 1, 2], { ...some, ok: true, flybys: [fb(7e6) as never] }, [NaN]);
    expect(Array.isArray(s) && s[0].theta).toBeNull();
  });

  it('declination of a v-infinity vector', () => {
    expect(declinationDeg([1, 0, 1])).toBeCloseTo(45, 9);
    expect(declinationDeg([0, 0, 0])).toBe(0);
  });
});
