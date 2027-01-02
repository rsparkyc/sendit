import { describe, expect, it } from 'vitest';
import { passLayers } from './pass-map';
import { badgesOver, bodyLine, graph, graphSvg, flownWays, inFrame, laid, mapFrame, mapLimits, mapScale, meets, offText, onMap, orbitSize, overlaySvg, passInfo, passLines, passScene, placeOf, pointed, reachOf, speedsText, spotOf, ticksFor, wayAt, wholeView, zoomOf, type MapBody, type MapPoint, type PassMapData, type Spot } from './pass-map-view';
import { arrivalLeast, legOrbits, legPaths, turning, vInfAt, type ChainResult, type Orbit } from './planning-layer';
import { bodyColor } from './flyby-view';
import { tourLook } from './moon-view';
import { panSpan, zoomSpan, type PlotView } from './plot-zoom';
import { systemView } from './system-view';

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

const WORDS = systemView();
const layers = (d: PassMapData, chosen: Orbit | null = null) => passLayers(passScene(d), d, WORDS, chosen && { orbit: chosen });
const draw = (d: PassMapData, f: ReturnType<typeof mapFrame>, at: Spot | null, chosen: Orbit | null = null) => overlaySvg(layers(d, chosen), { ...WORDS, mu: MU, bodies: [...d.bodies] }, f, at);

