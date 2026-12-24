/** Dragging the virtual orbit's handles: each goes where the pointer does, from any side, and none of them jumps. */
import { describe, expect, it } from 'vitest';
import { bodyTarget } from './target-now';
import { anchor, dragTo, grab, project, spreadOut, viewOf, type Pt, type Role, type View } from './virtual-drag';
import { dashCount, dashes } from './virtual-line';
import { motionOf, type Motion, type VirtualOrbit } from './virtual-orbit';

const GM = bodyTarget('moon')!.center!.gm, T = 8.5e8, DEG = Math.PI / 180;
const LIM = { min: 3e5, max: 9e8 };
const orbit = (o: Partial<VirtualOrbit> = {}): Motion => motionOf({ body: 'earth', pole: [0, 0, 1], rp: 1e7, ra: 2e7, incDeg: 40, raanDeg: 20, argPeDeg: 50, nuDeg: 200, epoch: T, ...o }, GM);
/** From `az`, `el` degrees, `d` m away. */
const view = (az: number, el: number, d = 7e7): View => {
  const c = [d * Math.cos(el * DEG) * Math.cos(az * DEG), d * Math.cos(el * DEG) * Math.sin(az * DEG), d * Math.sin(el * DEG)];
  return viewOf(c, [0, 0, 0], [0, 0, 0], [1, 0, 0, 0, 1, 0, 0, 0, 1], { f: 965, cx: 700, cy: 450 });
};
const at = (role: Role, m: Motion, v: View): Pt => project(v, anchor(role, m, T, v))!;
/** Hold a handle and move the pointer by (dx, dy) px in steps; every orbit on the way. */
function pull(role: Role, m: Motion, v: View, dx: number, dy: number, steps = 20, fine = true) {
  const g = grab(role, m, T, v, LIM)!, p = at(role, m, v), out = [];
  for (let k = 1; k <= steps; k++) out.push(dragTo(g, v, { x: p.x + (dx * k) / steps, y: p.y + (dy * k) / steps }, T, fine));
  return { g, all: out, end: out.at(-1)!, to: { x: p.x + dx, y: p.y + dy } };
}
const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);
const turn = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);

describe('the view', () => {
  it('up is up, right is right, and a body off the center is taken into account', () => {
    const v = view(-90, 0, 1e8);
    expect(project(v, [0, 0, 0])).toEqual({ x: 700, y: 450 });
    expect(project(v, [1e7, 0, 0])!.x).toBeCloseTo(700 + 96.5, 6);
    expect(project(v, [0, 0, 1e7])!.y).toBeCloseTo(450 - 96.5, 6);
    expect(project(v, [0, -2e8, 0])).toBeNull();
    // The frame's axes turned a quarter about z, and all of it moved: the same picture.
    const w = viewOf([5e8, 0 - 1e8, 0], [5e8, 0, 0], [5e8, 0, 0], [0, 1, 0, -1, 0, 0, 0, 0, 1], { f: 965, cx: 700, cy: 450 });
    expect(project(w, [0, 1e7, 0])!.x).toBeCloseTo(796.5, 6);
  });
});

