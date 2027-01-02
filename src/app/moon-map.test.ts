// What the map of a tour of moons draws over the moons' lines (moon-map.ts): the goal, the orbits flown and the way between
// them, and the passes that can come next, without the page.
import { describe, expect, it } from 'vitest';
import { bodyColor } from './flyby-view';
import { nextPoints, tourLayers, tourPoints, type TourOnMap } from './moon-map';
import type { MoonNext, MoonStop } from './moon-types';
import { tourLook, tourPass } from './moon-view';
import { graph, mapFrame, mapScale, overlaySvg, pointed } from './pass-map-view';
import { vInfAt, type Orbit } from './planning-layer';
import { systemView } from './system-view';
import { bodyRadius } from './units';

const view = systemView('jupiter');
const f = mapFrame(460, 380, tourLook('jupiter'));
const { x, y } = mapScale(f);
const R = bodyRadius('jupiter');

const alt = (rp: number, ra: number) => ({ periapsis: rp - R, apoapsis: ra - R });
const stop = (body: string, after: MoonStop['after'], o: Partial<MoonStop> = {}): MoonStop => ({ kind: 'pass', body, t: 0, altitude: 1e6, vInf: 6e3, after, pass: null, chosen: true, burns: [], ...o });
const CAPTURE = stop('jupiter', alt(8e8, 1.4e10), { kind: 'capture', vInf: null });
const FIRST = stop('ganymede', alt(8.3e8, 7e9)), SECOND = stop('callisto', alt(9.5e8, 4e9));
const option = (body: string, rp: number, ra: number, rest: number | null, o: Partial<MoonNext> = {}): MoonNext =>
  ({ body, t: 1, vInf: 6e3, days: 9, resonance: null, altitude: 1e6, dv: 0, rest, deadEnd: false, on: alt(rp, ra), smallest: alt(rp, ra), largest: alt(rp, ra), tour: { stops: [CAPTURE, FIRST, stop(body, null)] }, ...o }) as unknown as MoonNext;
const NEXT = [option('europa', 6.2e8, 6e9, 100), option('ganymede', 9e8, 5e9, 300), option('callisto', 1.1e9, 2.6e9, 900), option('io', 4.1e8, 8e9, 0, { deadEnd: true })];

const draw = (d: Partial<TourOnMap>, at: Orbit | null = null): string => overlaySvg(tourLayers(view, { stops: [], selected: null, goal: { kind: 'capture' }, ...d }), { ...view, look: f.look }, f, at && { orbit: at });
/** The attributes of every element of a class. */
const all = (svg: string, cls: string): Record<string, string>[] => [...svg.matchAll(new RegExp(`<[a-z]+ class="${cls}(?: [^"]*)?"[^>]*>`, 'g'))].map(([e]) => Object.fromEntries([...e.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, k, v]) => [k, v])));
const place = (o: Orbit) => [x(o.rp), y(o.ra)].map((v) => v.toFixed(1));

