import { afterEach, describe, expect, it } from 'vitest';
import { lostPeriapsis, periapsisRadius, withChange } from './drag-change';
import { bodyRadius, changeFrom, setDistanceMode } from './units';

const AU = 149_597_870_700;
const earth = (km: number) => ({ body: 'earth', altitude: km * 1000 });

afterEach(() => setDistanceMode('alt'));

describe('the change since the grab', () => {
  it('has a sign, thousands separators and the unit of the labels', () => {
    expect(changeFrom(5712e3, 6197e3, 'earth')).toBe('+485 km');
    expect(changeFrom(6197e3, 5712e3, 'earth')).toBe('−485 km');
    expect(changeFrom(200e3, 35_786e3, 'earth')).toBe('+35,586 km');
    expect(changeFrom(200e3, 200e3, 'earth')).toBe('+0 km');
  });

  it('is the difference of the two numbers shown, in either distance mode', () => {
    for (const mode of ['alt', 'radius'] as const) {
      setDistanceMode(mode);
      const off = mode === 'radius' ? bodyRadius('earth') : 0;
      for (const [a, b] of [[200_400, 201_600], [199_499, 199_501], [-1_500, 900]]) {
        const shown = Math.round((b + off) / 1000) - Math.round((a + off) / 1000);
        expect(changeFrom(a, b, 'earth')).toBe(`+${shown} km`);
      }
    }
  });

  it('is in AU where the label is', () => {
    const r = bodyRadius('sun');
    expect(changeFrom(AU - r, 1.5 * AU - r, 'sun')).toBe('+0.500 AU');
    expect(changeFrom(1.5 * AU - r, AU - r, 'sun')).toBe('−0.500 AU');
  });

  it('is left out when there was no such point, or it was of another body', () => {
    expect(withChange('Apoapsis 6,197 km alt', earth(6197), earth(5712))).toBe('Apoapsis 6,197 km alt\u2002+485 km');
    expect(withChange('Apoapsis 6,197 km alt', earth(6197), undefined)).toBe('Apoapsis 6,197 km alt');
    expect(withChange('Periapsis 90 km alt', { body: 'moon', altitude: 9e4 }, earth(200))).toBe('Periapsis 90 km alt');
  });
});

describe('the periapsis of a flight that ends before it', () => {
  const gm = 3.986004418e14;
  /** State on an orbit of periapsis rp and eccentricity e at true anomaly nu, in a tilted plane. */
  const state = (rp: number, e: number, nu: number) => {
    const p = rp * (1 + e), r = p / (1 + e * Math.cos(nu)), k = Math.sqrt(gm / p);
    const [x, y, vx, vy] = [r * Math.cos(nu), r * Math.sin(nu), -k * Math.sin(nu), k * (e + Math.cos(nu))];
    const c = Math.cos(0.7), s = Math.sin(0.7);
    return [x, c * y, s * y, vx, c * vy, s * vy];
  };
  it('is that of the orbit it was on, closed or not', () => {
    for (const [rp, e] of [[6e6, 0.05], [3e6, 0.6], [6.4e6, 0], [5e6, 1.4]]) expect(periapsisRadius(state(rp, e, -1.1), gm) / rp).toBeCloseTo(1, 9);
  });
  it('is the center for a straight fall', () => {
    expect(periapsisRadius([7e6, 0, 0, -100, 0, 0], gm)).toBe(0);
  });
  it('reads with a real minus sign', () => {
    expect(lostPeriapsis(earth(-1320))).toBe('Periapsis −1,320 km alt');
  });
});
