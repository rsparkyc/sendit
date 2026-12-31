import { describe, expect, it } from 'vitest';
import { graph, graphSvg, legsOver, mapFrame, mapScale, meets, onMap, passInfo, passMapSvg, passScene, pointed, reachOf, type MapBody, type PassMapData } from './pass-map-view';
import { arrivalLeast, type ChainResult, type Orbit } from './planning-layer';

const MU = 1.32712440018e20;
const AU = 149_597_870_700;
const body = (id: string, a: number, e: number, gm: number): MapBody => ({ id, name: id[0].toUpperCase() + id.slice(1), gm, orbit: { rp: a * (1 - e) * AU, ra: a * (1 + e) * AU } });
const EARTH = body('earth', 1, 0, 3.986e14), VENUS = body('venus', 0.7233, 0, 3.2486e14), MERCURY = body('mercury', 0.3871, 0.2056, 2.2032e13), MARS = body('mars', 1.5237, 0.0934, 4.2828e13);
const OUTER = [body('jupiter', 5.203, 0.048, 1.267e17), body('saturn', 9.54, 0.054, 3.79e16), body('uranus', 19.2, 0.047, 5.79e15), body('neptune', 30.1, 0.009, 6.84e15), body('pluto', 39.5, 0.249, 8.7e11)];
const ALL = [MERCURY, VENUS, EARTH, MARS, ...OUTER];
const slowest = (line: readonly Orbit[], to: Orbit) => Math.min(...line.map((o) => arrivalLeast(o, to, MU)?.least ?? Infinity));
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
  return { stops: [EARTH, VENUS, MERCURY], result, muSun: MU, stop: 1, ratios: [{ m: 1, n: 1 }, { m: 3, n: 4 }, { m: 2, n: 3 }], bodies: [MERCURY, VENUS, EARTH, MARS] };
}

