import { describe, expect, it } from 'vitest';
import { heat, HEAT_N, mapAxes, mapFrame, mapScale, passInfo, passMapSvg, passScene, pointed, slowest, type MapBody, type PassMapData } from './pass-map-view';
import type { ChainResult } from './planning-layer';

const MU = 1.32712440018e20;
const AU = 149_597_870_700;
const body = (id: string, a: number, e: number, gm: number): MapBody => ({ id, name: id[0].toUpperCase() + id.slice(1), gm, orbit: { rp: a * (1 - e) * AU, ra: a * (1 + e) * AU } });
const EARTH = body('earth', 1, 0, 3.986e14), VENUS = body('venus', 0.7233, 0, 3.2486e14), MERCURY = body('mercury', 0.3871, 0.2056, 2.2032e13);
const vc = (a: number) => Math.sqrt(MU / (a * AU));
/** Venus on the x axis, passed at v∞ `w` coming in at pump angle `pump`, in its plane; out toward Mercury. */
function chain(w: number, pump: number): PassMapData {
  const v = vc(0.7233);
  const inf = (p: number) => [w * Math.sin(p), w * Math.cos(p), 0];
  const vInfIn = inf(pump), out = inf(2.5);
  const state = [0.7233 * AU, 0, 0, 0, v, 0];
  const result = {
    states: [state, state, [0.3871 * AU, 0, 0, 0, vc(0.3871), 0]],
    legs: [{ v1: [vInfIn[0], v + vInfIn[1], 0] }, { v1: [out[0], v + out[1], 0] }],
    flybys: [{ vInfIn, vInfInMag: w, minRadius: 6301.8e3 }],
    departureVInf: [3e3, 0, 0], arrivalVInf: 9e3,
  } as unknown as ChainResult;
  return { stops: [EARTH, VENUS, MERCURY], result, muSun: MU, stop: 1, goal: MERCURY, ratios: [{ m: 1, n: 1 }, { m: 3, n: 4 }, { m: 2, n: 3 }] };
}

describe('Where next? map', () => {
  const d = chain(8e3, 1.4);
  const s = passScene(d);
  const axes = mapAxes(d.stops, d.goal);
  const f = mapFrame(290, 260);

  it('the legs flown are on the line of the pass between them', () => {
    const p = s.pass!;
    const off = (o: { rp: number; ra: number }) => Math.min(...p.all.map((q) => Math.hypot(q.rp / o.rp - 1, q.ra / o.ra - 1)));
    for (const o of s.legs) expect(off(o!)).toBeLessThan(0.02);
    expect(p.near[0].pump).toBeCloseTo(p.reach[0], 9);
    expect(p.pump).toBeCloseTo(1.4, 9);
    expect(s.others.map((o) => o.id)).toEqual(['earth', 'mercury']);
  });

  it('pointing at a return gives that return; between them the line; away from it nothing', () => {
    const p = s.pass!;
    const { x, y } = mapScale(f, axes);
    for (const m of p.marks) expect(p.marks.some((q) => q.pump === pointed(p, f, axes, x(m.rp) + 2, y(m.ra) - 2))).toBe(true);
    expect(pointed(p, f, axes, x(p.near[0].rp), y(p.near[0].ra))).not.toBeNull();
    expect(pointed(p, f, axes, f.r - 5, f.b - 5)).toBeNull();
    const m = p.marks.find((q) => q.m === 3)!;
    const i = passInfo(p, m.pump, MERCURY.orbit, MU)!;
    expect(i.mark).toBe(m);
    expect(i.period / 86400).toBeCloseTo(0.75 * 224.7, 0);
    expect(i.arrival!.least).toBeGreaterThanOrEqual(slowest(p.all, MERCURY.orbit, MU)!);
  });

  it('the axes and colors depend on the planets alone, and every label is in the picture', () => {
    const e = chain(10e3, 1.9);
    expect(mapAxes(e.stops, e.goal)).toEqual(axes);
    const h = heat(axes, MERCURY.orbit, MU);
    // No color where the orbit stays outside Mercury's.
    expect(h.rgba[4 * (HEAT_N * HEAT_N - 1) + 3]).toBe(0);
    expect(h.lines.length).toBeGreaterThan(3);
    const svg = passMapSvg(s, d, f, axes, h, s.pass!.marks[0].pump, 'x');
    expect(svg).not.toContain('NaN');
    expect([...svg.matchAll(/class="pl-map-leg"/g)]).toHaveLength(2);
    expect([...svg.matchAll(/class="pl-mark"/g)]).toHaveLength(3);
    for (const [, x, y] of svg.matchAll(/<text x="([\d.-]+)" y="([\d.-]+)"/g)) {
      expect(Number(x)).toBeGreaterThanOrEqual(0);
      expect(Number(x)).toBeLessThan(290);
      expect(Number(y)).toBeLessThanOrEqual(260);
    }
  });

  it('a pass next to a leg without a solution has no line', () => {
    const e = chain(8e3, 1.4);
    (e.result.flybys[0] as { vInfInMag: number }).vInfInMag = NaN;
    expect(passScene(e).pass).toBeNull();
    expect(passMapSvg(passScene(e), e, f, axes, heat(axes, MERCURY.orbit, MU), null, 'x')).not.toContain('NaN');
  });
});
