import { describe, expect, it } from 'vitest';
import { ballisticPeriapsis, chainExtent, chainScene, chainSvg, eccentricity, flybySvg, hohmannTime, legReference, maxTurn, maxTurnPowered, MIN_TOF_DAYS, motionOf, nextDate, passExtent, passFrame, passPath, semiMajorAxis, steadyExtent, tofRange, turnAngle, verdict, type PassMotion } from './flyby-view';
import { periapsisBurn, poweredPeriapsis, type FlybyReport } from '../planning/flyby';
import { passPicture } from '../planning/moon-choice';

const MU_VENUS = 3.24859e14;
const R_VENUS = 6051.8e3;
const MU_SUN = 1.32712440018e20;
const AU = 1.495978707e11;
/** Venus, near enough: counterclockwise in the x, y plane. */
const VENUS = motionOf([0.72 * AU, 0, 0, 0, 35e3, 0], 'Sun');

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
    const svg = flybySvg({ ...f, vInfIn: [...f.vInfIn], vInfOut: [...f.vInfOut] }, MU_VENUS, 'venus', 'Venus', VENUS);
    expect(svg).toContain('data-verdict="ok"');
    expect(svg).toContain('polyline');
    expect(svg).not.toContain('NaN');
    // A leg with no solution gives NaN v-infinity: a placeholder, never NaN attributes.
    const bad = flybySvg({ ...f, vInfIn: [NaN, NaN, NaN], vInfOut: [NaN, NaN, NaN], vInfInMag: NaN, vInfOutMag: NaN, turnAngle: NaN, rpPowered: NaN, rpBallistic: NaN, periapsisDv: NaN }, MU_VENUS, 'venus', 'Venus', VENUS);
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
    for (const r of [0, 0.2, 1, 2, 3.1]) expect(at(r)).toEqual(usual);
    expect(passExtent({ rpPowered: NaN, minRadius: min })).toEqual(usual);
    expect(usual).toMatchObject({ zoom: 1, off: false });
    expect([4, 9, 20, 60, 85].map((r) => at(r).zoom)).toEqual([3, 3, 9, 27, 27]);
    for (const r of [200, Infinity]) expect(at(r)).toEqual({ ...usual, off: true });
    // The periapsis is inside the picture on every side of the planet, with room for its dot.
    for (let r = 0.1; r < 85; r *= 1.1) expect((r * min) / at(r).ext).toBeLessThan(0.881);
  });

  it('close-up: the planet is drawn the same size from pass to pass, and without a pass', () => {
    const f = { body: 'venus', t: 0, vInfIn: [5e3, 0, 0] as [number, number, number], vInfOut: [0, 5e3, 0] as [number, number, number], vInfInMag: 5e3, vInfOutMag: 5e3, mismatch: 0, turnAngle: 1, rpBallistic: 1e7, rpPowered: 1e7, periapsisDv: 0, radius: R_VENUS, minRadius: R_VENUS + 250e3, ballisticBelowSurface: false, ballisticBelowMin: false, poweredBelowSurface: false, poweredBelowMin: false };
    const planet = (g: typeof f) => /<circle class="pl-planet"[^>]*>/.exec(flybySvg(g, MU_VENUS, 'venus', 'Venus', VENUS))![0];
    const size = planet(f);
    for (const rpPowered of [2e6, 7e6, 1.9e7, 1e12]) expect(planet({ ...f, rpPowered })).toBe(size);
    expect(planet({ ...f, vInfInMag: NaN })).toBe(size);
    // However low or far, the path goes from edge to edge of the picture.
    for (const rpPowered of [0, 2e4, 1e6, 7e6, 2.5e7, 5e8]) {
      const pts = /<polyline points="([^"]*)"/.exec(flybySvg({ ...f, rpPowered }, MU_VENUS, 'venus', 'Venus', VENUS))![1].split(' ').map((p) => p.split(',').map(Number));
      for (const [x, y] of [pts[0], pts[pts.length - 1]]) expect(x > 0 && x < 160 && y > 0 && y < 120, String(rpPowered)).toBe(false);
    }
    expect(flybySvg({ ...f, rpPowered: 1e12 }, MU_VENUS, 'venus', 'Venus', VENUS)).toContain('Off the picture');
    expect(flybySvg({ ...f, rpPowered: 1e8 }, MU_VENUS, 'venus', 'Venus', VENUS)).toContain('Zoomed out 9×');
    expect(flybySvg(null, MU_VENUS, 'venus', 'Venus', VENUS)).toContain('data-verdict="none"');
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

