import { beforeAll, describe, expect, it } from 'vitest';
import type { ChebyshevEphemeris } from '../src/physics/chebyshev-ephemeris';
import { realEphemeris } from './helpers/real-world';
import { J2000_BODIES } from '../src/physics/solar-system';
import { tdbToIso, utcToTdb } from '../src/planning/bodies';
import { evaluateChain, flybyBurn, lowPenalty, optimizeChain, periapsisBurn, poweredPeriapsis, type LegSpec } from '../src/planning/flyby';
import { handTotal, periapsisFor } from './helpers/chain-by-hand';

const DAY = 86400;
const DEG = 180 / Math.PI;
let ephem: ChebyshevEphemeris;

// Mariner 10 (NASA NSSDCA 1973-085A): launch 1973-11-03 17:45 UTC, Venus flyby
// 1974-02-05 (closest approach 5768 km altitude), first Mercury encounter
// 1974-03-29 20:47 UTC.
const M10 = ['earth', 'venus', 'mercury'];
const M10_TIMES = [utcToTdb(1973, 11, 3 + 17.75 / 24), utcToTdb(1974, 2, 5 + 17 / 24), utcToTdb(1974, 3, 29 + 20.8 / 24)];

beforeAll(() => {
  if (!realEphemeris) return;
  ephem = realEphemeris;
  ephem.ensure(utcToTdb(1973, 1, 1), 0);
}, 600000);

describe('the burn of a flyby', () => {
  const MU = 3.24859e14; // Venus
  it('periapsis for a turn: as a plain bisection finds it, from grazing turns to nearly straight on', () => {
    let worst = 0;
    for (const mu of [2.2032e13, MU, 1.26686e17]) for (const a of [300, 2e3, 5e3, 13e3, 40e3]) for (const b of [250, 2e3, 5.3e3, 9e3, 40e3]) for (const turn of [1e-5, 1e-3, 0.05, 0.4, 1, 1.7, 2.5, 3, 3.1]) {
      worst = Math.max(worst, Math.abs(poweredPeriapsis(a, b, mu, turn) / periapsisFor(a, b, mu, turn) - 1));
    }
    expect(worst).toBeLessThan(1e-11);
    expect(poweredPeriapsis(5e3, 6e3, MU, 0)).toBe(Infinity);
    expect(poweredPeriapsis(5e3, 6e3, MU, Math.PI)).toBe(0);
  });

  it('a flyby that is too low costs the burn at the lowest safe radius: no jump there, and no bargain below', () => {
    const rMin = 6.2e6;
    const at = (rp: number) => flybyBurn(5e3, 5.4e3, MU, rp, rMin);
    // At the limit: speeds there, from the energy.
    const want = Math.sqrt(5.4e3 ** 2 + (2 * MU) / rMin) - Math.sqrt(5e3 ** 2 + (2 * MU) / rMin);
    for (const rp of [0, 1e3, 3e6, rMin]) expect(at(rp)).toBeCloseTo(want, 9);
    expect(at(rMin * (1 + 1e-9))).toBeCloseTo(want, 4);
    // The formula alone would be cheaper in the planet than above it.
    expect(periapsisBurn(5e3, 5.4e3, MU, 1e4)).toBeLessThan(want / 10);
    // Far out there is no Oberth effect: the whole change.
    expect(at(Infinity)).toBeCloseTo(400, 9);
    expect(at(NaN)).toBeNaN();
    expect(lowPenalty(rMin, rMin)).toBe(0);
    expect(lowPenalty(0.99 * rMin, rMin)).toBeGreaterThan(lowPenalty(0.999 * rMin, rMin));
  });
});

