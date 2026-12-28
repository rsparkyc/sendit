/** Several ships on a virtual orbit and the phasing orbit that drops them off (#280): spacing, what is offered, and what a whole deployment is off by. */
import { describe, expect, it } from 'vitest';
import { BODIES, bodyIndex } from './physics';
import { planeBasis } from './orbit-elements';
import { planesApart } from './target';
import { roomOf } from './virtual-place';
import { MAX_SHIPS, atTime, motionOf, parseOrbit, type VirtualOrbit } from './virtual-orbit';
import { ahead, inSlot, isPhasing, keepSet, phasingOf, slotOf, withShips, type Phasing } from './virtual-slots';

const E = bodyIndex('earth'), earth = BODIES[E], R = earth.refRadius, DAY = 86400, T0 = 8.5e8;
const POLE = planeBasis([0.002, -0.001, 1]).z;
const SOI: Record<string, number> = { earth: 9.2e8, moon: 6.6e7, mars: 5.8e8 };
const room = roomOf(E, (i) => SOI[BODIES[i].id] ?? 0);
const base: VirtualOrbit = { body: 'earth', pole: POLE, rp: 42_164e3, ra: 42_164e3, incDeg: 0, raanDeg: 0, argPeDeg: 0, nuDeg: 77, epoch: T0 };
const kinds: Record<string, VirtualOrbit> = {
  geo: base,
  gps: { ...base, rp: 26_560e3, ra: 26_560e3, incDeg: 55, raanDeg: 40 },
  molniya: { ...base, rp: R + 600e3, ra: R + 39_754e3, incDeg: 63.435, raanDeg: 40, argPeDeg: 270 },
  tundra: { ...base, rp: 31_620e3, ra: 52_700e3, incDeg: 63.435, raanDeg: 200, argPeDeg: 270 },
  low: { ...base, rp: R + 550e3, ra: R + 550e3, incDeg: 53, raanDeg: 10, argPeDeg: 30 },
  sync: { ...base, rp: R + 700e3, ra: R + 700e3, incDeg: 98.19, raanDeg: 300 },
};
const at = (o: VirtualOrbit) => motionOf(o, earth);
const far = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

describe('slots', () => {
  it('evenly apart in time on any ellipse, and still so a year on', () => {
    for (const [name, one] of Object.entries(kinds)) for (const n of [2, 3, 7, MAX_SHIPS]) {
      const o = withShips(one, n), T = at(o).period;
      for (let k = 1; k <= n; k++) {
        const m = at(inSlot(o, k));
        for (const t of [T0, T0 + 365 * DAY]) {
          // Where this one is, slot 1 is so much later: seen on the ellipse as it is at one time.
          const E1 = at(atTime(at(inSlot(o, 1)), t)), Ek = at(atTime(m, t));
          const M = (q: typeof m) => q.E(t) - q.e * Math.sin(q.E(t));
          const d = (M(Ek) - M(E1)) / (2 * Math.PI) - (k - 1) / n;
          expect(Math.abs(d - Math.round(d)) * T, `${name} ${k}/${n}`).toBeLessThan(1e-3); // s
        }
      }
    }
    // On a circle that is even in angle.
    expect(inSlot(withShips(base, 3), 2).nuDeg).toBeCloseTo(197, 9);
  });
  it('targeting another slot moves no ship, and round again is where it was', () => {
    const o = withShips(kinds.molniya, 5);
    expect(slotOf(o)).toBe(1);
    let q = o;
    for (const k of [3, 5, 2, 1]) q = inSlot(q, k);
    expect(far(at(q).at(T0 + 5e5), at(o).at(T0 + 5e5))).toBeLessThan(0.1);
    expect(inSlot(o, 4)).toEqual({ ...ahead(o, 3 / 5), slot: 4 });
  });
  it('the number of ships: the targeted one stays, one is as an orbit always was', () => {
    const o = inSlot(withShips(base, 6), 5);
    expect(withShips(o, 3)).toEqual({ ...o, ships: 3, slot: 3 });
    expect(withShips({ ...o, phase: { way: 'in', from: T0, aimed: false } }, 1)).toEqual({ ...base, nuDeg: o.nuDeg });
    expect(keepSet(kinds.gps, base, T0)).toBe(kinds.gps);
    expect(keepSet(kinds.gps, { ...o, phase: { way: 'in', from: 0, aimed: true } }, T0)).toEqual({ ...kinds.gps, ships: 6, slot: 5, phase: { way: 'in', from: T0, aimed: true } });
  });
  it('kept and read back; what was kept without a number is one ship, and what is odd is left out', () => {
    const read = (v: object) => parseOrbit(JSON.parse(JSON.stringify(v)), () => true)!;
    const o: VirtualOrbit = { ...inSlot(withShips(base, 4), 3), phase: { way: 'out', from: T0, aimed: true } };
    expect(read(o)).toEqual(o);
    expect(read(base)).toEqual(base);
    expect('ships' in read(base)).toBe(false);
    for (const bad of [{ ships: 1 }, { ships: 2.5 }, { ships: MAX_SHIPS + 1 }, { slot: 5 }, { slot: 0 }, { ships: '4' }]) expect(read({ ...o, ...bad }), JSON.stringify(bad)).toEqual({ ...base, nuDeg: o.nuDeg });
    for (const phase of [{ way: 'up', from: 0, aimed: true }, { way: 'in' }, 3, null]) expect(read({ ...o, phase })).toEqual(inSlot(withShips(base, 4), 3));
  });
});

