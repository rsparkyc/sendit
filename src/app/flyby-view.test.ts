import { describe, expect, it } from 'vitest';
import { ballisticPeriapsis, chainSvg, eccentricity, flybySvg, hohmannTime, legReference, maxTurn, maxTurnPowered, MIN_TOF_DAYS, nextDate, periapsisBurn, rippleTimes, semiMajorAxis, tofSlider, turnAngle, verdict } from './flyby-view';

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

  it('chain leg sliders: centred on the Hohmann time, flight time kept above the minimum', () => {
    const circ = (id: string, a: number) => ({ id, name: id, helio: [a, 0, 0, 0, Math.sqrt(MU_SUN / a), 0] });
    const earth = circ('earth', AU);
    const mars = circ('mars', 1.524 * AU);
    const ref = legReference(earth, mars, MU_SUN);
    // Circular orbits at each semi-major axis: t = pi sqrt(a^3 / mu), a = (r1 + r2) / 2, rounded to whole days.
    expect(ref).toBe(Math.round(hohmannTime(AU, 1.524 * AU, MU_SUN) / 86400) * 86400);
    expect(ref / 86400).toBe(259);
    expect(legReference(mars, earth, MU_SUN)).toBe(ref);
    // A return to the same body: one period, at least a year.
    expect(legReference(earth, earth, MU_SUN) / 86400).toBe(365);
    expect(nextDate(1000, earth, mars, MU_SUN)).toBe(1000 + ref);
    // Slider: whole days from the reference, ±60 days.
    expect(tofSlider(ref, 60)).toEqual({ min: -60, max: 60, lo: ref - 60 * 86400, hi: ref + 60 * 86400 });
    // A range wider than the reference: the low end stops at the minimum flight time.
    const s = tofSlider(100 * 86400, 365);
    expect(s.min).toBe(MIN_TOF_DAYS - 100);
    expect(s.lo).toBe(MIN_TOF_DAYS * 86400);
    expect(s.hi).toBe(465 * 86400);
  });

  it('moving a stop moves every later one, so later legs keep their flight times', () => {
    const D = 86400;
    const times = [0, 100 * D, 250 * D, 600 * D];
    const moved = rippleTimes(times, 1, 130 * D);
    expect(moved).toEqual([0, 130 * D, 280 * D, 630 * D]);
    const tof = (ts: number[]) => ts.slice(1).map((t, i) => t - ts[i]);
    expect(tof(moved).slice(1)).toEqual(tof(times).slice(1));
    // The departure moving shifts the whole chain.
    expect(tof(rippleTimes(times, 0, -40 * D))).toEqual(tof(times));
    expect(rippleTimes(times, 0, -40 * D)[3]).toBe(560 * D);
    expect(times).toEqual([0, 100 * D, 250 * D, 600 * D]);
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

describe('chain map with unsolved multi-rev and resonant legs', () => {
  it('draws placeholders, never NaN', () => {
    const nan: [number, number, number] = [NaN, NaN, NaN];
    const e = [AU, 0, 0, 0, 29.78e3, 0];
    const v = [0.72 * AU, 0.1 * AU, 0, -3e3, 35e3, 0];
    const leg = (o: object) => ({ from: 'earth', to: 'earth', t0: 0, t1: 3e7, v1: nan, v2: nan, retrograde: false, transferAngle: NaN, revs: 0, branch: null, resonant: null, ...o });
    const result = {
      ok: false, times: [0, 1e7, 4e7, 7e7], states: [e, v, e, e], departureVInf: nan, c3: NaN, departureDv: NaN, arrivalVInf: NaN, arrivalDv: NaN, totalDv: NaN, cost: Infinity,
      legs: [
        leg({ to: 'venus', revs: 2, branch: 'left', note: 'no 2-revolution solution' }),
        leg({ from: 'venus', revs: 1, branch: 'right' }),
        leg({ note: 'a resonant return needs an incoming leg', resonant: null }),
      ],
      flybys: [],
    } as unknown as Parameters<typeof chainSvg>[0]['result'];
    const svg = chainSvg({ seq: ['earth', 'venus', 'earth', 'earth'], names: ['Earth', 'Venus', 'Earth', 'Earth'], times: result.times, states: result.states, result, muSun: MU_SUN });
    expect(svg).not.toContain('NaN');
    expect(svg).toContain('stroke-dasharray="6 4"');
    // A resonant leg that solved but whose sampled loop is unusable still yields no NaN.
    const half = { ...result, legs: [result.legs[0], result.legs[1], leg({ v1: [NaN, 1, 1], resonant: { ratio: '2:1', vInf: NaN, pump: NaN, crank: NaN, bodyPeriod: NaN, scPeriod: NaN, returnError: NaN } })] };
    expect(chainSvg({ seq: ['earth', 'venus', 'earth', 'earth'], names: ['Earth', 'Venus', 'Earth', 'Earth'], times: result.times, states: result.states, result: half, muSun: MU_SUN })).not.toContain('NaN');
  });
});