describe('each handle follows the pointer', () => {
  const m = orbit(), views = [view(-60, 25), view(30, 60), view(150, -35), view(-100, 12)];
  it('periapsis and apoapsis: in and out along their line, the other end where it was', () => {
    for (const v of views) for (const role of ['pe', 'ap'] as const) {
      const c = project(v, [0, 0, 0])!, p = at(role, m, v), l = dist(c, p);
      if (l < 60) continue;
      const { end, to } = pull(role, m, v, ((p.x - c.x) / l) * 25, ((p.y - c.y) / l) * 25);
      expect(role === 'pe' ? end.orbit.ra : end.orbit.rp).toBe(role === 'pe' ? 2e7 : 1e7);
      expect(role === 'pe' ? end.orbit.rp : end.orbit.ra).toBeGreaterThan(role === 'pe' ? 1.05e7 : 2.05e7);
      expect(dist(at(role, motionOf(end.orbit, GM), v), to)).toBeLessThan(0.01);
      expect(end.orbit.argPeDeg).toBe(50);
    }
  });
  it('the ones that go round, pulled along their way: under the pointer, and nothing else changed', () => {
    const own: Record<string, keyof VirtualOrbit> = { turn: 'argPeDeg', node: 'raanDeg', tilt: 'incDeg', craft: 'nuDeg' };
    for (const v of views) for (const role of ['turn', 'node', 'tilt', 'craft'] as const) {
      const g = grab(role, m, T, v, LIM)!;
      if (g.pull) continue; // (end-on: below)
      const to = project(v, g.curve(g.s0 + 0.35))!, p = at(role, m, v);
      let last = dragTo(g, v, p, T, true);
      for (let k = 1; k <= 20; k++) last = dragTo(g, v, { x: p.x + ((to.x - p.x) * k) / 20, y: p.y + ((to.y - p.y) * k) / 20 }, T, true);
      expect(turn(last.orbit[own[role]] as number, (m.orbit[own[role]] as number) + 0.35 / DEG), `${role}`).toBeLessThan(0.1);
      for (const k of ['rp', 'ra', 'incDeg', 'raanDeg'] as const) if (k !== own[role]) expect(last.orbit[k]).toBe(m.orbit[k]);
    }
  });
  it('a press that does not move changes nothing, and there and back again is where it was', () => {
    for (const v of views) for (const role of ['pe', 'ap', 'turn', 'node', 'tilt', 'craft'] as const) {
      const g = grab(role, m, T, v, LIM)!, p = at(role, m, v);
      for (const [x, y] of [[0, 0], [14, 9], [30, -20], [0, 0]]) {
        const { orbit: o } = dragTo(g, v, { x: p.x + x, y: p.y + y }, T, true);
        if (x || y) continue;
        for (const k of ['rp', 'ra'] as const) expect(Math.abs(o[k] - m.orbit[k])).toBeLessThan(1);
        for (const k of ['incDeg', 'raanDeg', 'argPeDeg', 'nuDeg'] as const) expect(turn(o[k], m.orbit[k]), `${role} ${k}`).toBeLessThan(1e-3);
      }
    }
  });
});

