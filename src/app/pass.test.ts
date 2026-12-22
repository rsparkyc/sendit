/** How far off a pass can be (pass.ts): the ± shown must be what 95 % of flights keep to. Pure, plus one check against flights. */
import { describe, expect, it } from 'vitest';
import { addCov, aimDistance, aimPoint, bandOdds, BAND_SIGMAS, cross3, makeUp, passAt, passCovariance, passOdds, periapsisRadius, zeroCov, type Pass, type Vec3 } from './pass';

const MU = 4.9e12, R = 1.737e6; // the Moon, about
/** A state on the hyperbola with periapsis rp, excess speed w, at distance r before it (in the xy plane). */
function approach(rp: number, w: number, r: number): { r: Vec3; v: Vec3 } {
  const e = (w * w) / 2, h = Math.sqrt(2 * rp * (e * rp + MU));
  const v = Math.sqrt(2 * (e + MU / r)), vt = h / r, vr = -Math.sqrt(v * v - vt * vt);
  return { r: [r, 0, 0], v: [vr, vt, 0] };
}
const passOf = (rp: number, w: number): Pass => { const s = approach(rp, w, 3e7); return { h: cross3(s.r, s.v), e: (w * w) / 2, t: 0 }; };

describe('pass statistics', () => {
  it('periapsis and aim distance are inverse to each other, and to the state flown', () => {
    const s = approach(3e6, 900, 5e7);
    const p = aimPoint(s.r, s.v, MU);
    expect(p.w).toBeCloseTo(900, 6);
    expect(Math.hypot(p.bt, p.br)).toBeCloseTo(aimDistance(3e6, p, MU), 0);
    expect(periapsisRadius(cross3(s.r, s.v), p.e, MU)).toBeCloseTo(3e6, 0);
    // A return on a long ellipse has an aim point too; a round orbit has none.
    const rp = 3e6, a = 2e8, r = 1.5e8, h = Math.sqrt(MU * a * (1 - (1 - rp / a) ** 2)), v = Math.sqrt(MU * (2 / r - 1 / a));
    const q = aimPoint([r, 0, 0], [-Math.sqrt(v * v - (h / r) ** 2), h / r, 0], MU);
    expect(Math.hypot(q.bt, q.br)).toBeCloseTo(aimDistance(rp, q, MU), 0);
    expect(aimPoint([1e7, 0, 0], [0, Math.sqrt(MU / 1e7), 0], MU).w).toBeNaN();
  });
  it('a narrow spread is the normal 1.96 sigma; a wide one knows the body is in the way', () => {
    const p = passOf(R + 2000e3, 900);
    const hn = Math.hypot(...p.h);
    const c = zeroCov();
    c[2][2] = (0.001 * hn) ** 2;
    const d = (periapsisRadius([0, 0, hn * 1.001], p.e, MU) - periapsisRadius([0, 0, hn * 0.999], p.e, MU)) / 2;
    const tight = passOdds({ ...p, altitude: 2000e3 }, c, MU, R);
    expect(tight.within / d).toBeGreaterThan(1.9);
    expect(tight.within / d).toBeLessThan(2.02);
    expect(tight.hit).toBe(0);
    const wide = passOdds({ ...p, altitude: 2000e3 }, addCov(zeroCov(), c, 400 ** 2), MU, R);
    // (A hit is 0.34 of h down, 0.86 sigma: 19 %, less the few that come round the other side.)
    expect(wide.hit).toBeGreaterThan(0.16);
    expect(wide.hit).toBeLessThan(0.2);
    expect(passOdds({ ...p, altitude: 2000e3 }, zeroCov(), MU, R)).toEqual({ within: 0, hit: 0 });
  });
  it('the band’s flights sit at 3.46 sigma: the ± is the 95 % range, not the largest difference', () => {
    const p = passOf(R + 2000e3, 900);
    const hn = Math.hypot(...p.h);
    const off = 0.002 * hn * BAND_SIGMAS;
    const flights = [1, -1].map((s) => ({ ...p, h: [p.h[0], p.h[1], p.h[2] + s * off] as Vec3 })).map((x) => ({ pass: x, altitude: periapsisRadius(x.h, x.e, MU) - R }));
    expect(Math.sqrt(passCovariance(flights.map((f) => f.pass.h))[2][2])).toBeCloseTo(0.002 * hn, -3);
    const odds = bandOdds(flights, 2000e3, MU, R);
    const largest = Math.max(...flights.map((f) => Math.abs(f.altitude - 2000e3)));
    expect(odds.within / largest).toBeGreaterThan(0.5);
    expect(odds.within / largest).toBeLessThan(0.62);
    // Without a pass (an orbit that only gets lower): from the altitudes.
    const orbit = bandOdds([{ pass: null, altitude: 300e3 }, { pass: null, altitude: 100e3 }], 200e3, MU, R);
    expect(orbit.within).toBeCloseTo((1.96 * 100e3) / BAND_SIGMAS, 3);
    expect(orbit.hit).toBeLessThan(0.001);
  });
  it('finds the pass nearest the time asked for', () => {
    const x = new Float64Array([0, 5, 3, 0, -1, 0, 0, 10, -5, 3, 0, -1, 0, 0, 20, 5, 1, 0, -1, 0, 0, 30, -5, 1, 0, -1, 0, 0]);
    expect(passAt(x, 2, MU)!.t).toBe(0);
    expect(passAt(x, 22, MU)!.t).toBe(20);
    expect(passAt(x.subarray(7, 14), 0, MU)).toBeNull();
  });
  it('a flyby off its aim costs more the farther off it is, nothing on it', () => {
    const s = approach(R + 1000e3, 900, 5e7);
    const p = aimPoint(s.r, s.v, MU);
    const none = [[0, 0], [0, 0]];
    expect(makeUp(p, p, none, MU)).toBeLessThan(1e-6);
    const near = makeUp(p, { bt: p.bt * 1.01, br: p.br * 1.01 }, none, MU), far = makeUp(p, { bt: p.bt * 1.1, br: p.br * 1.1 }, none, MU);
    expect(near).toBeGreaterThan(0.5);
    expect(far).toBeGreaterThan(5 * near);
    expect(makeUp(p, p, [[1e10, 0], [0, 1e10]], MU)).toBeGreaterThan(near);
  });
});