describe.skipIf(!realEphemeris)('flyby chain', () => {
  it('the total is the burns, by hand: the periapsis burns and not the v-infinity changes', () => {
    const powered = evaluateChain(ephem, J2000_BODIES, M10, M10_TIMES);
    const f = powered.flybys[0];
    expect(f.poweredBelowMin).toBe(false);
    expect(powered.totalDv).toBeCloseTo(handTotal(ephem, powered), 6);
    expect(powered.cost).toBe(powered.totalDv);
    expect(f.periapsisDv).toBeLessThan(0.9 * Math.abs(f.mismatch));
    // Too low: the burn at the lowest safe radius, and a penalty in what the search minimizes only.
    const low = evaluateChain(ephem, J2000_BODIES, M10, [M10_TIMES[0], M10_TIMES[0] + 60 * DAY, M10_TIMES[2]]);
    expect(low.flybys[0].poweredBelowMin).toBe(true);
    expect(low.totalDv).toBeCloseTo(handTotal(ephem, low), 6);
    expect(low.cost).toBeGreaterThan(low.totalDv + 5);
    // With a capture its burn is in it too: into 500 by 20,000 km altitude at Mercury (GM 2.2032e13, radius 2,440.53 km).
    const orbit = { kind: 'capture', altitude: 500e3, eccentricity: 19500 / (2 * 2440.53 + 20500) } as const;
    const caught = evaluateChain(ephem, J2000_BODIES, M10, M10_TIMES, { arrivalOrbit: orbit });
    const [rp, ra] = [2940.53e3, 22440.53e3];
    const capture = Math.sqrt(powered.arrivalVInf ** 2 + (2 * 2.2032e13) / rp) - Math.sqrt(2 * 2.2032e13 * (1 / rp - 1 / (rp + ra)));
    expect(caught.arrivalDv).toBeCloseTo(capture, 0);
    expect(caught.totalDv - powered.totalDv).toBeCloseTo(caught.arrivalDv, 6);
  }, 60000);

  it('the cheapest branches of any number of N-revolution legs, as trying every combination finds them', () => {
    const seq = ['earth', 'venus', 'venus', 'venus', 'venus', 'venus', 'venus'];
    const times = [0];
    for (const d of [174, 500, 510, 490, 520, 505]) times.push(times[times.length - 1] + d * DAY);
    const t = times.map((x) => x + utcToTdb(1973, 6, 1));
    const legs = (branch: (i: number) => LegSpec['branch']): LegSpec[] => [{}, ...Array.from({ length: 5 }, (_, i) => ({ revs: 1, branch: branch(i) }))];
    let least = Infinity;
    for (let mask = 0; mask < 32; mask++) least = Math.min(least, evaluateChain(ephem, J2000_BODIES, seq, t, { legs: legs((i) => (mask & (1 << i) ? 'right' : 'left')) }).cost);
    const best = evaluateChain(ephem, J2000_BODIES, seq, t, { legs: legs(() => 'best') });
    expect(best.ok).toBe(true);
    expect(best.cost).toBeCloseTo(least, 6);
  }, 60000);

  it('the date search ends on flybys that can be flown, also right at the limit, or where it used to end inside the planet', () => {
    const run = (seq: string[], start: number, tofs: number[], legs: LegSpec[] = []) => {
      const windows = [{ start: start - 60 * DAY, end: start + 60 * DAY }, ...tofs.map((d) => ({ start: Math.max(30, d - 60) * DAY, end: (d + 60) * DAY }))];
      return optimizeChain(ephem, J2000_BODIES, seq, { windows, tof: true }, { legs }).result;
    };
    const evm = run(M10, utcToTdb(2031, 6, 2), [146, 76]);
    const f = evm.flybys[0];
    // Its best dates pass Venus as low as may be: at the limit or above, not a meter under it.
    expect(f.rpPowered).toBeGreaterThanOrEqual(f.minRadius);
    expect(f.rpPowered).toBeLessThan(1.001 * f.minRadius);
    expect(evm.totalDv).toBeCloseTo(handTotal(ephem, evm), 6);
    // Counting v-infinity changes, this one ended with a flyby at half the lowest safe radius, for all its penalty.
    const long = run(['earth', 'venus', 'venus', 'earth', 'jupiter'], utcToTdb(2031, 6, 2), [146, 427, 146, 998], [{}, { revs: 1 }, {}, {}]);
    for (const x of long.flybys) expect(x.rpPowered / x.minRadius, x.body).toBeGreaterThanOrEqual(1);
  }, 120000);

  it('Mariner 10 Earth-Venus-Mercury at the flown dates is a near-ballistic Venus flyby at roughly the flown altitude', () => {
    const r = evaluateChain(ephem, J2000_BODIES, M10, M10_TIMES);
    const v = r.flybys[0];
    console.log(`Mariner 10: C3 ${(r.c3 / 1e6).toFixed(2)} km2/s2; Venus vinf in ${(v.vInfInMag / 1e3).toFixed(3)} out ${(v.vInfOutMag / 1e3).toFixed(3)} km/s, mismatch ${v.mismatch.toFixed(0)} m/s, turn ${(v.turnAngle * DEG).toFixed(2)} deg, ballistic periapsis alt ${((v.rpBallistic - v.radius) / 1e3).toFixed(0)} km (flown: 5768 km), powered alt ${((v.rpPowered - v.radius) / 1e3).toFixed(0)} km, periapsis dv ${v.periapsisDv.toFixed(0)} m/s`);
    expect(r.ok).toBe(true);
    expect(Math.abs(v.mismatch)).toBeLessThan(300);
    expect(v.ballisticBelowMin).toBe(false);
    // Center-to-center Lambert legs ignore the flyby's own duration; allow a generous band.
    expect(v.rpBallistic - v.radius).toBeGreaterThan(2000e3);
    expect(v.rpBallistic - v.radius).toBeLessThan(12000e3);
  }, 60000);

  it('leg types: short way under 180 deg, long way over; auto is unchanged', () => {
    const auto = evaluateChain(ephem, J2000_BODIES, M10, M10_TIMES);
    const autoAgain = evaluateChain(ephem, J2000_BODIES, M10, M10_TIMES, { legTypes: ['auto', 'auto'] });
    expect(autoAgain.totalDv).toBe(auto.totalDv);
    expect(auto.states.length).toBe(3);
    const short = evaluateChain(ephem, J2000_BODIES, M10, M10_TIMES, { legTypes: ['short', 'short'] });
    const long = evaluateChain(ephem, J2000_BODIES, M10, M10_TIMES, { legTypes: ['long', 'long'] });
    for (const l of short.legs) expect(l.transferAngle).toBeLessThan(Math.PI);
    for (const l of long.legs) expect(l.transferAngle).toBeGreaterThan(Math.PI);
    expect(long.totalDv).not.toBe(short.totalDv);
  }, 60000);

  it('flags a turn that would need a periapsis below the surface', () => {
    // Venus 30 days after launch: hopeless geometry.
    const r = evaluateChain(ephem, J2000_BODIES, M10, [M10_TIMES[0], M10_TIMES[0] + 30 * DAY, M10_TIMES[2]]);
    const v = r.flybys[0];
    expect(v.ballisticBelowSurface || Math.abs(v.mismatch) > 3000).toBe(true);
  });

  it('date search recovers the Mariner 10 dates and is deterministic', () => {
    const windows = M10_TIMES.map((t) => ({ start: t - 30 * DAY, end: t + 30 * DAY }));
    const t0 = performance.now();
    const a = optimizeChain(ephem, J2000_BODIES, M10, { windows, samples: 2000 });
    const ms = performance.now() - t0;
    const b = optimizeChain(ephem, J2000_BODIES, M10, { windows, samples: 2000 });
    expect(b.times).toEqual(a.times);
    const atFlown = evaluateChain(ephem, J2000_BODIES, M10, M10_TIMES);
    console.log(`search: ${a.evaluations} evaluations in ${ms.toFixed(0)} ms; cost ${(a.result.cost / 1e3).toFixed(3)} km/s (at flown dates ${(atFlown.cost / 1e3).toFixed(3)}); dates ${a.times.map((t) => tdbToIso(t).slice(0, 10)).join(', ')}; offsets from flown ${a.times.map((t, i) => ((t - M10_TIMES[i]) / DAY).toFixed(1)).join(', ')} d`);
    expect(a.result.cost).toBeLessThanOrEqual(atFlown.cost + 1);
    // Mariner 10's launch was not minimum-energy, so only expect the same neighborhood.
    for (let i = 0; i < 3; i++) expect(Math.abs(a.times[i] - M10_TIMES[i]) / DAY).toBeLessThan(30);
    expect(Math.abs(a.result.flybys[0].mismatch)).toBeLessThan(100);
  }, 120000);

  it('flight-time search keeps every leg inside its flight-time window', () => {
    const tofs = [M10_TIMES[1] - M10_TIMES[0], M10_TIMES[2] - M10_TIMES[1]];
    const windows = [{ start: M10_TIMES[0] - 20 * DAY, end: M10_TIMES[0] + 20 * DAY }, ...tofs.map((d) => ({ start: d - 15 * DAY, end: d + 15 * DAY }))];
    const a = optimizeChain(ephem, J2000_BODIES, M10, { windows, tof: true, samples: 1500 });
    expect(a.times[0]).toBeGreaterThanOrEqual(windows[0].start);
    expect(a.times[0]).toBeLessThanOrEqual(windows[0].end);
    for (let i = 1; i < 3; i++) {
      const d = a.times[i] - a.times[i - 1];
      expect(d).toBeGreaterThanOrEqual(windows[i].start - 1e-6);
      expect(d).toBeLessThanOrEqual(windows[i].end + 1e-6);
    }
    expect(a.result.cost).toBeLessThanOrEqual(evaluateChain(ephem, J2000_BODIES, M10, M10_TIMES).cost + 1);
  }, 120000);
});