describe('Tisserand Graph', () => {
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

  it('the legs as explored lie faintly under the others, joined to those flown, and only of that chain', () => {
    const were = [{ rp: 0.5 * AU, ra: 1.0 * AU }, { rp: 0.25 * AU, ra: 0.9 * AU }];
    const l = passLayers(s, d, WORDS, null, were);
    const faint = l.points.filter((p) => p.faint);
    expect(faint.map((p) => [p.key, p.label, p.orbit])).toEqual([['explored:1', '1', were[0]], ['explored:2', '2', were[1]]]);
    expect(l.ways!.filter((w) => w.planned).map(({ from, to }) => [from, to])).toEqual(were.map((o, i) => [o, s.legs[i]]));
    expect(l.alt).toContain('as explored');
    const svg = overlaySvg(l, { ...WORDS, mu: MU, bodies: [...d.bodies] }, f, null);
    expect(svg.match(/class="pl-map-explored"[^>]* opacity="0.5"/g)).toHaveLength(2);
    expect(svg.match(/class="pl-map-leg"/g)).toHaveLength(2);
    expect(svg.indexOf('pl-map-explored')).toBeLessThan(svg.indexOf('pl-map-leg'));
    // They can be pointed at; where a leg flown is at the same place, that one is meant.
    const { x, y } = mapScale(f);
    expect(pointed(l, g, f, x(were[1].rp), y(were[1].ra))).toEqual(spotOf(faint[1]));
    const same = passLayers(s, d, WORDS, null, s.legs as Orbit[]);
    expect(pointed(same, g, f, x(s.legs[0]!.rp), y(s.legs[0]!.ra))!.key).toBe('leg:1');
    // Of a chain with more or fewer legs, or not explored: none.
    for (const other of [[were[0]], []]) expect(passLayers(s, d, WORDS, null, other).points.some((p) => p.faint)).toBe(false);
  });

  it('pointing: a return, the crossing of two planets\' lines, the line, any other orbit, or none', () => {
    const p = s.pass!;
    const { x, y } = mapScale(f);
    const l = layers(d);
    const at = (o: Orbit, dx = 0, dy = 0) => pointed(l, g, f, x(o.rp) + dx, y(o.ra) + dy);
    for (const m of p.marks) expect(at(m, 2, -2)).toMatchObject({ key: expect.stringMatching(/^(return|body|leg):/) });
    // A diamond and a dot at nearly one place can each be pointed at; of two dots there the first is meant.
    const [dot, other] = [l.points[0], { ...l.points[1], key: 'other', orbit: { ...l.points[0].orbit, rp: l.points[0].orbit.rp * 1.0005 } }];
    const two = (shape: 'dot' | 'diamond') => [dot, other].map(({ orbit: o }) => pointed({ points: [dot, { ...other, shape }] }, g, f, x(o.rp), y(o.ra))!.key);
    expect(two('diamond')).toEqual([dot.key, 'other']);
    expect(two('dot')).toEqual([dot.key, dot.key]);
    // On a point itself it is that point, whatever crosses under it; the leg that arrives has its number to point at.
    // (Venus's 2:3 takes more than one pass, and leg 2 has its number right over it: that is what is seen.)
    const under = l.points.find((q) => q.key === 'return:2:3')!;
    expect(under.hollow).toBe(true);
    expect(at(under.orbit)?.key).toBe('leg:2');
    for (const q of l.points) if (q !== under) expect(at(q.orbit)).toEqual(spotOf(q));
    expect(at(s.legs[0]!)).toEqual({ key: 'leg:1', orbit: { rp: s.legs[0]!.rp, ra: s.legs[0]!.ra } });
    const clear = g.crosses.find((c) => l.points.every(({ orbit: m }) => Math.hypot(x(m.rp) - x(c.orbit.rp), y(m.ra) - y(c.orbit.ra)) > 14))!;
    expect(at(clear.orbit)).toEqual({ orbit: clear.orbit, ids: clear.ids });
    const [px, py] = [f.l + 20, f.t + 8];
    const free = pointed(l, g, f, px, py) as { orbit: Orbit };
    expect([x(free.orbit.rp), y(free.orbit.ra)].map(Math.round)).toEqual([px, py]);
    // Farthest below closest: no orbit.
    expect(pointed(l, g, f, f.r - 5, f.b - 5)).toBeNull();
    const m = p.marks.find((q) => q.m === 3)!;
    const i = passInfo(p, m.pump, MU)!;
    expect(i.mark).toBe(m);
    expect(i.period / 86400).toBeCloseTo(0.75 * 224.7, 0);
  });

  it('where the player is lies under all else, and crossings can be left out', () => {
    const { x, y } = mapScale(f);
    const { points } = layers(d);
    const [dot] = points;
    const here: MapPoint = { key: 'leg:9', orbit: dot.orbit, shape: 'badge', color: '#fff', size: 7.5, cls: 'pl-map-leg', label: '9' };
    const at = (p: MapPoint[]) => pointed({ points: p }, g, f, x(dot.orbit.rp), y(dot.orbit.ra))!.key;
    expect(at([dot, here])).toBe('leg:9');
    expect(at([dot, { ...here, under: true }])).toBe(dot.key);
    expect(at([{ ...here, under: true }])).toBe('leg:9');
    const [c] = g.crosses;
    expect(pointed({ points: [] }, g, f, x(c.orbit.rp), y(c.orbit.ra))!.ids).toBeDefined();
    expect(pointed({ points: [], crosses: false }, g, f, x(c.orbit.rp), y(c.orbit.ra))!.ids).toBeUndefined();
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
      const { points } = layers(chain(8e3, pump));
      const { x, y } = mapScale(q);
      const legs = points.filter((p) => p.key.startsWith('leg:') && onMap(p.orbit)).map(({ orbit: o }) => [x(o.rp), y(o.ra)]);
      /** Px from the middle of a circle (r 7.5 and its edge) to the nearest text. */
      const gap = (all: { x: number; y: number; w: number; h: number }[]) => Math.min(...all.flatMap((b) => legs.map(([px, py]) => Math.hypot(Math.max(b.x - px, 0, px - b.x - b.w), Math.max(b.y - py, 0, py - b.y - b.h)))));
      const plain = graphSvg(lines, q, strong).taken;
      const keep = badgesOver(points, q, plain);
      if (gap(plain) < 8.25) expect(keep).toHaveLength(legs.length);
      if (!keep.length) continue;
      over++;
      const { svg, taken } = graphSvg(lines, q, strong, 'pl-map', keep);
      expect(gap(taken)).toBeGreaterThan(11);
      for (const b of ALL) expect(svg.includes(`>${b.name}</text>`)).toBe(true);
    }
    expect(over).toBeGreaterThan(2);
  });

  it('of points that lie on each other the one seen is meant, not a dead end hidden under it', () => {
    const { x, y, orbit } = mapScale(f);
    const [cx, cy] = [150, 100];
    const point = (key: string, dx: number, dy: number, more: Partial<MapPoint> = {}): MapPoint => ({ key, orbit: orbit(cx + dx, cy + dy)!, shape: 'dot', color: '#fff', size: 7.5, takes: true, cls: key, ...more });
    const dead = (key: string, dx: number, dy: number) => point(key, dx, dy, { size: 3, hollow: true, takes: false });
    const none = { ...g, crosses: [] };
    // (In any order in the list.)
    for (const points of [[point('go', 0, 0), dead('dead', -0.6, -1.1), dead('beside', 9, 0)], [dead('beside', 9, 0), dead('dead', -0.6, -1.1), point('go', 0, 0)]]) {
      const at = (dx: number, dy: number) => pointed({ points }, none, f, cx + dx, cy + dy)?.key;
      // The pointer where WebKit has it, in whole pixels: nearer to the middle of the hidden one.
      for (const [dx, dy] of [[-0.7, -0.8], [-0.6, -1.1], [0.4, 0.3], [-4, -4]]) expect(at(dx, dy)).toBe('go');
      // One that shows can be pointed at; between the two, off both, the one to be had is meant.
      expect(at(9.5, 0)).toBe('beside');
      expect(pointed({ points: [point('go', 0, 0, { size: 3 }), dead('beside', 9, 0)] }, none, f, cx + 4.8, cy)?.key).toBe('go');
      // Drawn in the same order: what is meant is on top.
      const drawn = overlaySvg({ ...layers(d), points }, { ...WORDS, mu: MU, bodies: ALL }, f, null);
      const lies = ['dead', 'beside', 'go'].map((k) => drawn.indexOf(`class="${k}"`));
      expect(Math.min(...lies)).toBeGreaterThan(0);
      expect(Math.max(...lies)).toBe(lies[2]);
    }
    // A hollow dot that shows from under a diamond can be pointed at, one hidden by it cannot.
    const over = (dx: number) => pointed({ points: [point('diamond', 0, 0, { shape: 'diamond', size: 7 }), dead('dead', dx, 0)] }, none, f, cx + dx, cy)?.key;
    expect([over(1), over(5)]).toEqual(['diamond', 'dead']);
    // Of two to be had the one on top wherever it covers the other; where the other shows, that one.
    const two = [point('first', 0, 0, { size: 5 }), point('second', 3, 0, { size: 5 })];
    expect([2.5, 7].map((dx) => pointed({ points: two }, none, f, cx + dx, cy)?.key)).toEqual(['first', 'second']);
    expect(x(two[0].orbit.rp) - cx + y(two[0].orbit.ra) - cy).toBeCloseTo(0, 6);
  });

  it('has names of its own for what is clipped, so that two maps can be on a page', () => {
    const ids = (svg: string) => [...svg.matchAll(/(?:id="|url\(#)([\w-]+)/g)].map((m) => m[1]);
    for (const id of ['a', 'b']) for (const svg of [graphSvg(g, f, new Set(), id).svg, overlaySvg(layers(d), WORDS, f, null, [], id)]) expect(new Set(ids(svg)).size).toBe(1);
    expect(ids(overlaySvg(layers(d), WORDS, f, null, [], 'a'))[0]).not.toBe(ids(overlaySvg(layers(d), WORDS, f, null, [], 'b'))[0]);
  });

  it('says sizes and speeds in as many figures as they are good for, and of four bodies at the most', () => {
    expect(orbitSize(WORDS.look, { rp: 0.387 * AU, ra: 30.07 * AU })).toBe('0.39 × 30.1 AU');
    expect(orbitSize(WORDS.look, { rp: AU, ra: 9.96 * AU }, true)).toBe('1.00 × 10.0');
    const met = ALL.slice(0, 6).map((b, i) => ({ id: b.id, name: b.name, a: 1, w: 1e3 * (i + 1) }));
    expect(speedsText(met, ['saturn', 'mars'], 'planet')).toBe('v∞ Mercury 1.0, Venus 2.0, Mars 4.0, Saturn 6.0 km/s, and 2 more');
    expect(speedsText([], [], 'moon')).toBe('Meets no moon');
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

  /** The lines through an orbit near the left edge, that meets the outer planets faster than they go, at a few sizes of the map; each line's points, px. */
  const through = () => {
    const o = { rp: 0.24 * AU, ra: 30.6 * AU };
    return [[290, 240], [1290, 700], [2400, 1300]].flatMap(([w, h]) => {
      const q = mapFrame(w, h);
      const { x, y } = mapScale(q);
      const svg = overlaySvg({ alt: '', strong: new Set(), points: [], passes: [], chosen: o }, { ...WORDS, mu: MU, bodies: ALL }, q, null);
      const lines = [...svg.matchAll(/class="pl-like" d="M([^"]+)"[^>]* data-body="(\w+)"/g)].map(([, d, id]) => ({ id, pts: d.split('L').map((p) => p.split(',').map(Number)) }));
      expect(lines.map((l) => l.id)).toEqual(['mercury', 'venus', 'earth', 'mars', 'jupiter', 'saturn', 'uranus', 'neptune']);
      const on = ([px, py]: number[]) => px >= q.l && px <= q.r && py >= q.t && py <= q.b;
      return lines.map(({ id, pts }) => ({ at: `${id}, ${w} × ${h}`, pts, on, here: [x(o.rp), y(o.ra)] }));
    });
  };

  it('the lines through the orbit pointed at rise to the right all the way: no orbit that goes around backward is on them', () => {
    for (const { at, pts } of through()) {
      // From the top right down to the left: never back up. (To a tenth of a px, as they are written.)
      for (let i = 1; i < pts.length; i++) {
        expect(pts[i][0], at).toBeLessThanOrEqual(pts[i - 1][0]);
        expect(pts[i][1], at).toBeGreaterThanOrEqual(pts[i - 1][1]);
      }
    }
  });

  it('so do the lines that are always there, about the Sun and in a tour of moons', () => {
    for (const center of ['sun', 'jupiter', 'saturn', 'uranus', 'neptune']) for (const [w, h] of [[290, 240], [1290, 700]]) {
      const v = systemView(center), look = center === 'sun' ? v.look : tourLook(center);
      for (const { id, lines } of graph(v.bodies, v.mu, mapFrame(w, h, look)).planets) for (const { level, pts } of lines) {
        const at = `${center}: ${id}, ${level} km/s`;
        expect(pts.length, at).toBeGreaterThan(10);
        for (let i = 1; i < pts.length; i++) {
          expect(pts[i].rp / pts[i - 1].rp, at).toBeLessThan(1 + 1e-9);
          expect(pts[i].ra / pts[i - 1].ra, at).toBeLessThan(1 + 1e-9);
        }
      }
    }
  });

  it('those lines go through that orbit, smooth at any size, with few points', () => {
    for (const { at, pts, on, here } of through()) {
      expect(pts.length, at).toBeLessThan(300);
      expect(pts.flat().every(Number.isFinite), at).toBe(true);
      const near = Math.min(...pts.slice(1).map((b, i) => {
        const a = pts[i], [dx, dy] = [b[0] - a[0], b[1] - a[1]], t = Math.max(0, Math.min(1, ((here[0] - a[0]) * dx + (here[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
        return Math.hypot(a[0] + t * dx - here[0], a[1] + t * dy - here[1]);
      }));
      expect(near, at).toBeLessThan(0.5);
      // No corner that can be seen: between two pieces of some length the direction changes little.
      for (let i = 2; i < pts.length; i++) {
        const [a, b, c] = [pts[i - 2], pts[i - 1], pts[i]];
        const [u, v] = [[b[0] - a[0], b[1] - a[1]], [c[0] - b[0], c[1] - b[1]]];
        if (!on(b) || Math.hypot(...u) < 4 || Math.hypot(...v) < 4) continue;
        expect(Math.abs(Math.atan2(u[0] * v[1] - u[1] * v[0], u[0] * v[0] + u[1] * v[1])) * 180 / Math.PI, at).toBeLessThan(12);
      }
    }
  });

  it('a body\'s line has only orbits that go around as it does: each is met at that v∞, at any speed', () => {
    for (const a of [0.387, 1, 5.203, 30.1]) for (const k of [0.1, 0.5, 0.99, 1.01, 1.43, 1.7]) {
      const w = k * vc(a);
      const line = bodyLine(a * AU, w, MU, mapFrame(1290, 700));
      expect(line.length).toBeGreaterThan(10);
      for (const o of line) if (o.rp < a * AU * (1 - 1e-9) && o.ra > a * AU * (1 + 1e-9)) expect(vInfAt(o, a * AU, MU)! / w, `${a} AU, ${k}`).toBeCloseTo(1, 4);
    }
    expect(bodyLine(AU, 1.74 * vc(1), MU, f)).toEqual([]);
  });

  it('every label is in the picture, and an orbit chosen has the line of each planet it meets', () => {
    const svg = draw(d, f, spotOf(layers(d).points[0]), g.crosses[0].orbit);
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
    const at = pointed(layers(d), g, f, x(mars.rp) - 2, y(mars.ra) - 1);
    expect(at).toMatchObject({ key: 'body:mars', pump: mars.pump });
    const idle = draw(d, f, null);
    expect([...idle.matchAll(/class="pl-target"/g)]).toHaveLength(3);
    // The lines of a planet that is not in the chain only while it is pointed at.
    expect(idle).not.toContain('pl-to-line');
    expect(draw(d, f, at)).toContain('pl-to-line');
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
    expect(draw(two, f, null)).not.toContain('NaN');
  });

  it('a pass next to a leg without a solution has no line', () => {
    const e = chain(8e3, 1.4);
    (e.result.flybys[0] as { vInfInMag: number }).vInfInMag = NaN;
    expect(passScene(e).pass).toBeNull();
    expect(draw(e, f, null)).not.toContain('NaN');
  });
});

describe('legs off the map, at its edge', () => {
  const look = WORDS.look, { x: [x0, x1], y: [, y1] } = look.axes;
  const f = mapFrame(290, 240), { x, y } = mapScale(f);
  const sys = { ...WORDS, mu: MU, bodies: ALL };
  const leg = (i: number, rp: number, ra: number): MapPoint => ({ key: `leg:${i}`, orbit: { rp, ra }, shape: 'badge', color: '#fff', size: 7.5, label: String(i), edge: true, cls: 'pl-map-leg' });
  const only = (points: MapPoint[], g = f) => laid(points, g).map(({ x: px, y: py, out }) => ({ px, py, out }));
  const LOW = { rp: x0 / 2, ra: 9 * AU }, OUT = { rp: 1.2 * AU, ra: Infinity };

  it('lie left at their farthest, on top at their closest, and in the corner when off both ways', () => {
    const [low] = only([leg(1, LOW.rp, LOW.ra)]), [out] = only([leg(2, OUT.rp, OUT.ra)]), [far] = only([leg(3, 1.2 * AU, 2 * y1)]), [both] = only([leg(4, LOW.rp, Infinity)]);
    expect(low).toEqual({ px: f.l + 14, py: expect.closeTo(y(LOW.ra), 6), out: [-1, 0] });
    expect(out).toEqual({ px: expect.closeTo(x(OUT.rp), 6), py: f.t + 14, out: [0, -1] });
    expect(far).toEqual(out);
    expect(both).toEqual({ px: f.l + 14, py: f.t + 14, out: [-1, -1] });
    // Farther out than the map goes across, at its closest already.
    expect(only([leg(5, 2 * x1, 3 * y1)])).toEqual([{ px: f.r - 14, py: f.t + 14, out: [1, -1] }]);
  });

  it('on the map all is where it was, and only what asks for it lies at the edge', () => {
    const points = [leg(1, 0.7 * AU, AU), leg(2, LOW.rp, LOW.ra)];
    expect(only(points)[0]).toEqual({ px: x(0.7 * AU), py: y(AU), out: null });
    expect(only(points.map((p) => ({ ...p, edge: undefined })))).toHaveLength(1);
  });

  it('many at one place keep apart, off what is on the map, within it, and each can be pointed at', () => {
    for (const [w, h] of [[290, 200], [700, 500]]) {
      const q = mapFrame(w, h), s = mapScale(q);
      const points = [
        { ...leg(0, 1.2 * AU, 0.97 * y1), key: 'body:x', shape: 'diamond' as const, size: 7, edge: undefined },
        ...[1, 2, 3, 4, 5].map((i) => leg(i, (1.2 + i / 1e3) * AU, Infinity)), ...[6, 7, 8].map((i) => leg(i, LOW.rp, LOW.ra)), ...[9, 10, 11].map((i) => leg(i, LOW.rp, Infinity)),
      ];
      const all = laid(points, q);
      expect(all).toHaveLength(points.length);
      expect([all[0].x, all[0].y]).toEqual([s.x(1.2 * AU), s.y(0.97 * y1)]);
      for (const [i, a] of all.entries()) {
        for (const b of all.slice(i + 1)) expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(a.p.size + b.p.size + 2);
        if (i) expect(a.x >= q.l + 14 && a.x <= q.r - 14 && a.y >= q.t + 14 && a.y <= q.b - 14).toBe(true);
        expect(pointed({ points, crosses: false }, graph(ALL, MU, q), q, a.x, a.y)?.key).toBe(a.p.key);
      }
    }
  });

  it('have an arrow that way, and the ring when pointed at, also on the arrow', () => {
    const points = [leg(1, LOW.rp, LOW.ra), leg(2, OUT.rp, OUT.ra), leg(3, 0.7 * AU, AU)];
    const l = { alt: '', strong: new Set<string>(), points, passes: [] };
    const at = pointed(l, graph(ALL, MU, f), f, f.l + 2, y(LOW.ra))!;
    expect(at).toEqual({ key: 'leg:1', orbit: LOW });
    const svg = overlaySvg(l, sys, f, at);
    expect(svg).not.toMatch(/NaN|Infinity/);
    expect([...svg.matchAll(/data-off="([^"]+)"/g)].map((m) => m[1]).sort()).toEqual(['left', 'up']);
    expect(svg.match(/class="pl-off"/g)).toHaveLength(2);
    expect(svg).toMatch(new RegExp(`class="pl-here" cx="${(f.l + 14).toFixed(1)}" cy="${y(LOW.ra).toFixed(1)}"`));
    expect(overlaySvg(l, sys, f, spotOf(points[1]))).not.toMatch(/NaN|Infinity/);
  });

  it('zoomed in they are at the edge of the whole map, in view only where that is', () => {
    const limits = mapLimits(look), all = wholeView(look), points = [leg(1, LOW.rp, LOW.ra)];
    const zoom = (px: number, py: number) => mapFrame(290, 240, look, { x: zoomSpan(all.x, px, 0.3, limits.x), y: zoomSpan(all.y, py, 0.3, limits.y) });
    const p = placeOf({ rp: x0, ra: LOW.ra });
    expect(only(points, zoom(p.x, p.y))).toEqual([{ px: f.l + 14, py: expect.any(Number), out: [-1, 0] }]);
    expect(only(points, zoom(all.x[1], p.y))).toEqual([]);
    expect(only(points, zoom(p.x, all.y[0]))).toEqual([]);
  });

  it('say why, in any system', () => {
    const text = (rp: number, ra: number, l = look) => offText({ rp, ra }, l);
    expect(text(AU, 2 * AU)).toBe('');
    expect(text(LOW.rp, LOW.ra)).toBe('Off the map: closer to the Sun than it goes');
    expect(text(AU, 2 * y1)).toBe('Off the map: farther from the Sun than it goes');
    expect(text(LOW.rp, 2 * y1)).toBe('Off the map: closer in and farther out than it goes');
    expect(text(AU, Infinity)).toBe('Off the map: it leaves the Sun’s pull');
    expect(text(LOW.rp, Infinity)).toBe('Off the map: closer in, and it leaves the Sun’s pull');
    const jupiter = systemView('jupiter').look;
    expect(text(jupiter.axes.x[0], Infinity, jupiter)).toBe('Off the map: it leaves Jupiter’s pull');
  });
});

describe('the passes between the legs', () => {
  const f = mapFrame(460, 380), { x, y } = mapScale(f);
  const at = { r: [0.7233 * AU, 0, 0], v: [0, vc(0.7233), 0] };
  const d = chain(8e3, 1.4);
  /** A pass that leaves with this v∞. */
  const leaving = (out: number[]) => {
    (d.result.flybys[0] as unknown as { vInfOut: number[] }).vInfOut = out;
    (d.result.legs[1] as unknown as { v1: number[] }).v1 = [out[0], at.v[1] + out[1], out[2]];
    return layers(d);
  };
  const IN = d.result.flybys[0].vInfIn as unknown as number[];

  it('go along the curve of that v∞ from one leg to the next, a burn included, in few points', () => {
    for (const w of [8e3, 8.4e3]) {
      const l = leaving([w * Math.sin(2.5), w * Math.cos(2.5), 0]), [way] = l.ways!, legs = passScene(d).legs;
      expect([way.from, way.to, way.color]).toEqual([legs[0], legs[1], bodyColor('venus')]);
      expect(way.by!.length).toBeLessThan(100);
      for (const o of way.by!) expect(Math.abs(vInfAt(o, 0.7233 * AU, MU)! - (8e3 + w) / 2)).toBeLessThan((w - 8e3) / 2 + 1);
      const [{ line }] = flownWays(l, f);
      expect(line[0]).toEqual([x(legs[0]!.rp), y(legs[0]!.ra)].map((v) => expect.closeTo(v, 3)));
      expect(line.at(-1)).toEqual([x(legs[1]!.rp), y(legs[1]!.ra)].map((v) => expect.closeTo(v, 3)));
      for (let i = 1; i < line.length; i++) expect(Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1])).toBeLessThan(20);
      const svg = overlaySvg(l, WORDS, f, null);
      expect(svg).toMatch(new RegExp(`class="pl-way" d="[^"]+" fill="none" stroke="${bodyColor('venus')}" stroke-width="1.5"`));
      expect(svg.match(/class="pl-way-head"/g)).toHaveLength(1);
      // It can be found, but takes the pointer from nothing.
      const [px, py] = line[32];
      expect(wayAt(flownWays(l, f), px, py + 1)).toBe(way);
      expect(wayAt(flownWays(l, f), px, py + 30)).toBeNull();
      const g = graph(ALL, MU, f), without = { ...l, ways: [] };
      for (const q of l.points) expect(pointed(l, g, f, x(q.orbit.rp), y(q.orbit.ra))).toEqual(pointed(without, g, f, x(q.orbit.rp), y(q.orbit.ra)));
    }
  });

  it('to a leg that escapes, or comes closer than the map goes, lead to its mark at the edge', () => {
    for (const [out, side] of [[[0, 16e3, 0], 'up'], [[0, -26e3, 0], 'left']] as const) {
      const l = leaving([...out]), [{ line }] = flownWays(l, f), mark = laid(l.points, f).find((q) => q.p.key === 'leg:2')!;
      expect(mark.out, side).toEqual(side === 'up' ? [0, -1] : [-1, 0]);
      expect(line.at(-1)).toEqual([mark.x, mark.y]);
      for (const [px, py] of line) expect(side === 'up' ? py >= f.t + 13.9 : px >= f.l + 13.9, side).toBe(true);
      expect(overlaySvg(l, WORDS, f, null)).not.toMatch(/NaN|Infinity/);
      expect(legOrbits(d.result, MU)[1] === null).toBe(side === 'up');
      expect(legPaths(d.result, MU)[1]!.ra === Infinity).toBe(side === 'up');
    }
  });

  it('a path that escapes has the closest distance it really has; without speeds there is no curve, and the way is straight', () => {
    // From 1 AU straight across at √3 times the speed of a circle: eccentricity 2, closest here.
    expect(legPaths({ legs: [{ v1: [0, Math.sqrt(3) * vc(1), 0] }], states: [[AU, 0, 0]] } as unknown as ChainResult, MU)[0]).toEqual({ rp: expect.closeTo(AU, -1), ra: Infinity });
    expect(turning(at, [NaN, 0, 0], IN, MU)).toEqual([]);
    expect(turning(at, IN, IN.map((v) => -v), MU)).toEqual([]);
    const l = leaving([8e3 * Math.sin(2.5), 8e3 * Math.cos(2.5), 0]);
    expect(flownWays({ ...l, ways: l.ways!.map((w) => ({ ...w, by: [] })) }, f)[0].line).toHaveLength(2);
  });
});

describe('the map of orbits zoomed', () => {
  const look = systemView().look;
  const all = wholeView(look), limits = mapLimits(look);
  /** Zoomed `k` times about an orbit, which stays where it is. */
  const about = (o: Orbit, k: number, v: PlotView = all): PlotView => {
    const p = placeOf(o);
    return { x: zoomSpan(v.x, p.x, 1 / k, limits.x), y: zoomSpan(v.y, p.y, 1 / k, limits.y) };
  };
  const at = (view: PlotView, w = 700, h = 500) => mapFrame(w, h, look, view);
  /** By Venus and Earth, and far out by Jupiter and Saturn. */
  const RETURN = { rp: 0.6 * AU, ra: 1.1 * AU }, FAR = { rp: 4.8 * AU, ra: 9.8 * AU };

  it('a place and its orbit go both ways, and what is zoomed about stays where it is', () => {
    for (const o of [RETURN, FAR]) for (const k of [1, 3, 12, 40]) {
      const [f, was] = [at(about(o, k)), at(all)];
      const [now, before] = [mapScale(f), mapScale(was)];
      expect(now.x(o.rp)).toBeCloseTo(before.x(o.rp), 6);
      expect(now.y(o.ra)).toBeCloseTo(before.y(o.ra), 6);
      for (const [px, py] of [[f.l + 3, f.t + 5], [300, 200]]) {
        const q = now.orbit(px, py);
        if (q) expect([now.x(q.rp), now.y(q.ra)].map((v) => Math.round(v * 1e6) / 1e6)).toEqual([px, py]);
      }
    }
  });

  it('goes no farther out than the whole map and no closer than 40 times, and a move stops at its edge', () => {
    expect(about(RETURN, 1e-3)).toEqual(all);
    expect(zoomOf({ look, view: about(RETURN, 1e6) })).toBeCloseTo(40, 6);
    const near = about(RETURN, 5);
    expect(panSpan(near.x, -1, limits.x)[0]).toBeCloseTo(all.x[0], 15);
    expect(panSpan(near.y, 1, limits.y)[1]).toBeCloseTo(all.y[1], 15);
    // What is on the map at all is not what is in view.
    expect(onMap(FAR)).toBe(true);
    expect(inFrame(FAR, at(near))).toBe(false);
    expect(inFrame(RETURN, at(near))).toBe(true);
  });

  it('has marks on both axes wherever it is zoomed to, in round steps, each with its number', () => {
    expect(ticksFor(at(all), 'x')).toBe(look.ticks);
    for (const o of [RETURN, FAR]) for (const k of [2, 5, 12, 25, 40]) for (const axis of ['x', 'y'] as const) {
      const f = at(about(o, k));
      const [lo, hi] = f.view[axis].map((s) => 1 / s ** 2 / look.unit.size);
      const seen = ticksFor(f, axis).filter((v) => v >= lo * (1 - 1e-9) && v <= hi * (1 + 1e-9));
      expect(seen.length, `${axis}, ${k} times`).toBeGreaterThanOrEqual(3);
      expect(seen.length, `${axis}, ${k} times`).toBeLessThanOrEqual(14);
      for (const v of seen) expect(String(v).length).toBeLessThanOrEqual(6);
    }
  });

  it('has more lines the closer it is, those there were among them, and never many', () => {
    const lines = (v: PlotView) => new Map(graph(ALL, MU, at(v)).planets.map((p) => [p.id, p.lines.filter((l) => l.pts.some((o) => inFrame(o, at(v)))).map((l) => l.level)]));
    for (const o of [RETURN, FAR]) for (const k of [2, 4, 10, 40]) {
      const v = about(o, k);
      const [now, usual] = [lines(v), new Map(graph(ALL, MU, at(all)).planets.map((p) => [p.id, p.lines]))];
      let more = 0;
      for (const [id, levels] of now) {
        expect(levels.length).toBeLessThanOrEqual(18);
        const there = usual.get(id)!.filter((l) => l.pts.filter((q) => inFrame(q, at(v))).length > 2).map((l) => l.level);
        expect(levels, `${id}, ${k} times`).toEqual(expect.arrayContaining(there));
        more += levels.length - there.length;
      }
      expect(more, `${k} times`).toBeGreaterThan(0);
    }
  });

  it('is smooth however close: the lines, and what the pass can do', () => {
    const d = chain(8e3, 1.4);
    const pass = passScene(d).pass!;
    const o = pass.near[30];
    const f = at(about(o, 40));
    const { x, y } = mapScale(f);
    const turns = (pts: readonly Orbit[]) => {
      const p = pts.filter((q) => inFrame(q, f)).map((q) => [x(q.rp), y(q.ra)]);
      return Math.max(0, ...p.slice(2).map((c, i) => { const [a, b] = [p[i], p[i + 1]]; return Math.abs(Math.atan2(c[1] - b[1], c[0] - b[0]) - Math.atan2(b[1] - a[1], b[0] - a[0])); }));
    };
    const fine = passLines(pass, MU, f);
    expect(fine.near.filter((q) => inFrame(q, f)).length).toBeGreaterThan(10);
    expect(turns(fine.near)).toBeLessThan(0.05);
    for (const p of graph(ALL, MU, f).planets) for (const l of p.lines) expect(turns(l.pts), `${p.id} ${l.level}`).toBeLessThan(0.15);
    // The line can be pointed at all along, not only where it had its points.
    const [a, b] = [fine.near.find((q) => inFrame(q, f))!, pass.near[30]];
    const mid = (a.pump + b.pump) / 2, there = passInfo(pass, mid, MU)!.orbit;
    expect(pointed({ points: [], main: pass }, { ...graph(ALL, MU, f), crosses: [] }, f, x(there.rp), y(there.ra))!.pump).toBeCloseTo(mid, 2);
  });

  it('writes the name of a planet that has lines in view, on one of them, and nothing outside the picture', () => {
    const f = at(about(RETURN, 10));
    const { svg } = graphSvg(graph(ALL, MU, f), f, new Set(['venus', 'earth']));
    expect(svg).not.toMatch(/NaN|Infinity/);
    for (const name of ['Venus', 'Earth']) expect(svg).toContain(`>${name}</text>`);
    for (const [, px, py] of svg.matchAll(/<text x="([\d.-]+)" y="([\d.-]+)"/g)) {
      expect(Number(px)).toBeGreaterThanOrEqual(0);
      expect(Number(px)).toBeLessThan(700);
      expect(Number(py)).toBeLessThanOrEqual(500);
    }
  });
});