describe('awkward cases', () => {
  it('periapsis past apoapsis: the ellipse goes through a circle and on, the held end under the pointer all the way', () => {
    const m = orbit(), v = view(-60, 50), c = project(v, [0, 0, 0])!, p = at('pe', m, v), l = dist(c, p);
    const { all } = pull('pe', m, v, ((p.x - c.x) / l) * 1.6 * l, ((p.y - c.y) / l) * 1.6 * l, 60);
    let was = 1e7;
    for (const { orbit: o, flipped } of all) {
      const held = flipped ? o.ra : o.rp;
      expect(held).toBeGreaterThan(was);
      expect(held / was).toBeLessThan(1.2);
      was = held;
      expect(o.rp).toBeLessThanOrEqual(o.ra);
      expect(flipped ? o.rp : o.ra).toBe(2e7);
      expect(o.argPeDeg).toBeCloseTo(flipped ? 230 : 50, 9);
    }
    expect(all[0].flipped).toBe(false);
    expect(all.at(-1)!.flipped).toBe(true);
  });
  it('it settles on the circle and on the equator when near them, not with fine control', () => {
    const m = orbit({ ra: 1.05e7, incDeg: 0.9 }), v = view(-60, 40), px = 965 / 7e7;
    const g = (role: Role, fine: boolean) => { const x = grab(role, m, T, v, LIM)!, p = at(role, m, v); return dragTo(x, v, p, T, fine).orbit; };
    expect(5e5 * px).toBeGreaterThan(5);
    const n = orbit({ ra: 1.02e7 }), h = grab('pe', n, T, v, LIM)!;
    expect(dragTo(h, v, at('pe', n, v), T).orbit.rp).toBe(1.02e7);
    expect(dragTo(h, v, at('pe', n, v), T, true).orbit.rp).toBeCloseTo(1e7, 0);
    expect(g('tilt', false).incDeg).toBe(0);
    expect(g('tilt', true).incDeg).toBeCloseTo(0.9, 3);
  });
  it('a circle has no periapsis and the equator no node: their handles are somewhere, stay there and can be moved', () => {
    const m = orbit({ rp: 1.5e7, ra: 1.5e7, incDeg: 0 }), v = view(-60, 40);
    for (const role of ['turn', 'node'] as const) {
      const { all } = pull(role, m, v, 20, 12);
      let was = m;
      for (const { orbit: o } of all) {
        const now = motionOf(o, GM);
        expect(dist(at(role, now, v), at(role, was, v))).toBeLessThan(5);
        // The orbit and the craft on it have not moved: only where it would be pulled, or tilted.
        now.at(T).forEach((x, k) => expect(Math.abs(x - m.at(T)[k])).toBeLessThan(0.1));
        was = now;
      }
      expect(dist(at(role, was, v), at(role, m, v))).toBeGreaterThan(5);
    }
    // Pulled out it has a periapsis, on the far side of the handle; tilted, its node is where it was said to be.
    const c = project(v, [0, 0, 0])!, p = at('pe', m, v), out = pull('pe', m, v, (p.x - c.x) * 0.3, (p.y - c.y) * 0.3).end;
    expect(out.flipped).toBe(true);
    expect(out.orbit.argPeDeg).toBeCloseTo(230, 9);
    const up = pull('tilt', m, v, 0, -40).end.orbit;
    expect(up.incDeg).toBeGreaterThan(5);
    expect(up.raanDeg).toBe(20);
  });
  it('below the surface: as far as the limit and no farther, also when the pointer goes past the center', () => {
    const m = orbit(), v = view(-60, 50), c = project(v, [0, 0, 0])!, p = at('pe', m, v);
    const { all } = pull('pe', m, v, (c.x - p.x) * 2, (c.y - p.y) * 2, 40);
    expect(all.at(-1)!.orbit.rp).toBe(LIM.min);
    expect(all.some((x) => x.orbit.rp < 6e6 && x.orbit.rp > LIM.min)).toBe(true);
  });
  it('out to where the line of apsides vanishes in the distance: the limit, not infinity or the other side', () => {
    const m = orbit({ incDeg: 0, raanDeg: 0, argPeDeg: 90 }), v = view(-90, 30), p = at('pe', m, v);
    const { all } = pull('pe', m, v, 0, -p.y - 400, 60); // (the horizon of its plane is 107 px above the canvas)
    for (const x of all) expect(x.orbit.ra).toBeLessThanOrEqual(LIM.max);
    for (let k = 1; k < all.length; k++) expect(all[k].orbit.rp + all[k].orbit.ra).toBeGreaterThanOrEqual(all[k - 1].orbit.rp + all[k - 1].orbit.ra);
    expect(all.at(-1)!.orbit.ra).toBe(LIM.max);
  });
  it('edge-on: the craft slides along the line that is left, on its own side, with no leap at the ends', () => {
    const m = orbit({ rp: 1.5e7, ra: 1.5e7, incDeg: 0, raanDeg: 0, argPeDeg: 0, nuDeg: 300 }), v = view(-90, 0);
    const p = at('craft', m, v), g = grab('craft', m, T, v, LIM)!, r = 965 * (1.5e7 / 7e7);
    let was = 300;
    for (let k = 0; k <= 120; k++) {
      // Right past the end of the line, then all the way back to the left.
      const x = k <= 40 ? k * 6 : 240 - (k - 40) * 6;
      const { orbit: o } = dragTo(g, v, { x: p.x + x, y: p.y }, T, true);
      expect(turn(o.nuDeg, was)).toBeLessThan(25);
      was = o.nuDeg;
      expect(Math.sin(o.nuDeg * DEG)).toBeLessThan(0.02); // the near half
      if (Math.abs(p.x + x - 700) < 0.8 * r) expect(Math.abs(at('craft', motionOf(o, GM), v).x - (p.x + x))).toBeLessThan(1);
    }
  });
  it('seen end-on, a pull still works, at a steady rate', () => {
    // Looking along the line of apsides from the periapsis' side.
    const m = orbit({ incDeg: 0, raanDeg: 0, argPeDeg: 0 }), v = view(0, 2);
    const e = pull('pe', m, v, 0, -30);
    expect(e.g.pull).not.toBeNull();
    const step = e.all.map((x, k) => (x.flipped ? x.orbit.ra : x.orbit.rp) - (k ? (e.all[k - 1].flipped ? e.all[k - 1].orbit.ra : e.all[k - 1].orbit.rp) : 1e7));
    expect(Math.max(...step.map(Math.abs))).toBeLessThan(2e6);
    expect(Math.abs(step.reduce((a, b) => a + b, 0))).toBeGreaterThan(1e6);
    // A flat orbit from straight above: up on the screen tilts it.
    const top = pull('tilt', m, view(-90, 88), 0, -40);
    expect(top.g.pull).not.toBeNull();
    expect(top.end.orbit.incDeg).toBeGreaterThan(5);
    expect(top.end.orbit.incDeg).toBeLessThan(60);
  });
  it('close up, one degree is wider than the screen: still under the pointer', () => {
    const m = orbit({ rp: 7e6, ra: 7e6 }), s = m.at(T), l = Math.hypot(s[0], s[1], s[2]);
    const u = [s[0] / l, s[1] / l, s[2] / l], cam = u.map((x) => x * (l + 5e4));
    const v = viewOf(cam, s, [0, 0, 0], [1, 0, 0, 0, 1, 0, 0, 0, 1], { f: 965, cx: 700, cy: 450 });
    const p = at('craft', m, v), q = project(v, m.point(m.nu(T) + 0.002))!;
    const g = grab('craft', m, T, v, LIM)!;
    let o = m.orbit;
    for (let k = 1; k <= 10; k++) o = dragTo(g, v, { x: p.x + ((q.x - p.x) * k) / 10, y: p.y + ((q.y - p.y) * k) / 10 }, T, true).orbit;
    expect(dist(at('craft', motionOf(o, GM), v), q)).toBeLessThan(1);
  });
});

