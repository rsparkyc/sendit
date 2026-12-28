import { describe, expect, it } from 'vitest';
import { heat, HEAT_N, mapAxes, mapFrame, mapScale, passInfo, passMapSvg, passScene, pointed, slowest, type MapBody, type PassMapData } from './pass-map-view';
import type { ChainResult } from './planning-layer';

const MU = 1.32712440018e20;
const AU = 149_597_870_700;
const body = (id: string, a: number, e: number, gm: number): MapBody => ({ id, name: id[0].toUpperCase() + id.slice(1), gm, orbit: { rp: a * (1 - e) * AU, ra: a * (1 + e) * AU } });
const EARTH = body('earth', 1, 0, 3.986e14), VENUS = body('venus', 0.7233, 0, 3.2486e14), MERCURY = body('mercury', 0.3871, 0.2056, 2.2032e13), MARS = body('mars', 1.5237, 0.0934, 4.2828e13);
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
  return { stops: [EARTH, VENUS, MERCURY], result, muSun: MU, stop: 1, goal: MERCURY, ratios: [{ m: 1, n: 1 }, { m: 3, n: 4 }, { m: 2, n: 3 }], bodies: [MERCURY, VENUS, EARTH, MARS] };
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

  it('shows where else the line goes, also to planets that are not in the chain, with the speeds there', () => {
    const p = s.pass!;
    expect(p.targets.map((t) => t.id)).toEqual(['mercury', 'earth', 'mars']);
    for (const t of p.targets) {
      expect(t.passes).toBe(1);
      expect(t.fastest).toBeGreaterThan(t.w);
      const planet = d.bodies.find((b) => b.id === t.id)!;
      expect(t.w).toBeGreaterThanOrEqual(slowest(p.near, planet.orbit, MU)! - 1);
    }
    const mars = p.targets[2];
    expect(passInfo(p, mars.pump, MERCURY.orbit, MU)!.target).toBe(mars);
    const { x, y } = mapScale(f, axes);
    expect(pointed(p, f, axes, x(mars.rp) - 2, y(mars.ra) - 1)).toBe(mars.pump);
    const h = heat(axes, MERCURY.orbit, MU);
    const idle = passMapSvg(s, d, f, axes, h, null, 'x');
    expect([...idle.matchAll(/class="pl-target"/g)]).toHaveLength(3);
    // The lines of a planet that is not in the chain only while it is pointed at.
    expect(idle).not.toContain('pl-to-line');
    expect(passMapSvg(s, d, f, axes, h, mars.pump, 'x')).toContain('pl-to-line');
  });

  it('leaving the first stop it is the launch: every direction, no returns, and no flyby needed', () => {
    const e = chain(8e3, 1.4);
    const vE = vc(1);
    const start = [AU, 0, 0, 0, vE, 0];
    const w = 3e3;
    const two = { ...e, stops: [EARTH, MARS], stop: 0, goal: MARS, result: { states: [start, start], legs: [{ v1: [0, vE + w, 0] }], flybys: [], departureVInf: [0, w, 0], arrivalVInf: 4e3 } as unknown as ChainResult };
    const p = passScene(two).pass!;
    expect(p.launch).toBe(true);
    expect(p.near).toBe(p.all);
    expect(p.marks).toEqual([]);
    // Venus takes 2.5 km/s and Mars 2.9; Mercury 7.5.
    expect(p.targets.map((t) => [t.id, t.passes])).toEqual([['venus', 1], ['mars', 1]]);
    // The Hohmann transfer reaches Venus at 2.71 km/s: with more speed than that needs, no slower.
    expect(p.targets[0].w / 1e3).toBeGreaterThan(2.7);
    expect(passInfo(p, 0.3, MARS.orbit, MU)!.passes).toBe(1);
    expect(passMapSvg(passScene(two), two, f, mapAxes(two.stops, two.goal), heat(mapAxes(two.stops, two.goal), MARS.orbit, MU), null, 'x')).not.toContain('NaN');
  });

  it('a pass next to a leg without a solution has no line', () => {
    const e = chain(8e3, 1.4);
    (e.result.flybys[0] as { vInfInMag: number }).vInfInMag = NaN;
    expect(passScene(e).pass).toBeNull();
    expect(passMapSvg(passScene(e), e, f, axes, heat(axes, MERCURY.orbit, MU), null, 'x')).not.toContain('NaN');
  });
});