/** Over a whole deployment, at each return: how far the slot due there is from the carrier, m, and how fast, against `dv`, they pass. */
function deploy(o: VirtualOrbit, p: Phasing): { m: number; along: number; dv: number }[] {
  return p.order.map((k, i) => {
    const t = p.first + i * p.motion.period, c = p.motion.at(t), s = at(inSlot(o, k)).at(t), d = [0, 1, 2].map((q) => c[q] - s[q]);
    const v = Math.hypot(s[3], s[4], s[5]);
    return { m: Math.hypot(...d), along: Math.abs(d[0] * s[3] + d[1] * s[4] + d[2] * s[5]) / v, dv: Math.hypot(c[3] - s[3], c[4] - s[4], c[5] - s[5]) };
  });
}

describe('the phasing orbit', () => {
  it('each time round, the next slot is there: every slot once, and how far off by the last', () => {
    const off: Record<string, number> = {};
    for (const [name, one] of Object.entries(kinds)) for (const n of [2, 3, 4, 6, 12]) for (const way of ['in', 'out'] as const) {
      const o = withShips(one, n), p = phasingOf(at(o), way, T0 + 12345, room);
      if (!isPhasing(p)) continue;
      expect([...p.order].sort((a, b) => a - b)).toEqual(Array.from({ length: n }, (_, k) => k + 1));
      expect(p.first).toBeGreaterThanOrEqual(T0 + 12345);
      expect(p.first - T0 - 12345).toBeLessThan(at(o).period / n + 1e-3);
      const share = (way === 'in' ? n - 1 : n + 1) / n;
      expect(p.motion.period / at(o).period / share, `${name} ${n} ${way}`).toBeCloseTo(1, 2);
      const xs = deploy(o, p), m = at(o);
      off[`${name} ${n} ${way}`] = Math.round(xs[n - 1].m);
      expect(xs[0].m).toBeLessThan(1);
      // Along the orbit it is there; what is left is the planes, which the bulge turns apart, for every revolution alike.
      for (const x of xs) expect(x.along, `${name} ${n} ${way}`).toBeLessThan(300);
      const last = p.first + (n - 1) * p.motion.period;
      expect(planesApart(at(atTime(p.motion, last)).normal, at(atTime(m, last)).normal)).toBeCloseTo(p.apartDeg, 2);
      const tilt = Math.abs(p.motion.drift.node - m.drift.node) * p.motion.period * Math.sin((o.incDeg * Math.PI) / 180) * o.rp;
      for (const [i, x] of xs.entries()) expect(x.m, `${name} ${n} ${way}`).toBeLessThan(1.05 * tilt * i + 300);
      expect(Math.abs(xs[0].dv - p.dv)).toBeLessThan(0.02);
    }
    expect(Object.keys(off).length).toBeGreaterThan(30);
  });
  it('without a bulge it is exact', () => {
    for (const one of Object.values(kinds)) for (const way of ['in', 'out'] as const) {
      const m = motionOf(withShips(one, 5), earth.gm), p = phasingOf(m, way, T0, { floor: 0, radius: 0, reach: 1e12, moons: [] }) as Phasing;
      expect(p.motion.period / m.period).toBeCloseTo(way === 'in' ? 0.8 : 1.2, 12);
      for (const [i, k] of p.order.entries()) expect(far(p.motion.at(p.first + i * p.motion.period), motionOf(inSlot(m.orbit, k), earth.gm).at(p.first + i * p.motion.period))).toBeLessThan(1);
    }
  });
  it('against the numbers: three from an inner orbit under the geostationary one', () => {
    const p = phasingOf(at(withShips(base, 3)), 'in', T0, room) as Phasing;
    // a = 42164 (2/3)^(2/3) = 32177 km: 22,191 km at its lowest; 3074.7 m/s against 2553.4.
    expect(p.motion.orbit.rp / 1e3).toBeCloseTo(22_191, -1);
    expect(p.motion.orbit.ra).toBeCloseTo(base.ra, 0);
    expect(p.dv).toBeCloseTo(521, -1);
    expect(p.motion.period / 3600).toBeCloseTo(15.96, 1);
  });
  it('only where there is room, and why not', () => {
    const say = (o: VirtualOrbit, n: number, r = room) => (['in', 'out'] as const).map((w) => { const p = phasingOf(at(withShips(o, n)), w, T0, r); return isPhasing(p) ? 'yes' : p.why; });
    expect(say(kinds.geo, 3)).toEqual(['yes', 'yes']);
    expect(say(kinds.low, 3)).toEqual(['surface', 'yes']);
    expect(say(kinds.low, 19)).toEqual(['air', 'yes']); // (490 km down from 550)
    expect(say(kinds.low, 24)).toEqual(['yes', 'yes']);
    expect(say({ ...base, rp: 1.6e8, ra: 1.6e8 }, 2)).toEqual(['yes', 'moon']);
    expect(say({ ...base, rp: 8.9e8, ra: 8.9e8 }, 24)).toEqual(['yes', 'sphere']);
    expect(say(kinds.low, 2, { ...room, reach: 7.5e6 })).toEqual(['surface', 'sphere']); // (neither)
    // A Molniya's perigee is the touching point, so both are clear of the air.
    expect(say(kinds.molniya, 3)).toEqual(['yes', 'yes']);
  });
  it('is turned with the orbit: on a circle the touching point is where its periapsis is put', () => {
    const o = withShips({ ...kinds.gps, argPeDeg: 120, nuDeg: 0 }, 3), p = phasingOf(at(o), 'out', T0, room) as Phasing;
    expect(p.first).toBeCloseTo(T0, 3);
    expect(p.order).toEqual([1, 3, 2]);
    expect((phasingOf(at(o), 'in', T0, room) as Phasing).order).toEqual([1, 2, 3]);
    expect(far(p.motion.at(T0), at(o).point(0))).toBeLessThan(1);
  });
});
