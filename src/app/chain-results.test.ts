/** The numbers of a flyby in the Flyby chain tab: the table of the burns and the close-up say the same, and the table adds up. */
import { beforeAll, describe, expect, it } from 'vitest';
import { realEphemeris } from '../../test/helpers/real-world';
import { J2000_BODIES } from '../physics/solar-system';
import { utcToTdb } from '../planning/bodies';
import { evaluateChain, type ChainResult } from '../planning/flyby';
import { burnsTable } from './chain-results';
import { passText } from './chain-views';
import { fmtFlybyChange, fmtFlybyDv } from './numfmt';

const cells = (html: string) => [...html.matchAll(/<tr[^>]*>(.*?)<\/tr>/g)].map(([, tr]) => [...tr.matchAll(/<t[dh][^>]*>(.*?)<\/t[dh]>/g)].map(([, c]) => c.replace(/ ?<br>/g, ' ').replace(/<[^>]*>/g, '')));
const mps = (s: string) => Number(s.replace('−', '-').replace(/[^\d.-]/g, ''));
const MU_VENUS = 3.24859e14;

describe.skipIf(!realEphemeris)('the burns of a chain', () => {
  beforeAll(() => realEphemeris!.ensure(utcToTdb(2026, 7, 1), utcToTdb(2027, 3, 1)), 600_000);
  const chain = (stops: [string, number, number][]) =>
    evaluateChain(realEphemeris!, J2000_BODIES, stops.map(([b]) => b), stops.map(([, month, day]) => utcToTdb(2026, month, day)));

  it('Earth, Venus, Mercury: the burn is the close-up’s, and the column adds up (#278)', () => {
    const r = chain([['earth', 8, 3], ['venus', 10, 19], ['mercury', 12, 22]]);
    const [head, dep, venus, arr, total, ...more] = cells(burnsTable(r, ['Earth', 'Venus', 'Mercury'], 1e5));
    expect(head).toEqual(['Burn', 'Δv', 'v∞', 'v∞ change']);
    const v = (x: number) => (x / 1e3).toFixed(2);
    expect([dep[2], venus[2], arr[2]]).toEqual([`${v(Math.hypot(...r.departureVInf))} km/s`, `${v(r.flybys[0].vInfInMag)} → ${v(r.flybys[0].vInfOutMag)} km/s`, `${v(r.arrivalVInf)} km/s`]);
    const pass = passText(r.flybys[0], MU_VENUS);
    expect(pass.text).toContain(`Feasible with a periapsis burn of ${venus[1]}<`);
    expect(pass.numbers).toContain(`<dd>${venus[1]}</dd>`);
    expect(pass.numbers).toContain(`<dd>${venus[3]}</dd>`);
    expect(mps(venus[1])).toBe(Math.round(r.flybys[0].periapsisDv));
    expect(mps(venus[3])).toBe(Math.round(r.flybys[0].mismatch));
    expect(mps(venus[1])).toBeLessThan(Math.abs(mps(venus[3])));
    expect([dep[3], arr[3], ...total.slice(2)]).toEqual(['', '', '', '']);
    expect(mps(dep[1]) + mps(venus[1]) + mps(arr[1])).toBe(mps(total[1]));
    // One total, and the one the plots, the search and the budget go by.
    expect(more).toEqual([]);
    expect(Math.abs(mps(total[1]) - r.totalDv)).toBeLessThan(1.5);
  });

  it('a capture is a burn of the table, with its orbit; the arrival v∞ stays', () => {
    const at = [utcToTdb(2026, 8, 3), utcToTdb(2026, 10, 19), utcToTdb(2026, 12, 22)];
    const run = (arrivalOrbit?: { kind: 'capture'; altitude: number }) => evaluateChain(realEphemeris!, J2000_BODIES, ['earth', 'venus', 'mercury'], at, { arrivalOrbit });
    const names = ['Earth', 'Venus', 'Mercury'];
    const by = cells(burnsTable(run(), names, 1e5));
    const r = run({ kind: 'capture', altitude: 500e3 });
    const into = cells(burnsTable(r, names, 1e5, '500 km alt'));
    expect([by[3][0], into[3][0]]).toEqual(['Arrive at Mercury (no capture)', 'Capture at Mercury (500 km alt)']);
    expect(into[3][2]).toBe(by[3][2]);
    // From the speed far away to the circular one 500 km over Mercury (GM 22,031.9 km³/s², radius 2,440.53 km).
    const [mu, rp] = [2.20319e13, 2940.53e3];
    expect(Math.abs(mps(into[3][1]) - (Math.sqrt(r.arrivalVInf ** 2 + (2 * mu) / rp) - Math.sqrt(mu / rp)))).toBeLessThan(1);
    expect(mps(into[4][1]) - mps(by[4][1])).toBe(mps(into[3][1]));
  });

  it('a direct leg has v∞ at both ends, one total, and no column for flybys', () => {
    const r = chain([['earth', 8, 3], ['venus', 12, 19]]);
    const t = cells(burnsTable(r, ['Earth', 'Venus'], 1e5));
    expect(t.map((c) => c[2])).toEqual(['v∞', `${(Math.sqrt(r.c3) / 1e3).toFixed(2)} km/s`, `${(r.arrivalVInf / 1e3).toFixed(2)} km/s`, '']);
    expect(t.map((c) => c.length)).toEqual([3, 3, 3, 3]);
    expect(t[1][1]).toBe(t[3][1]);
  });
});

