import { describe, expect, it } from 'vitest';
import { ballisticPeriapsis, chainExtent, chainScene, chainSvg, eccentricity, flybySvg, hohmannTime, legReference, maxTurn, maxTurnPowered, MIN_TOF_DAYS, nextDate, passExtent, semiMajorAxis, steadyExtent, tofRange, turnAngle, verdict } from './flyby-view';
import { periapsisBurn } from '../planning/flyby';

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

  it('chain leg search range: centered on the Hohmann time, flight time kept above the minimum', () => {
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
    expect(tofRange(ref, 60)).toEqual([ref - 60 * 86400, ref + 60 * 86400]);
    // A range wider than the reference: the low end stops at the minimum flight time.
    expect(tofRange(100 * 86400, 365)).toEqual([MIN_TOF_DAYS * 86400, 465 * 86400]);
  });

  it('close-up SVG carries the verdict', () => {
    const f = { body: 'venus', t: 0, vInfIn: [5e3, 0, 0], vInfOut: [0, 5e3, 0], vInfInMag: 5e3, vInfOutMag: 5e3, mismatch: 0, turnAngle: Math.PI / 2, rpBallistic: 1e7, rpPowered: 1e7, periapsisDv: 0, radius: R_VENUS, minRadius: R_VENUS + 250e3, ballisticBelowSurface: false, ballisticBelowMin: false, poweredBelowSurface: false, poweredBelowMin: false } as const;
    const svg = flybySvg({ ...f, vInfIn: [...f.vInfIn], vInfOut: [...f.vInfOut] }, MU_VENUS, 'venus', 'Venus');
    expect(svg).toContain('data-verdict="ok"');
    expect(svg).toContain('polyline');
    expect(svg).not.toContain('NaN');
    // A leg with no solution gives NaN v-infinity: a placeholder, never NaN attributes.
    const bad = flybySvg({ ...f, vInfIn: [NaN, NaN, NaN], vInfOut: [NaN, NaN, NaN], vInfInMag: NaN, vInfOutMag: NaN, turnAngle: NaN, rpPowered: NaN, rpBallistic: NaN, periapsisDv: NaN }, MU_VENUS, 'venus', 'Venus');
    expect(bad).not.toContain('NaN');
    expect(bad).toContain('data-verdict="none"');
  });
});

describe('steady scales', () => {
  it('a drawing keeps its scale until what it shows leaves the step, and does not flip at the edge of one', () => {
    expect(steadyExtent(0.2, 1, 3)).toBe(1);
    expect(steadyExtent(1, 1, 3)).toBe(1);
    expect(steadyExtent(1.01, 1, 3)).toBe(3);
    expect(steadyExtent(10, 1, 3)).toBe(27);
    // Back over the edge: the wider step stays until well inside the smaller one.
    expect(steadyExtent(0.99, 1, 3, 3)).toBe(3);
    expect(steadyExtent(0.84, 1, 3, 3)).toBe(1);
    // From much farther out it goes straight to the step it needs, and it always goes out when it has to.
    expect(steadyExtent(0.5, 1, 3, 27)).toBe(1);
    expect(steadyExtent(5, 1, 3, 3)).toBe(9);
  });

  it('close-up: one scale for every ordinary pass, then steps, then off the picture', () => {
    const min = R_VENUS + 250e3;
    const at = (radii: number, was: number | null = null) => passExtent({ rpPowered: radii * min, minRadius: min }, was);
    const usual = at(1.5);
    for (const r of [0, 0.2, 1, 3, 4.5]) expect(at(r)).toEqual(usual);
    expect(passExtent({ rpPowered: NaN, minRadius: min })).toEqual(usual);
    expect(usual).toMatchObject({ zoom: 1, off: false });
    expect([6, 20, 60, 120].map((r) => at(r).zoom)).toEqual([3, 9, 27, 27]);
    for (const r of [200, Infinity]) expect(at(r)).toEqual({ ...usual, off: true });
    // The periapsis is always inside the picture: right of the planet by less than what is there.
    for (let r = 0.1; r < 120; r *= 1.1) expect((r * min) / at(r).ext).toBeLessThan(1.46);
  });

  it('close-up: the planet is drawn the same size from pass to pass, and without a pass', () => {
    const f = { body: 'venus', t: 0, vInfIn: [5e3, 0, 0] as [number, number, number], vInfOut: [0, 5e3, 0] as [number, number, number], vInfInMag: 5e3, vInfOutMag: 5e3, mismatch: 0, turnAngle: 1, rpBallistic: 1e7, rpPowered: 1e7, periapsisDv: 0, radius: R_VENUS, minRadius: R_VENUS + 250e3, ballisticBelowSurface: false, ballisticBelowMin: false, poweredBelowSurface: false, poweredBelowMin: false };
    const planet = (g: typeof f) => /<circle class="pl-planet"[^>]*>/.exec(flybySvg(g, MU_VENUS, 'venus', 'Venus'))![0];
    const size = planet(f);
    for (const rpPowered of [2e6, 7e6, 2.5e7, 1e12]) expect(planet({ ...f, rpPowered })).toBe(size);
    expect(planet({ ...f, vInfInMag: NaN })).toBe(size);
    // However low or far, the path goes from edge to edge of the picture.
    for (const rpPowered of [0, 2e4, 1e6, 7e6, 2.5e7, 5e8]) {
      const pts = /<polyline points="([^"]*)"/.exec(flybySvg({ ...f, rpPowered }, MU_VENUS, 'venus', 'Venus'))![1].split(' ').map((p) => p.split(',').map(Number));
      for (const [x, y] of [pts[0], pts[pts.length - 1]]) expect(x > 0 && x < 160 && y > 0 && y < 120, String(rpPowered)).toBe(false);
    }
    expect(flybySvg({ ...f, rpPowered: 1e12 }, MU_VENUS, 'venus', 'Venus')).toContain('Off the picture');
    expect(flybySvg({ ...f, rpPowered: 1e8 }, MU_VENUS, 'venus', 'Venus')).toContain('Zoomed out 9×');
    expect(flybySvg(null, MU_VENUS, 'venus', 'Venus')).toContain('data-verdict="none"');
  });

  it('map: curves of a scene are used again for the next one; legs beyond the orbits zoom it out', () => {
    const v = Math.sqrt(MU_SUN / AU);
    const e = [AU, 0, 0, 0, v, 0];
    const at = (f: number) => {
      const result = { legs: [{ from: 'earth', to: 'earth', t0: 0, t1: 1e7, v1: [0, f * v, 0], revs: 0, resonant: null }], flybys: [] } as unknown as Parameters<typeof chainSvg>[0]['result'];
      return { seq: ['earth', 'earth'], names: ['Earth', 'Earth'], times: [0, 1e7], states: [e, e], result, muSun: MU_SUN };
    };
    const memo = new Map();
    const a = chainScene(at(1), memo);
    const b = chainScene(at(1.3), memo);
    expect(b.orbits[0].pts).toBe(a.orbits[0].pts);
    expect(b.legs[0]).not.toBe(a.legs[0]);
    expect(chainScene(at(1.3), memo).legs[0]).toBe(b.legs[0]);
    expect(chainExtent(a) / AU).toBeCloseTo(1.1, 3);
    expect(chainExtent(b)).toBeGreaterThan(chainExtent(a));
    // However wide the map is, the sun is in its middle.
    expect(chainSvg(at(1), { w: 900, h: 240 })).toContain('<circle cx="450.0" cy="120.0"');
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