describe('room for each other', () => {
  it('apart by what they need, the weightier ones least, the held one not at all, and off what is on the map', () => {
    const own = [{ x: 100, y: 100 }, { x: 104, y: 100 }, { x: 100, y: 100 }, { x: 300, y: 100 }];
    const p = spreadOut(own, [6, 2, 1, 1], 30, [{ x: 310, y: 100, r: 40 }]);
    for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) expect(dist(p[i], p[j])).toBeGreaterThan(29);
    expect(dist(p[0], own[0])).toBeLessThan(dist(p[1], own[1]));
    expect(dist(p[3], { x: 310, y: 100 })).toBeGreaterThan(39);
    const held = spreadOut(own, [1, 1e9, 1, 1], 30, [{ x: 104, y: 100, r: 40 }]);
    expect(dist(held[1], own[1])).toBeLessThan(1e-3);
    expect(spreadOut([{ x: 0, y: 0 }, { x: 50, y: 0 }], [1, 1], 30)).toEqual([{ x: 0, y: 0 }, { x: 50, y: 0 }]);
  });
});

describe('the line', () => {
  it('as many dashes as suit its size, on the ellipse', () => {
    expect([10, 2000, 1e9].map(dashCount)).toEqual([64, 128, 2048]);
    const m = orbit(), d = dashes((x) => m.pointE(x), 64);
    expect(d.length % 128).toBe(0);
    for (const p of d) {
      const r = Math.hypot(...p), nu = Math.atan2(p.reduce((a, x, k) => a + x * m.side[k], 0), p.reduce((a, x, k) => a + x * m.peri[k], 0));
      expect(Math.abs(r - Math.hypot(...m.point(nu)))).toBeLessThan(1);
    }
  });
});