describe('the total', () => {
  const flyby = (periapsisDv: number, mismatch: number) => ({ periapsisDv, mismatch, vInfInMag: 5e3, vInfOutMag: 5e3 + mismatch }) as ChainResult['flybys'][number];
  const r = { c3: 9e6, arrivalVInf: 4e3, departureDv: 3500.4, arrivalDv: 0, totalDv: 3500.4 + 20.4 + 1.1 + 30.4, flybys: [flyby(20.4, 25.4), flyby(1.1, -1.4), flyby(30.4, 40.4)] };
  const names = ['Earth', 'Venus', 'Earth', 'Mars', 'Jupiter'];

  it('is of the burns as shown, so that rounding does not make the column look wrong', () => {
    const t = cells(burnsTable(r, names, 1e5));
    expect(t.slice(2, 5).map((c) => [c[1], c[3]])).toEqual([['20 m/s', '+25 m/s'], ['1.1 m/s', '−1.4 m/s'], ['30 m/s', '+40 m/s']]);
    expect(t[6]).toEqual(['Total', '3,551 m/s', '', '']);
  });

  it('is red over the budget, which the v∞ changes do not count against', () => {
    expect(burnsTable(r, names, 3550)).toContain('<b class="bad">3,551 m/s</b>');
    // (With the v∞ changes in full instead of the burns it would be 3,568.)
    expect(burnsTable(r, names, 3560)).not.toContain('bad');
    expect(burnsTable({ ...r, flybys: [], totalDv: 3500.4 }, names, 3000)).toContain('<b class="bad">3,500 m/s</b>');
  });

  it('is unknown with a leg that has no solution', () => {
    const t = cells(burnsTable({ ...r, c3: NaN, totalDv: NaN, flybys: [{ ...flyby(NaN, NaN), vInfInMag: NaN }] }, ['Earth', 'Venus', 'Mars'], 1e5));
    expect(t.slice(2).map((c) => c[1])).toEqual(['—', '0 m/s', '—']);
    expect(t.slice(1, 4).map((c) => c[2])).toEqual(['—', '—', '4.00 km/s']);
    // One leg of two has a solution: its v∞ is known.
    const half = cells(burnsTable({ ...r, totalDv: NaN, flybys: [{ ...flyby(NaN, NaN), vInfInMag: 5e3 }] }, ['Earth', 'Venus', 'Mars'], 1e5));
    expect(half[2][2]).toBe('5.00 → — km/s');
  });
});

it('a flyby’s Δv is whole, and to 0.1 below 10 m/s', () => {
  expect([0, 0.04, 1.14, 9.94, 9.96, 250.3, 1234.5, NaN].map(fmtFlybyDv)).toEqual(['0.0 m/s', '0.0 m/s', '1.1 m/s', '9.9 m/s', '10 m/s', '250 m/s', '1,235 m/s', '—']);
  expect([312.2, -1.42, -0.01, NaN].map(fmtFlybyChange)).toEqual(['+312 m/s', '−1.4 m/s', '0.0 m/s', '—']);
});
