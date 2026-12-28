/** The preset orbits, and the drift they rely on: against known numbers, over time, and against flights in the Rust core. */
import { describe, expect, it } from 'vitest';
import { sandboxSpheres } from './core-ascent';
import { loadTestCore } from './core-test-module';
import { WORLD_FINGERPRINT, launchPlane, launchSite, makePlan, type MissionPlan } from './mission-layer';
import { MISSIONS, initialPlan, launchOf, withLaunch } from './missions';
import { stateFromElements } from './nodes';
import { BODIES, bodyIndex, sourcedEphemeris } from './physics';
import { orbitNormal, planesApart } from './target';
import { startOrbit } from './target-now';
import { presetPlace, spinOf, type PlaceWorld } from './virtual-place';
import { CRITICAL_DEG, choiceFault, defaults, eastward, presetOrbit, presetsFor, stationaryRadius, sunSyncInclination } from './virtual-presets';
import { isSlot, loopLon, overGround, stillIn } from './over-ground';
import { atTime, driftOf, motionOf, orbitThrough, parseOrbit, steadyOrbit, type VirtualOrbit } from './virtual-orbit';

const DAY = 86400, DEG = Math.PI / 180, E = bodyIndex('earth'), earth = BODIES[E];
const turn = (a: number, b: number) => ((a - b + 540) % 360) - 180;
const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

describe('the drift', () => {
  it('700 km at 98.2°: with the Sun; the textbook numbers of a low orbit; none without a bulge or below the ground', () => {
    const r = earth.refRadius + 700e3, d = driftOf({ rp: r, ra: r, incDeg: 98.19 }, earth);
    expect((d.node * DAY) / DEG).toBeCloseTo(0.9856, 2);
    // The Space Station's: about -5° and +3.7° a day.
    const s = earth.refRadius + 415e3, iss = driftOf({ rp: s, ra: s, incDeg: 51.6 }, earth);
    expect((iss.node * DAY) / DEG).toBeCloseTo(-5.0, 1);
    expect((iss.peri * DAY) / DEG).toBeCloseTo(3.7, 1);
    expect(driftOf({ rp: r, ra: 4e7, incDeg: CRITICAL_DEG }, earth).peri / d.node).toBeCloseTo(0, 9);
    expect(driftOf({ rp: 5e6, ra: r, incDeg: 40 }, earth).node).toBe(0);
    expect(driftOf({ rp: 1e7, ra: 1e7, incDeg: 40 }, BODIES[bodyIndex('venus')]).node).toBe(0);
    // On the equator the rate is that of a real circle of this size: the pull there is stronger by 1.5 J2 (R/r)².
    const m = motionOf({ body: 'earth', pole: [0, 0, 1], rp: r, ra: r, incDeg: 0, raanDeg: 0, argPeDeg: 0, nuDeg: 0, epoch: 0 }, earth);
    const real = Math.sqrt((earth.gm / r ** 3) * (1 + 1.5 * earth.j2! * (earth.j2Radius! / r) ** 2));
    expect((((2 * Math.PI) / m.period + m.drift.node + m.drift.peri) / real - 1) * 1e6).toBeLessThan(5);
  });
  it('given at another time, and kept and read back, it is the same orbit all along', () => {
    const o: VirtualOrbit = { body: 'earth', pole: [0, 0, 1], rp: 7e6, ra: 9e6, incDeg: 50, raanDeg: 10, argPeDeg: 350, nuDeg: 70, epoch: 5e8 };
    const m = motionOf(o, earth), later = motionOf(parseOrbit(JSON.parse(JSON.stringify(atTime(m, 5e8 + 7 * DAY))), () => true)!, earth);
    expect(Math.abs(turn(later.orbit.raanDeg, 10))).toBeGreaterThan(20);
    for (const t of [5e8, 5e8 + 7 * DAY, 5e8 + 30 * DAY]) m.at(t).slice(0, 3).forEach((x, k) => expect(Math.abs(x - later.at(t)[k])).toBeLessThan(1));
    // The plane read off its state is the plane it is drawn in.
    const now = motionOf(atTime(m, 5e8 + 3 * DAY), earth);
    expect(planesApart(orbitNormal(m.at(5e8 + 3 * DAY))!, now.normal)).toBeLessThan(1e-6);
  });
  it('choices that cannot be, and a longitude past the date line', () => {
    for (const [k, x] of [['lon', -360], ['lon', 200], ['alt', -5], ['inc', 0.1], ['inc', 90]] as const) expect(choiceFault(k, x), `${k} ${x}`).toBeNull();
    for (const [k, x] of [['lon', 400], ['inc', 0], ['inc', 91]] as const) expect(choiceFault(k, x), `${k} ${x}`).not.toBeNull();
    expect([180, 181, 190.5, -179, -180, -181.25, 0].map(eastward)).toEqual([180, -179, -169.5, -179, 180, 178.75, 0]);
  });
});