describe('close-up: the planet’s motion is up', () => {
  type V = [number, number, number];
  const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a: readonly number[], b: readonly number[]): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const report = (vInfIn: V, vInfOut: V, mu = MU_VENUS, radius = R_VENUS): FlybyReport => {
    const [a, b, turn] = [Math.hypot(...vInfIn), Math.hypot(...vInfOut), turnAngle(vInfIn, vInfOut)];
    const rp = poweredPeriapsis(a, b, mu, turn);
    return { body: 'venus', t: 0, vInfIn, vInfOut, vInfInMag: a, vInfOutMag: b, mismatch: b - a, turnAngle: turn, rpBallistic: rp, rpPowered: rp, periapsisDv: 0, radius, minRadius: radius + 250e3, ballisticBelowSurface: false, ballisticBelowMin: false, poweredBelowSurface: false, poweredBelowMin: false };
  };
  /** Even, repeatable numbers in 0..1. */
  const dice = (seed: number) => () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const anyDirection = (next: () => number, size: number): V => {
    const [z, q] = [2 * next() - 1, 2 * Math.PI * next()];
    const s = Math.sqrt(1 - z * z);
    return [size * s * Math.cos(q), size * s * Math.sin(q), size * z];
  };
  /** Passes in every direction of bodies on every orbit, with the body's state about its center. */
  const passes = (n: number, powered = false) => {
    const next = dice(4711);
    return Array.from({ length: n }, () => {
      const r = anyDirection(next, 1e11), v = anyDirection(next, 30e3);
      const w = 2e3 + 8e3 * next();
      return { r, v, f: report(anyDirection(next, w), anyDirection(next, powered ? w * (0.8 + 0.4 * next()) : w)) };
    });
  };

  it('any pass, any orbit: motion up, center left, and the frame is one', () => {
    for (const { r, v, f } of passes(500)) {
      const m = motionOf([...r, ...v], 'Sun');
      const q = passFrame(f.vInfIn, f.vInfOut, m)!;
      expect(dot(cross(q.right, q.up), q.toward)).toBeCloseTo(1, 9);
      for (const x of [f.vInfIn, f.vInfOut]) expect(Math.abs(dot(x, q.toward)) / 1e4).toBeLessThan(1e-9);
      const speed = Math.hypot(...v);
      if (q.along > 0) {
        expect(Math.abs(dot(v, q.right)) / speed).toBeLessThan(1e-9);
        expect(dot(v, q.up) / speed).toBeCloseTo(q.along, 9);
        expect(Math.cos(q.tilt)).toBeCloseTo(q.along, 9);
        // The center is at -r.
        expect(dot(r, q.right)).toBeGreaterThan(0);
      }
      expect(dot(cross(r, v), q.toward)).toBeGreaterThanOrEqual(-1e-6 * Math.hypot(...cross(r, v)));
      expect(q.left).toBeGreaterThanOrEqual(-1e-9);
    }
  });

  it('ahead of the planet takes speed off, behind it adds some: as the table of the flybys says', () => {
    const sides = { ahead: 0, behind: 0 };
    for (const { r, v, f } of passes(500)) {
      const q = passFrame(f.vInfIn, f.vInfOut, motionOf([...r, ...v], 'Sun'))!;
      if (q.along === 0) continue;
      const about = (w: V) => Math.hypot(...w.map((x, k) => x + v[k]));
      const gain = about(f.vInfOut) - about(f.vInfIn);
      if (Math.abs(gain) < 1e-3) continue;
      const y = passPath(f, MU_VENUS, q, 1e9).periapsis[1];
      expect(Math.sign(y)).toBe(-Math.sign(gain));
      const said = flybySvg({ ...f, rpPowered: 1.1 * f.minRadius }, MU_VENUS, 'venus', 'Venus', motionOf([...r, ...v], 'Sun'));
      expect(said).toContain(gain > 0 ? 'behind it, which adds speed' : 'ahead of it, which takes speed off');
      sides[gain > 0 ? 'behind' : 'ahead']++;
    }
    expect(Math.min(sides.ahead, sides.behind)).toBeGreaterThan(150);
  });

  it('the way in and the way out go in the directions of v∞, burn or not', () => {
    for (const { r, v, f } of [...passes(200), ...passes(200, true)]) {
      const q = passFrame(f.vInfIn, f.vInfOut, motionOf([...r, ...v], 'Sun'))!;
      const { periapsis, before, after } = passPath(f, MU_VENUS, q, 1e14);
      const heading = (pts: [number, number][], way: 1 | -1): number => {
        const [[x0, y0], [x1, y1]] = pts.slice(-2);
        return Math.atan2(way * (y1 - y0), way * (x1 - x0));
      };
      const off = (a: number, w: V) => Math.abs(Math.sin((a - Math.atan2(dot(w, q.up), dot(w, q.right))) / 2));
      expect(off(heading(before, -1), f.vInfIn)).toBeLessThan(1e-3);
      expect(off(heading(after, 1), f.vInfOut)).toBeLessThan(1e-3);
      expect(Math.hypot(...periapsis) / f.rpPowered).toBeCloseTo(1, 9);
      expect(before[0][0]).toBeCloseTo(after[0][0], 0);
    }
  });

  it('two passes that turn as much, one to each side, are mirror images and not the same picture', () => {
    const low = (svg: string) => /<circle class="pl-pass-low" cx="([\d.]+)" cy="([\d.]+)"/.exec(svg)!.slice(1).map(Number);
    const draw = (out: V) => flybySvg(report([-4e3, 0, 0], out), MU_VENUS, 'venus', 'Venus', VENUS);
    // Turned forward: behind the planet. Turned back: ahead of it.
    const [behind, ahead] = [low(draw([-3.4e3, 2.1e3, 0])), low(draw([-3.4e3, -2.1e3, 0]))];
    expect(behind[1]).toBeGreaterThan(65);
    expect(ahead[1]).toBeLessThan(55);
    expect(behind[0]).toBeCloseTo(ahead[0], 1);
    expect(behind[1] + ahead[1]).toBeCloseTo(120, 1);
    // The Sun is at -x, so the way in, toward it, comes from the right.
    expect(draw([-3.4e3, 2.1e3, 0])).toContain('← Sun');
  });

  it('the arrow is as long as the motion is in the plane; straight through the picture there is none', () => {
    const arrow = (svg: string) => {
      const m = /class="pl-pass-motion" d="M80,([\d.]+)V([\d.]+)/.exec(svg);
      return m && Number(m[1]) - Number(m[2]);
    };
    /** A pass in a plane at this angle to the motion. */
    const at = (deg: number) => {
      const [c, s] = [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)];
      return report([-4e3, 0, 0], [-3.4e3, 2.1e3 * c, 2.1e3 * s]);
    };
    const draw = (deg: number) => flybySvg(at(deg), MU_VENUS, 'venus', 'Venus', VENUS);
    expect(arrow(draw(0))).toBeCloseTo(26, 0);
    expect(arrow(draw(60))).toBeCloseTo(13, 0);
    expect(passFrame(at(60).vInfIn, at(60).vInfOut, VENUS)!.tilt * (180 / Math.PI)).toBeCloseTo(60, 6);
    expect(draw(60)).toContain('60° out of this picture');
    for (const deg of [89.5, 90, 90.5]) {
      const svg = draw(deg);
      expect(arrow(svg)).toBeNull();
      expect(svg).toContain('moves toward you');
      expect(svg).not.toContain('pl-pass-orbit');
      expect(svg).not.toMatch(/NaN|Infinity/);
      // The same picture either way.
      expect(passFrame(at(deg).vInfIn, at(deg).vInfOut, VENUS)!.up[2]).toBeCloseTo(1, 3);
    }
  });

  it('no turn, a turn right back, along the motion or not: still a picture', () => {
    for (const w of [[5e3, 0, 0], [0, 5e3, 0], [0, -5e3, 0], [0, 0, 5e3], [3e3, 4e3, 0]] as V[]) for (const s of [1, -1]) {
      const out = w.map((x) => s * x) as V;
      const q = passFrame(w, out, VENUS)!;
      for (const x of [...q.right, ...q.up, ...q.toward, q.along, q.tilt, q.left]) expect(Number.isFinite(x)).toBe(true);
      // The plane is the one with the motion in it.
      expect(q.along).toBeCloseTo(1, 9);
      for (const rpPowered of [Infinity, 0, NaN, 1e7]) {
        const svg = flybySvg({ ...report(w, out), rpPowered }, MU_VENUS, 'venus', 'Venus', VENUS);
        expect(svg).not.toMatch(/NaN|Infinity/);
        expect(svg).toContain('pl-pass-motion');
      }
    }
    // A body that does not move, or whose motion is not known: only the planet.
    const f = report([5e3, 0, 0], [0, 5e3, 0]);
    for (const m of [null, motionOf([0, 0, 0, 0, 0, 0], 'Sun'), motionOf([NaN, 0, 0, NaN, 0, 0], 'Sun')] as (PassMotion | null)[]) {
      const svg = flybySvg(f, MU_VENUS, 'venus', 'Venus', m);
      expect(svg).toContain('data-verdict="none"');
      expect(svg).toContain('pl-planet');
      expect(svg).not.toContain('NaN');
    }
  });

  it('the closest approach and all texts are in the picture, whichever side it is on, and in, out and the arrow apart', () => {
    for (const { r, v, f } of passes(400)) for (const radii of [1.2, 3, 8, 70, 500]) {
      const svg = flybySvg({ ...f, rpPowered: radii * f.minRadius }, MU_VENUS, 'venus', 'Venus', motionOf([...r, ...v], 'Sun'));
      const low = /pl-pass-low" cx="([-\d.]+)" cy="([-\d.]+)"/.exec(svg);
      if (radii === 500) expect(svg).toContain('pl-pass-off');
      else for (const [x, most] of [[Number(low![1]), 160], [Number(low![2]), 120]]) expect(x > 5 && x < most - 5).toBe(true);
      const boxes = [...svg.matchAll(/<text x="([-\d.]+)" y="([-\d.]+)" class="lbl">([^<]*)</g)].map((m) => ({ s: m[3], x: Number(m[1]), y: Number(m[2]) - 7, w: m[3].length * 5.2 }));
      for (const b of boxes) expect(b.x >= 3.9 && b.x + b.w <= 156.1 && b.y >= 2.9 && b.y <= 108.1, svg).toBe(true);
      boxes.forEach((a, i) => boxes.slice(0, i).forEach((b) => expect(a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + 8.9 && b.y < a.y + 8.9, `${a.s} on ${b.s}: ${svg}`).toBe(false)));
      const shaft = /pl-pass-motion" d="M80,([\d.]+)V([\d.]+)/.exec(svg);
      if (shaft) for (const b of boxes) expect(b.x < 84 && b.x + b.w > 76 && b.y + 9 > Number(shaft[2]) && b.y < Number(shaft[1]), `${b.s} on the arrow: ${svg}`).toBe(false);
    }
  });

  it('a moon of a planet, on an orbit that goes the other way around: by its own center, and as the tour of moons has it', () => {
    const [r, v] = [[1.07e9, 0, 0], [0, -10.9e3, 0]] as [V, V];
    const m = motionOf([...r, ...v], 'Brenn');
    const next = dice(99);
    for (let i = 0; i < 100; i++) {
      const f = report(anyDirection(next, 6e3), anyDirection(next, 6e3), 9.9e12, 2634e3);
      const q = passFrame(f.vInfIn, f.vInfOut, m)!;
      const y = passPath(f, 9.9e12, q, 1e9).periapsis[1];
      if (q.along > 0) expect(passPicture(f.vInfIn, f.vInfOut, { r, v }).side).toBe(y > 0 ? 'ahead' : 'behind');
      expect(-m.north[2]).toBeGreaterThan(0);
    }
    const svg = flybySvg({ ...report([6e3, 0, 0], [5e3, 3.3e3, 0], 9.9e12, 2634e3), rpPowered: 4e6 }, 9.9e12, 'ganymede', 'Ganymede', m);
    expect(svg).toContain('← Brenn');
    expect(svg).toContain('around Brenn');
    expect(svg).not.toContain('Sun');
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

describe('chain map of a flight', () => {
  const at = (r: number, deg: number) => [r * AU * Math.cos(deg / 57.3), r * AU * Math.sin(deg / 57.3), 0, (-3e4 * Math.sin(deg / 57.3)) / Math.sqrt(r), (3e4 * Math.cos(deg / 57.3)) / Math.sqrt(r), 0];
  const states = [at(1, 0), at(0.72, 90), at(1, 180), at(0.72, 270), at(39, 0)];
  const seq = ['earth', 'venus', 'earth', 'venus', 'pluto'];
  const leg = (i: number) => ({ from: seq[i], to: seq[i + 1], t0: 0, t1: 1e7, v1: [states[i][3], states[i][4], 0], revs: 0, resonant: null });
  const result = { legs: [0, 1, 2, 3].map(leg), flybys: [] } as unknown as Parameters<typeof chainSvg>[0]['result'];
  const p = { seq, names: ['Earth', 'Venus', 'Earth', 'Venus', 'Pluto'], times: [0, 1, 2, 3, 4], states, result, muSun: MU_SUN };
  const labels = (svg: string) => [...svg.matchAll(/class="lbl">([^<]*)</g)].map((m) => m[1]);

  it('names stops too close together by their numbers, and each once it is zoomed in', () => {
    expect(labels(chainSvg(p, { w: 400, h: 400 }))).toEqual(expect.arrayContaining(['1–4', '5. Pluto']));
    const near = labels(chainSvg(p, { w: 400, h: 400, view: { x: [-2 * AU, 2 * AU], y: [-2 * AU, 2 * AU] } }));
    expect(near).toEqual(expect.arrayContaining(['1. Earth', '2. Venus', '3. Earth', '4. Venus']));
    expect(near).not.toContain('1–4');
  });

  it('separates stops that shared a label when the map is larger, with the text as large as before', () => {
    const large = labels(chainSvg(p, { w: 2400, h: 1600 }));
    expect(large).toEqual(expect.arrayContaining(['1. Earth', '2. Venus', '3. Earth', '4. Venus', '5. Pluto']));
    expect(large).not.toContain('1–4');
  });

  it('puts no label under the buttons in its corner', () => {
    const to = (corner?: { w: number; h: number }) => [...chainSvg({ ...p, states: [...states.slice(0, 4), at(39, 42)] }, { w: 400, h: 400, view: { x: [-30 * AU, 30 * AU], y: [-28 * AU, 32 * AU] }, corner }).matchAll(/<text x="([\d.]+)" y="([\d.]+)" class="lbl">5\. Pluto/g)].map((m) => [Number(m[1]), Number(m[2])]);
    const box = { w: 110, h: 60 };
    const under = ([x, y]: number[]) => x + 8 * 6.7 > 400 - box.w && y - 13 < box.h;
    expect(to().some(under)).toBe(true);
    expect(to(box).some(under)).toBe(false);
  });

  it('draws a leg that comes from far out without corners by the Sun', () => {
    // From Saturn's distance nearly straight in, past the Sun and out again.
    const r = 9.5 * AU, a = 5 * AU, v = Math.sqrt(MU_SUN * (2 / r - 1 / a));
    const s = [r, 0, 0, 0, v, 0], period = 2 * Math.PI * Math.sqrt(a ** 3 / MU_SUN);
    const legs = [{ from: 'saturn', to: 'saturn', t0: 0, t1: 0.9 * period, v1: [0, v, 0], revs: 0, resonant: null }];
    const { legs: [pts], steps: [steps] } = chainScene({ seq: ['saturn', 'saturn'], names: ['Saturn', 'Saturn'], times: [0, 0.9 * period], states: [s, s], result: { legs, flybys: [] } as unknown as Parameters<typeof chainSvg>[0]['result'], muSun: MU_SUN });
    // (Seen from above, in the plane of the orbit but for the ecliptic's tilt.)
    const most = (c: typeof pts) => Math.max(...c.slice(1).map(([x, y], i) => turnAngle([x, y, 0], [...c[i], 0])));
    expect(most(steps)).toBeGreaterThan(20 / 57.3);
    expect(most(pts)).toBeLessThan(3.5 / 57.3);
    expect(pts.length).toBeLessThan(400);
  });

  it('does not draw a leg that is no single arc, and says so', () => {
    const svg = chainSvg({ ...p, gaps: [null, 'not one arc: 900 m/s was burned on the way', null, null] }, { w: 400, h: 400, view: { x: [-2 * AU, 2 * AU], y: [-2 * AU, 2 * AU] } });
    expect([...svg.matchAll(/data-leg="(\d)"/g)].map((m) => m[1])).toEqual(['1', '3', '4']);
    expect(svg).toContain('Leg 2: not one arc');
  });
});