describe('the map of a tour of moons', () => {
  it('has the goal in white dashes: a line up to where no orbit is, or the circle of the moon', () => {
    const ra = 9.9e8 + R;
    const [line] = all(draw({ goal: { kind: 'planet', periapsis: null, apoapsis: 9.9e8 } }), 'pl-goal');
    expect(line).toMatchObject({ d: `M${f.l},${y(ra).toFixed(1)}H${x(ra).toFixed(1)}`, stroke: '#fff', 'stroke-dasharray': '2 4' });
    const { a } = view.system.members.find((m) => m.id === 'europa')!;
    const [ring] = all(draw({ goal: { kind: 'moon', moon: 'europa', periapsis: 1e5, apoapsis: 1e6 } }), 'pl-goal');
    expect(ring).toMatchObject({ cx: x(a).toFixed(1), cy: y(a).toFixed(1), stroke: '#fff', 'stroke-dasharray': '2 4' });
    expect(all(draw({}), 'pl-goal')).toEqual([]);
  });

  it('joins the orbits flown in order, each way in the color of the moon that turned the ship', () => {
    const stops = [CAPTURE, FIRST, SECOND];
    const svg = draw({ stops, selected: 1 });
    const at = tourPoints('jupiter', stops).map((p) => place(p.o).join());
    expect(at).toHaveLength(3);
    expect(all(svg, 'pl-tour-way').map((w) => w.d)).toEqual([`M${at[0]}L${at[1]}`, `M${at[1]}L${at[2]}`]);
    for (const [i, id] of [[0, 'ganymede'], [1, 'callisto']] as const) expect(svg).toContain(`d="M${at[i]}L${at[i + 1]}" fill="none" stroke="${bodyColor(id)}"`);
    // The one looked at is a badge, with what its pass could do; the others are dots.
    expect(all(svg, 'pl-tour-orbit').map((o) => o['data-stop']).sort()).toEqual(['0', '2']);
    expect(all(svg, 'pl-map-leg').map((o) => o['data-stop'])).toEqual(['1']);
    expect(all(svg, 'pl-reach')).toHaveLength(1);
    expect(svg).toContain('>Capture</text>');
    expect(all(draw({ stops, selected: 0 }), 'pl-reach')).toEqual([]);
    expect(draw({ stops, selected: 0 })).toContain('>C</text>');
  });

  it('a pass that its v∞ explains is drawn on that curve, one that burns explain is straight', () => {
    const before = { rp: 8e8, ra: 1.4e10 }, z = (w: number, after: MoonStop['after']) => stop('ganymede', after, { vInf: w });
    const w = vInfAt(before, view.system.members.find((m) => m.id === 'ganymede')!.a, view.mu)!;
    const to = tourPass(view, z(w, null), before)!.near.at(-1)!;
    const [way] = tourLayers(view, { stops: [CAPTURE, z(w, alt(to.rp, to.ra))], selected: null, goal: { kind: 'capture' } }).ways!;
    expect(way.by!.length).toBeGreaterThan(20);
    expect(way.by![0].ra / before.ra).toBeCloseTo(1, 6);
    expect(way.by!.at(-1)!.ra / to.ra).toBeCloseTo(1, 6);
    expect(tourLayers(view, { stops: [CAPTURE, FIRST], selected: null, goal: { kind: 'capture' } }).ways![0].by).toEqual([]);
  });

  it('draws what can come next larger the less is still to spend, a dead end hollow, and the price of the best three', () => {
    const svg = draw({ stops: [CAPTURE, FIRST], next: NEXT, aimed: 0 });
    const dots = all(svg, 'pl-next-dot').sort((a, b) => Number(a['data-next']) - Number(b['data-next']));
    expect(dots.map((q) => [q.cx, q.cy])).toEqual(nextPoints('jupiter', NEXT).map((p) => place(p.o)));
    const r = dots.map((q) => Number(q.r));
    expect(r).toEqual([7.5, expect.any(Number), 3.5, 3]);
    expect(r[1]).toBeGreaterThan(r[2]);
    expect(r[1]).toBeLessThan(r[0]);
    expect(dots.map((q) => q.class)).toEqual([...Array(3).fill('pl-next-dot'), 'pl-next-dot dead']);
    expect(dots[3]).toMatchObject({ fill: '#0b0f18', stroke: bodyColor('io') });
    // The best on top.
    expect(all(svg, 'pl-next-dot').at(-1)!['data-next']).toBe('0');
    expect([...svg.matchAll(/>([^<]* m\/s)<\/text>/g)].map((m) => m[1])).toEqual(['Europa 100 m/s', 'Ganymede 300 m/s', 'Callisto 900 m/s']);
    // The one aimed at has a white ring.
    const [cx, cy] = place(nextPoints('jupiter', NEXT)[0].o);
    expect(svg).toMatch(new RegExp(`<circle[^>]* cx="${cx}" cy="${cy}" r="11" fill="none" stroke="#fff"`));
  });

  it('takes a pass that can come next or a stop, not a dead end, and knows an option again only as itself', () => {
    const l = tourLayers(view, { stops: [CAPTURE, FIRST], selected: null, goal: { kind: 'capture' }, next: NEXT, aimed: 3 });
    const g = graph(view.bodies, view.mu, f);
    const at = (o: Orbit) => l.points.find((p) => p.key === pointed(l, g, f, x(o.rp) + 1, y(o.ra) - 1)?.key);
    const [europa, , , io] = nextPoints('jupiter', NEXT);
    expect(at(europa.o)).toMatchObject({ takes: true, data: { next: 0 } });
    expect(at(io.o)).toMatchObject({ takes: false, hollow: true, data: { next: 3 } });
    expect(at(tourPoints('jupiter', [CAPTURE])[0].o)).toMatchObject({ key: 'stop:0', takes: true });
    expect(l.any).toBeFalsy();
    // Another list may have an option at the same place in it: that is another one.
    const later = tourLayers(view, { stops: [], selected: null, goal: { kind: 'capture' }, next: [option('europa', 6.2e8, 6e9, 100, { t: 2 })] });
    expect(new Set([...l.points, ...later.points].map((p) => p.key)).size).toBe(l.points.length + 1);
  });

  it('rings the orbit pointed at, and nothing is off the picture or not a number', () => {
    const o = { rp: 5e8, ra: 3e9 };
    const svg = draw({ stops: [CAPTURE, FIRST, SECOND], selected: 2, next: NEXT, aimed: 1, goal: { kind: 'planet', periapsis: null, apoapsis: 9.9e8 } }, o);
    expect(all(svg, 'pl-here').map((c) => [c.cx, c.cy])).toEqual([place(o)]);
    expect(svg).not.toMatch(/NaN|undefined/);
    for (const [, px, py] of svg.matchAll(/<text x="([\d.-]+)" y="([\d.-]+)"/g)) {
      expect(Number(px)).toBeGreaterThanOrEqual(0);
      expect(Number(px)).toBeLessThan(f.w);
      expect(Number(py)).toBeLessThanOrEqual(f.h);
    }
  });
});
