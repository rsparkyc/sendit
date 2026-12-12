import { describe, expect, it } from 'vitest';
import { ballisticPeriapsis, eccentricity, flybySvg, hohmannTime, maxTurn, maxTurnPowered, periapsisBurn, semiMajorAxis, turnAngle, verdict } from './flyby-view';

const MU_VENUS = 3.24859e14;
const R_VENUS = 6051.8e3;
const MU_SUN = 1.32712440018e20;
const AU = 1.495978707e11;

describe('flyby maths', () => {
  it('turn angle between v-infinity vectors', () => {
    expect(turnAngle([1, 0, 0], [0, 1, 0])).toBeCloseTo(Math.PI / 2, 12);
    expect(turnAngle([3, 0, 0], [3, 0, 0])).toBe(0);
    expect(turnAngle([1, 0, 0], [-2, 0, 0])).toBeCloseTo(Math.PI, 12);
  });

  it('ballistic periapsis and maximum turn are inverses', () => {
    const vinf = 5e3;
    for (const rp of [R_VENUS + 300e3, 2 * R_VENUS, 10 * R_VENUS]) {
      const d = maxTurn(vinf, MU_VENUS, rp);
      expect(ballisticPeriapsis(vinf, MU_VENUS, d) / rp).toBeCloseTo(1, 9);
    }
    expect(ballisticPeriapsis(vinf, MU_VENUS, 0)).toBe(Infinity);
    expect(eccentricity(vinf, MU_VENUS, 0)).toBe(1);
  });

  it('a lower periapsis or slower v-infinity turns more', () => {
    expect(maxTurn(5e3, MU_VENUS, R_VENUS)).toBeGreaterThan(maxTurn(5e3, MU_VENUS, 2 * R_VENUS));
    expect(maxTurn(3e3, MU_VENUS, R_VENUS)).toBeGreaterThan(maxTurn(6e3, MU_VENUS, R_VENUS));
  });

  it('powered turn equals the ballistic one when speeds match, and periapsis burn is zero', () => {
    const rp = 1.5 * R_VENUS;
    expect(maxTurnPowered(4e3, 4e3, MU_VENUS, rp)).toBeCloseTo(maxTurn(4e3, MU_VENUS, rp), 12);
    expect(periapsisBurn(4e3, 4e3, MU_VENUS, rp)).toBe(0);
    // Deep in the well a periapsis burn changes v-infinity cheaply (Oberth).
    expect(periapsisBurn(4e3, 4.5e3, MU_VENUS, rp)).toBeLessThan(500);
    expect(periapsisBurn(4e3, 4.5e3, MU_VENUS, rp)).toBeGreaterThan(0);
  });

  it('feasibility verdicts', () => {
    const base = { radius: R_VENUS, minRadius: R_VENUS + 250e3 };
    expect(verdict({ ...base, rpPowered: R_VENUS * 0.5, periapsisDv: 0 })).toBe('surface');
    expect(verdict({ ...base, rpPowered: Infinity, periapsisDv: 0 })).toBe('ok');
    expect(verdict({ ...base, rpPowered: NaN, periapsisDv: 0 })).toBe('surface');
    expect(verdict({ ...base, rpPowered: R_VENUS + 100e3, periapsisDv: 0 })).toBe('low');
    expect(verdict({ ...base, rpPowered: R_VENUS + 1000e3, periapsisDv: 200 })).toBe('powered');
    expect(verdict({ ...base, rpPowered: R_VENUS + 1000e3, periapsisDv: 0.2 })).toBe('ok');
  });

  it('Hohmann time Earth to Mars is about 259 days; vis-viva semi-major axis', () => {
    expect(hohmannTime(AU, 1.524 * AU, MU_SUN) / 86400).toBeCloseTo(259, 0);
    const v = Math.sqrt(MU_SUN / AU);
    expect(semiMajorAxis([AU, 0, 0, 0, v, 0], MU_SUN) / AU).toBeCloseTo(1, 12);
  });

  it('close-up SVG carries the verdict', () => {
    const f = { body: 'venus', t: 0, vInfIn: [5e3, 0, 0], vInfOut: [0, 5e3, 0], vInfInMag: 5e3, vInfOutMag: 5e3, mismatch: 0, turnAngle: Math.PI / 2, rpBallistic: 1e7, rpPowered: 1e7, periapsisDv: 0, radius: R_VENUS, minRadius: R_VENUS + 250e3, ballisticBelowSurface: false, ballisticBelowMin: false, poweredBelowSurface: false, poweredBelowMin: false } as const;
    const svg = flybySvg({ ...f, vInfIn: [...f.vInfIn], vInfOut: [...f.vInfOut] }, MU_VENUS, 'Venus');
    expect(svg).toContain('data-verdict="ok"');
    expect(svg).toContain('polyline');
    expect(svg).not.toContain('NaN');
    // A leg with no solution gives NaN v-infinity: a placeholder, never NaN attributes.
    const bad = flybySvg({ ...f, vInfIn: [NaN, NaN, NaN], vInfOut: [NaN, NaN, NaN], vInfInMag: NaN, vInfOutMag: NaN, turnAngle: NaN, rpPowered: NaN, rpBallistic: NaN, periapsisDv: NaN }, MU_VENUS, 'Venus');
    expect(bad).not.toContain('NaN');
    expect(bad).toContain('data-verdict="none"');
  });
});