const engine = await loadTestCore();
describe.skipIf(!engine)('with the core: its ephemeris, its spheres, its flights', { timeout: 120_000 }, () => {
  const eph = sourcedEphemeris((k) => { engine!.ensureChunk(k); return engine!.chunk(k)!; });
  const soi = new Map(sandboxSpheres()!.map((x) => [x.body, x.radius]));
  const plan = initialPlan(MISSIONS.find((m) => m.id === 'sandbox')!, WORLD_FINGERPRINT);
  const launch = launchOf(plan)!, T = startOrbit(plan).t;
  const world: PlaceWorld = {
    plan, t: T, craft: null, reach: (i) => (BODIES[i].id === 'sun' ? 9e12 : soi.get(BODIES[i].id) ?? 0),
    bodies: (t, which, p, v) => { eph.evaluateBodies(t, which, p, v); return true; },
  };
  const at = (id: string) => presetPlace(world, bodyIndex(id));
  const P = at('earth');
  const load = (id: string, v: object = {}, p = P) => presetOrbit(p, id, { ...defaults(presetsFor(p).find((x) => x.id === id)!), ...v })!;
  /** East longitude under the craft. */
  const lon = (o: VirtualOrbit, t: number) => {
    const i = bodyIndex(o.body), { pole, meridian } = spinOf(i, t), s = motionOf(o, BODIES[i]).at(t);
    const y = [pole[1] * meridian![2] - pole[2] * meridian![1], pole[2] * meridian![0] - pole[0] * meridian![2], pole[0] * meridian![1] - pole[1] * meridian![0]];
    return Math.atan2(dot(s, y), dot(s, meridian!)) / DEG;
  };
  /** The way to the Sun from Earth. */
  const sunward = (t: number) => { const p = new Float64Array(6); eph.evaluateBodies(t, [bodyIndex('sun'), E], p, new Float64Array(6)); return [p[0] - p[3], p[1] - p[4], p[2] - p[5]]; };

  it('geostationary: 42,164 km, over the longitude it was given for a year', () => {
    const o = load('stationary', { lon: -30 });
    expect(Math.abs(o.rp - 42164.2e3)).toBeLessThan(1e3);
    expect([o.rp, o.incDeg]).toEqual([o.ra, 0]);
    for (const d of [0, 0.3, 10, 365]) expect(Math.abs(turn(lon(o, T + d * DAY), -30)), `day ${d}`).toBeLessThan(0.05);
    expect(presetsFor(P).find((x) => x.id === 'stationary')!.choices[0].value).toBe(Math.round(launchSite(launch.site).lonDeg));
  });
  it('sun-synchronous: 98.2° at 700 km; its plane goes round with the mean Sun, for a year', () => {
    const o = load('sun-sync');
    expect(Math.abs(o.incDeg - 98.19)).toBeLessThan(0.03);
    expect((motionOf(o, earth).drift.node * DAY) / DEG).toBeCloseTo(0.9856, 3);
    const hour = (t: number) => 12 + turn(atTime(motionOf(o, earth), t).raanDeg, presetPlace({ ...world, t, plan: { ...plan, start: { kind: 'state', center: 'mars', state: [4e6, 0, 0, 0, 3e3, 0] } } as MissionPlan }, E).sun!.angleDeg) / 15;
    for (const d of [0, 91, 182, 365]) expect(Math.abs(hour(T + d * DAY) - 10.5), `day ${d}`).toBeLessThan(0.02);
    // The mean Sun against the real one: the equation of time and the tilt of the way, never more than 17 minutes.
    const s = sunward(T), { pole } = spinOf(E, T), flat = s.map((x, k) => x - dot(s, pole) * pole[k]), node = motionOf(o, earth).node;
    const x = [pole[1] * flat[2] - pole[2] * flat[1], pole[2] * flat[0] - pole[0] * flat[2], pole[0] * flat[1] - pole[1] * flat[0]];
    expect(Math.abs(12 + Math.atan2(dot(node, x), dot(node, flat)) / DEG / 15 - 10.5)).toBeLessThan(17 / 60);
    expect(presetOrbit(P, 'sun-sync', { alt: 7000, hour: 10.5 })).toBeNull(); // (too high for the bulge)
    expect(sunSyncInclination(P, earth.refRadius + 5000e3)).toBeGreaterThan(130);
  });
  it('Molniya: 63.4°, half a day, its periapsis stays in the south; semi-synchronous likewise at 55°', () => {
    const o = load('molniya'), m = motionOf(o, earth);
    expect(o.incDeg).toBeCloseTo(63.435, 3);
    expect(Math.abs(m.period - 86164.1 / 2)).toBeLessThan(30);
    expect(atTime(m, T + 1000 * DAY).argPeDeg).toBeCloseTo(270, 6);
    expect(Math.abs((o.ra - earth.refRadius) / 1e3 - 39_750)).toBeLessThan(100);
    const g = load('semi-sync');
    expect(Math.abs(g.ra - 26_560e3)).toBeLessThan(5e3);
    // Twice round for one turn of Earth under the plane: the same track every day.
    for (const x of [o, g]) {
      const q = motionOf(x, earth), turnTime = (2 * Math.PI) / (P.spin - q.drift.node);
      for (const n of [1, 30]) expect(Math.abs(turn(lon(x, T + n * turnTime), lon(x, T)))).toBeLessThan(0.05);
    }
  });
  it('inclined geosynchronous: a figure eight centered on its longitude, the same a year on', () => {
    for (const [L, inc] of [[-81, 55], [100, 20]] as const) {
      const o = load('inclined-sync', { lon: L, inc }), m = motionOf(o, earth);
      expect([o.incDeg, o.rp]).toEqual([inc, o.ra]);
      expect(Math.abs(o.rp - 42_164e3)).toBeLessThan(10e3);
      for (const d of [0, 365]) {
        const xs = Array.from({ length: 48 }, (_, k) => turn(lon(o, T + d * DAY + (k * m.period) / 48), L)), lo = Math.min(...xs), hi = Math.max(...xs);
        expect(Math.abs(lo + hi), `day ${d}`).toBeLessThan(0.3);
        // As wide as the textbook has it: tan² (i/2) is the sine of half of it.
        expect(Math.abs(hi - Math.asin(Math.tan((inc * DEG) / 2) ** 2) / DEG)).toBeLessThan(0.3);
      }
      expect(turn(loopLon(m, T + 1e5, spinOf(E, T + 1e5))!, L)).toBeCloseTo(0, 1);
      expect(stillIn(m, P.spin, null)).toBe('surface');
    }
    expect(presetOrbit(P, 'inclined-sync', { lon: 0, inc: 0 })).toBeNull();
  });
  it('Tundra: a day, 63.4°, its apoapsis over its longitude in the north for a year; two thirds of the day north of the equator', () => {
    const o = load('tundra', { lon: 20 }), m = motionOf(o, earth), { pole } = spinOf(E, T);
    expect([o.incDeg, o.argPeDeg, (o.ra - o.rp) / (o.ra + o.rp)]).toEqual([CRITICAL_DEG, 270, expect.closeTo(0.25, 9)]);
    for (const k of [0, 365]) {
      const top = m.when(2 * Math.PI * Math.round(k * (P.spin * DAY / 2 / Math.PI)) + Math.PI);
      expect(Math.abs(turn(lon(o, top), 20)), `day ${k}`).toBeLessThan(0.1);
      expect(Math.asin(dot(m.at(top), pole) / o.ra) / DEG).toBeCloseTo(63.43, 1);
    }
    const north = Array.from({ length: 1000 }, (_, k) => dot(m.at(T + (k * m.period) / 1000), pole) > 0).filter(Boolean).length / 1000;
    expect(north).toBeGreaterThan(0.64);
    expect(turn(loopLon(m, T + 1e5, spinOf(E, T + 1e5))!, 20)).toBeCloseTo(0, 1);
    expect(stillIn(m, P.spin, null)).toBe('surface');
    // Both planes are ones the launch reaches.
    for (const id of ['tundra', 'inclined-sync']) expect(Math.abs(Math.asin(dot(motionOf(load(id), earth).normal, launchPlane(launchSite(launch.site), launch.time, 90).up)) / DEG)).toBeLessThan(0.01);
  });
  it('graveyard: 300 km over the stationary orbit, drifting west, and holding still nowhere over the ground', () => {
    const o = load('graveyard'), m = motionOf(o, earth), g = overGround(m, T, spinOf(E, T))!;
    expect(o.rp - load('stationary').rp).toBeCloseTo(300e3, 3);
    expect([o.incDeg, o.ra]).toEqual([0, o.rp]);
    expect(g.dayDeg).toBeCloseTo(-3.83, 1);
    expect(stillIn(m, P.spin, P.sun!.rate)).toBe('inertial');
    expect([isSlot(g), loopLon(m, T, spinOf(E, T))]).toEqual([false, null]);
  });
  it('free planes are the launch\'s: its own, or one it reaches with another azimuth at the same time', () => {
    const own = startOrbit(plan).normal!;
    for (const id of ['low', 'transfer']) expect(planesApart(motionOf(load(id), earth).normal, own), id).toBeLessThan(0.01);
    const site = launchSite(launch.site), up = launchPlane(site, launch.time, 90).up;
    for (const id of ['polar', 'semi-sync', 'molniya']) {
      const o = load(id);
      // Through the site at liftoff, so an azimuth does it.
      expect(Math.abs(Math.asin(dot(motionOf(o, earth).normal, up)) / DEG), id).toBeLessThan(0.01);
    }
    const t = load('transfer');
    expect(t.rp).toBeCloseTo(earth.refRadius + launch.altitudeM, 3);
    expect(t.ra).toBeCloseTo(load('stationary').ra, 3);
    // Another liftoff, another node.
    const later = withLaunch(plan, { ...launch, time: launch.time + 6 * 3600 });
    expect(Math.abs(turn(presetPlace({ ...world, plan: later }, E).plane!.raanDeg, P.plane!.raanDeg))).toBeGreaterThan(80);
  });
  it('around other bodies: what there is, and nothing else', () => {
    const ids = (b: string) => presetsFor(at(b)).map((x) => x.id);
    expect(ids('earth')).toEqual(['stationary', 'inclined-sync', 'sun-sync', 'low', 'polar', 'transfer', 'tundra', 'semi-sync', 'molniya', 'graveyard']);
    expect(ids('mars')).toEqual(['stationary', 'inclined-sync', 'sun-sync', 'low', 'polar', 'transfer']);
    expect(ids('sun')).toEqual([]);
    for (const b of BODIES) for (const x of presetsFor(at(b.id))) {
      const p = at(b.id), o = presetOrbit(p, x.id, defaults(x))!;
      expect(o.rp, `${b.id} ${x.id}`).toBeGreaterThan(b.refRadius + p.air);
      expect(o.ra).toBeLessThan(p.reach);
      expect(parseOrbit(JSON.parse(JSON.stringify(o)), () => true)).not.toBeNull();
    }
    // No place in the sky of a moon stands still but its planet's, outside its sphere.
    for (const b of BODIES.filter((x) => x.parentId)) expect(stationaryRadius(at(b.id)), b.id).toBeNull();
    for (const b of ['mercury', 'venus', 'pluto']) for (const x of ['stationary', 'inclined-sync']) expect(ids(b)).not.toContain(x);
    for (const b of ['mercury', 'venus', 'uranus', 'titan']) expect(ids(b)).not.toContain('sun-sync');
    expect(stationaryRadius(at('mars'))! / 1e3).toBeCloseTo(20_428, -1);
    const mars = at('mars'), sync = presetOrbit(mars, 'sun-sync', { alt: 300, hour: 15 })!;
    expect(Math.abs(sync.incDeg - 92.6)).toBeLessThan(0.2); // (Mars Reconnaissance Orbiter: about 93°)
    expect((motionOf(sync, BODIES[bodyIndex('mars')]).drift.node * DAY) / DEG).toBeCloseTo(0.524, 2);
    const over = presetOrbit(mars, 'stationary', { lon: 137 })!;
    for (const d of [0, 100]) expect(Math.abs(turn(lon(over, T + d * DAY), 137))).toBeLessThan(0.05);
  });

  /** A flight that coasts from a state for five days, against virtual orbits made from it. */
  const fly = (perKm: number, apoKm: number, incDeg: number) => {
    const pole = P.pole, st = stateFromElements(earth.gm, earth.refRadius, pole, { periAlt: perKm * 1e3, apoAlt: apoKm * 1e3, incDeg, raanDeg: 40, argPeDeg: 270, trueAnomalyDeg: 50 });
    engine!.replayFull(makePlan({
      data: WORLD_FINGERPRINT, epoch: T, duration: 5 * DAY, rtol: 1e-11, start: { kind: 'state', center: 'earth', state: Array.from(st) as [number, number, number, number, number, number] },
      spacecraft: { wetMass: 100, dryMass: 90, engines: [{ thrust: 1, isp: 300 }] }, burns: [],
    }), 'sandbox', null, 1);
    const x = engine!.relative(E, T, T + 5 * DAY, 4000), rows = Array.from({ length: x.length / 7 }, (_, k) => x.slice(7 * k, 7 * k + 7));
    const through = orbitThrough('earth', earth.gm, pole, Array.from(st), T)!, steady = steadyOrbit('earth', earth, pole, Array.from(st), T)!;
    /** The worst on day d: apart, km, and the angle between the planes. */
    const worst = (o: VirtualOrbit, bulge: boolean, d: number) => {
      const m = motionOf(o, bulge ? earth : earth.gm);
      let km = 0, deg = 0;
      for (const r of rows) if (r[0] > T + (d - 1) * DAY && r[0] <= T + d * DAY) {
        const q = m.at(r[0]), c = r.subarray(1);
        km = Math.max(km, Math.hypot(c[0] - q[0], c[1] - q[1], c[2] - q[2]) / 1e3);
        deg = Math.max(deg, planesApart(orbitNormal(c)!, orbitNormal(q)!));
      }
      return { km: Math.round(km), deg: +deg.toFixed(2) };
    };
    return { fixed: (d: number) => worst(through, false, d), turning: (d: number) => worst(through, true, d), steady: (d: number) => worst(steady, true, d) };
  };
  // (On day 5 in physics model 6, apart at worst: 200x210 km at 28.4°, 7,012 km fixed, 5,328 km turning through one state, 104 km
  // through its average; 400 km at 51.6°, the README's figures, 2,743, 1,369 and 50 km.)
  it('a real flight keeps to the drifting orbit, and leaves the fixed one', () => {
    for (const [a, b, i] of [[200, 210, 28.4], [400, 400, 51.6], [700, 700, 98.19], [600, 39750, 63.4]] as const) {
      const f = fly(a, b, i);
      expect(f.steady(5).deg).toBeLessThan(0.15);
      if (b < 1000) {
        expect(f.fixed(5).deg).toBeGreaterThan(4);
        expect(f.fixed(5).km).toBeGreaterThan(1500);
        expect(f.steady(5).km).toBeLessThan(120);
      } else expect(f.steady(5).km).toBeLessThan(f.fixed(5).km);
    }
  });
});