describe('Where next? map', () => {
  const d = chain(8e3, 1.4);
  const s = passScene(d);
  const f = mapFrame(290, 240);
  const g = graph(ALL, MU, f);

  it('the legs flown are on the line of the pass between them', () => {
    const p = s.pass!;
    const off = (o: { rp: number; ra: number }) => Math.min(...p.all.map((q) => Math.hypot(q.rp / o.rp - 1, q.ra / o.ra - 1)));
    for (const o of s.legs) expect(off(o!)).toBeLessThan(0.02);
    expect(p.near[0].pump).toBeCloseTo(p.reach[0], 9);
    expect(p.pump).toBeCloseTo(1.4, 9);
  });

  it('pointing: a return, the crossing of two planets\' lines, the line, any other orbit, or none', () => {
    const p = s.pass!;
    const { x, y } = mapScale(f);
    const at = (o: Orbit, dx = 0, dy = 0) => pointed(p, g, f, x(o.rp) + dx, y(o.ra) + dy);
    for (const m of p.marks) expect(at(m, 2, -2)).toEqual({ pump: expect.any(Number) });
    const clear = g.crosses.find((c) => [...p.marks, ...p.targets].every((m) => Math.hypot(x(m.rp) - x(c.orbit.rp), y(m.ra) - y(c.orbit.ra)) > 14))!;
    expect(at(clear.orbit)).toEqual({ orbit: clear.orbit, ids: clear.ids });
    const [px, py] = [f.l + 20, f.t + 8];
    const free = pointed(p, g, f, px, py) as { orbit: Orbit };
    expect([x(free.orbit.rp), y(free.orbit.ra)].map(Math.round)).toEqual([px, py]);
    // Farthest below closest: no orbit.
    expect(pointed(p, g, f, f.r - 5, f.b - 5)).toBeNull();
    const m = p.marks.find((q) => q.m === 3)!;
    const i = passInfo(p, m.pump, MU)!;
    expect(i.mark).toBe(m);
    expect(i.period / 86400).toBeCloseTo(0.75 * 224.7, 0);
  });

  it('every planet from Mercury to Pluto has its lines and its name, at both sizes, and the inner ones most of the room', () => {
    for (const [w, h] of [[290, 240], [460, 380]]) {
      const q = mapFrame(w, h);
      const { svg, taken } = graphSvg(graph(ALL, MU, q), q, new Set(['earth', 'venus', 'mercury']));
      expect(svg).not.toContain('NaN');
      for (const b of ALL) {
        expect([...svg.matchAll(new RegExp(`pl-planet-line" data-body="${b.id}"`, 'g'))].length).toBeGreaterThan(0);
        expect(svg.includes(`>${b.name}</text>`)).toBe(true);
      }
      // The lines of the three have their v∞ on them.
      expect([...svg.matchAll(/class="lbl pl-level"/g)].length).toBeGreaterThanOrEqual(w > 300 ? 15 : 9);
      for (const [i, a] of taken.entries()) for (const b of taken.slice(i + 1)) expect(a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h).toBe(false);
      const { x } = mapScale(q);
      expect((x(MARS.orbit.ra) - x(MERCURY.orbit.rp)) / (q.r - q.l)).toBeGreaterThan(0.45);
    }
  });

  it('the numbers on the lines make way for the circled numbers of the legs, and only for those', () => {
    let over = 0;
    for (const [w, h] of [[290, 240], [430, 380], [900, 300]]) for (const pump of [0.8, 1.1, 1.4, 1.7, 2]) {
      const q = mapFrame(w, h), lines = graph(ALL, MU, q), strong = new Set(['earth', 'venus', 'mercury']);
      const scene = passScene(chain(8e3, pump));
      const { x, y } = mapScale(q);
      const legs = scene.legs.filter((o) => o && onMap(o)).map((o) => [x(o!.rp), y(o!.ra)]);
      /** Px from the middle of a circle (r 7.5 and its edge) to the nearest text. */
      const gap = (all: { x: number; y: number; w: number; h: number }[]) => Math.min(...all.flatMap((b) => legs.map(([px, py]) => Math.hypot(Math.max(b.x - px, 0, px - b.x - b.w), Math.max(b.y - py, 0, py - b.y - b.h)))));
      const plain = graphSvg(lines, q, strong).taken;
      const keep = legsOver(scene, q, plain);
      if (gap(plain) < 8.25) expect(keep).toHaveLength(legs.length);
      if (!keep.length) continue;
      over++;
      const { svg, taken } = graphSvg(lines, q, strong, keep);
      expect(gap(taken)).toBeGreaterThan(8.25);
      for (const b of ALL) expect(svg.includes(`>${b.name}</text>`)).toBe(true);
    }
    expect(over).toBeGreaterThan(2);
  });

  it('where two lines cross, the orbit meets both planets at the v∞ written on them', () => {
    expect(g.crosses.length).toBeGreaterThan(20);
    for (const c of g.crosses) {
      const met = meets(c.orbit, ALL, MU);
      c.ids.forEach((id, i) => expect(met.find((m) => m.id === id)!.w / 1e3).toBeCloseTo(c.levels[i], 4));
    }
  });

  it('an orbit away from the pass\'s line says which v∞ it needs, one on it how many passes', () => {
    const p = s.pass!;
    const venus = (o: Orbit) => meets(o, ALL, MU).find((m) => m.id === 'venus')!;
    const on = p.near[Math.floor(p.near.length / 2)];
    expect(reachOf(p, venus(on), on, MU).passes).toBe(1);
    const off = g.crosses.find((c) => c.ids.includes('venus') && c.levels[c.ids.indexOf('venus')] === 3)!.orbit;
    expect(reachOf(p, venus(off), off, MU)).toEqual({ need: expect.closeTo(3e3, 0), passes: null });
  });

  it('every label is in the picture, and an orbit chosen has the line of each planet it meets', () => {
    const svg = passMapSvg(s, d, f, { pump: s.pass!.marks[0].pump }, g.crosses[0].orbit, 'x');
    expect(svg).not.toContain('NaN');
    expect([...svg.matchAll(/class="pl-map-leg"/g)]).toHaveLength(2);
    expect([...svg.matchAll(/class="pl-mark"/g)]).toHaveLength(s.pass!.marks.filter(onMap).length);
    expect([...svg.matchAll(/class="pl-like"/g)]).toHaveLength(meets(g.crosses[0].orbit, d.bodies, MU).length);
    for (const [, x, y] of svg.matchAll(/<text x="([\d.-]+)" y="([\d.-]+)"/g)) {
      expect(Number(x)).toBeGreaterThanOrEqual(0);
      expect(Number(x)).toBeLessThan(290);
      expect(Number(y)).toBeLessThanOrEqual(240);
    }
  });

  it('shows where else the line goes, also to planets that are not in the chain, with the speeds there', () => {
    const p = s.pass!;
    expect(p.targets.map((t) => t.id)).toEqual(['mercury', 'earth', 'mars']);
    for (const t of p.targets) {
      expect(t.passes).toBe(1);
      expect(t.fastest).toBeGreaterThan(t.w);
      const planet = d.bodies.find((b) => b.id === t.id)!;
      expect(t.w).toBeGreaterThanOrEqual(slowest(p.near, planet.orbit) - 1);
    }
    const mars = p.targets[2];
    expect(passInfo(p, mars.pump, MU)!.target).toBe(mars);
    const { x, y } = mapScale(f);
    expect(pointed(p, g, f, x(mars.rp) - 2, y(mars.ra) - 1)).toEqual({ pump: mars.pump });
    const idle = passMapSvg(s, d, f, null, null, 'x');
    expect([...idle.matchAll(/class="pl-target"/g)]).toHaveLength(3);
    // The lines of a planet that is not in the chain only while it is pointed at.
    expect(idle).not.toContain('pl-to-line');
    expect(passMapSvg(s, d, f, { pump: mars.pump }, null, 'x')).toContain('pl-to-line');
  });

  it('leaving the first stop it is the launch: every direction, no returns, and no flyby needed', () => {
    const e = chain(8e3, 1.4);
    const vE = vc(1);
    const start = [AU, 0, 0, 0, vE, 0];
    const w = 3e3;
    const two = { ...e, stops: [EARTH, MARS], stop: 0, result: { states: [start, start], legs: [{ v1: [0, vE + w, 0] }], flybys: [], departureVInf: [0, w, 0], arrivalVInf: 4e3 } as unknown as ChainResult };
    const p = passScene(two).pass!;
    expect(p.launch).toBe(true);
    expect(p.near).toBe(p.all);
    expect(p.marks).toEqual([]);
    // Venus takes 2.5 km/s and Mars 2.9; Mercury 7.5.
    expect(p.targets.map((t) => [t.id, t.passes])).toEqual([['venus', 1], ['mars', 1]]);
    // The Hohmann transfer reaches Venus at 2.71 km/s: with more speed than that needs, no slower.
    expect(p.targets[0].w / 1e3).toBeGreaterThan(2.7);
    expect(passInfo(p, 0.3, MU)!.passes).toBe(1);
    expect(passMapSvg(passScene(two), two, f, null, null, 'x')).not.toContain('NaN');
  });

  it('a pass next to a leg without a solution has no line', () => {
    const e = chain(8e3, 1.4);
    (e.result.flybys[0] as { vInfInMag: number }).vInfInMag = NaN;
    expect(passScene(e).pass).toBeNull();
    expect(passMapSvg(passScene(e), e, f, null, null, 'x')).not.toContain('NaN');
  });
});
