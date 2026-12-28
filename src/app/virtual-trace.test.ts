/** The virtual orbit in each frame of the map: its path, what holds still where, the frame that turns with the Sun, and a real flight's drift. */
import { describe, expect, it } from 'vitest';
import { sandboxSpheres } from './core-ascent';
import { loadTestCore } from './core-test-module';
import { sameView } from './frame-switch';
import { computeFrame, frameExplain, frameKey, frameLabel, newFrameState, parseFrameKey, toFrame, type FrameSpec } from './frames';
import { newNodeFrame } from './ground';
import { WORLD_FINGERPRINT, makePlan } from './mission-layer';
import { MISSIONS, initialPlan } from './missions';
import { stateFromElements } from './nodes';
import { bodyOrientation, displayPole } from './orientation';
import { driftText, isSlot, lonText, nearSlot, overGround, repeats, slowOverGround, stillIn } from './over-ground';
import { frameAt, type FrameContext } from './paths';
import { BODIES, BODY_GM, bodyIndex, sourcedEphemeris } from './physics';
import { hasSunFrame, sunRate, sunwardAxes } from './sun-frame';
import { startOrbit } from './target-now';
import { planesApart } from './target';
import { atTime, motionOf, setEnd, tilt, type Motion, type VirtualOrbit } from './virtual-orbit';
import { groundOf, presetPlace, spinOf, type PlaceWorld } from './virtual-place';
import { defaults, presetOrbit, presetsFor } from './virtual-presets';
import { measure, shapeOf, traceDashes, tracer } from './virtual-trace';

const DAY = 86400, DEG = Math.PI / 180, E = bodyIndex('earth'), SUN = bodyIndex('sun'), MOON = bodyIndex('moon'), MARS = bodyIndex('mars');
const id = (i: number) => BODIES[i].id;
const far = (a: ArrayLike<number>, b: ArrayLike<number>) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const away = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);

it('frame keys: the one turning with the Sun goes there and back, the old ones still open, and only bodies that have it are given it', () => {
  const kinds: FrameSpec[] = [{ kind: 'barycentric' }, { kind: 'inertial', center: E }, { kind: 'surface', center: MARS }, { kind: 'rotating', center: E, secondary: MOON }, { kind: 'sunward', center: E }];
  expect(kinds.map((f) => frameKey(f, id))).toEqual(['bary', 'in:earth', 'fix:mars', 'rot:earth:moon', 'sun:earth']);
  for (const f of kinds) expect(parseFrameKey(frameKey(f, id), bodyIndex)).toEqual(f);
  for (const bad of ['sun:', 'sun:nowhere', 'sun:earth:moon']) expect(parseFrameKey(bad, bodyIndex)).toBeNull();
  const f: FrameSpec = { kind: 'sunward', center: E }, name = (i: number) => BODIES[i].name;
  expect(frameLabel(f, name)).toBe("Rotating with the Sun, Earth's north pole up");
  expect(frameExplain(f, name)).toContain('sun-synchronous');
  expect(['earth', 'moon', 'mars', 'mercury', 'jupiter', 'saturn'].map((x) => hasSunFrame(bodyIndex(x)))).toEqual(Array(6).fill(true));
  expect(['sun', 'uranus', 'pluto'].map((x) => hasSunFrame(bodyIndex(x)))).toEqual([false, false, false]);
  // A burn added in it is about its body's orbit, as in the fixed one.
  expect(newNodeFrame(f, 'moon', () => true)).toEqual({ kind: 'orbital', body: 'earth' });
});

it('in words', () => {
  expect([-81, 279, 58.04, 0, 180, -180, -0.04].map((x) => lonText(x))).toEqual(['81.0° W', '81.0° W', '58.0° E', '0.0°', '180.0°', '180.0°', '0.0°']);
  expect([1.24, -0.6, 0.04].map(driftText)).toEqual(['1.2° a day east', '0.6° a day west', 'less than 0.1° a day']);
});

it('going to another frame keeps the side in view, and finds daylight where the Sun has a side', () => {
  const I = [1, 0, 0, 0, 1, 0, 0, 0, 1], quarter = [0, 1, 0, -1, 0, 0, 0, 0, 1]; // (its x along the old y)
  expect(sameView([1, 0, 1], I, quarter, false)).toEqual({ azimuth: -Math.PI / 2, elevation: expect.closeTo(Math.PI / 4, 12) as number });
  expect(sameView([1, 0.2, 0], I, I, true).azimuth).toBeCloseTo(Math.atan2(0.2, 1), 12);
  expect(sameView([-1, 0.2, 0], I, I, true).azimuth / DEG).toBeCloseTo(65, 9);
  expect(sameView([-1, -0.2, 0], I, I, true).azimuth / DEG).toBeCloseTo(-65, 9);
});

const engine = await loadTestCore();
describe.skipIf(!engine)('with the core: its ephemeris, its flights', { timeout: 120_000 }, () => {
  const eph = sourcedEphemeris((k) => { engine!.ensureChunk(k); return engine!.chunk(k)!; });
  const soi = new Map(sandboxSpheres()!.map((x) => [x.body, x.radius])), n = BODIES.length, every = BODIES.map((_, i) => i);
  const plan = initialPlan(MISSIONS.find((m) => m.id === 'sandbox')!, WORLD_FINGERPRINT), T = startOrbit(plan).t;
  const some = (t: number, which: ArrayLike<number>, p: Float64Array, v: Float64Array) => { eph.evaluateBodies(t, which, p, v); return true; };
  const world: PlaceWorld = { plan, t: T, craft: null, reach: (i) => (i === SUN ? 9e12 : soi.get(id(i)) ?? 0), bodies: some };
  const ctx: FrameContext = { count: n, gm: BODY_GM, evaluate: (t, p, v) => some(t, every, p, v), orient: bodyOrientation, pole: (b, out) => displayPole(b, T, out), sunward: sunwardAxes };
  const trace = (spec: FrameSpec, body = E) => tracer(ctx, spec, body, some);
  const preset = (what: string, body = E, v: object = {}): Motion => {
    const p = presetPlace(world, body);
    return motionOf(presetOrbit(p, what, { ...defaults(presetsFor(p).find((x) => x.id === what)!), ...v })!, BODIES[body]);
  };
  const FRAMES: FrameSpec[] = [
    { kind: 'barycentric' }, { kind: 'inertial', center: E }, { kind: 'inertial', center: SUN }, { kind: 'inertial', center: MOON }, { kind: 'surface', center: E }, { kind: 'surface', center: MARS },
    { kind: 'rotating', center: E, secondary: SUN }, { kind: 'rotating', center: E, secondary: MOON }, { kind: 'rotating', center: SUN, secondary: E }, { kind: 'sunward', center: E }, { kind: 'sunward', center: MARS },
  ];

  it("the path is the flight line's rule, exactly: each place turned with the frame of its own time, in every kind of frame", () => {
    for (const [what, body] of [['molniya', E], ['low', MARS]] as const) for (const spec of FRAMES) {
      const m = preset(what, body), tr = trace(spec, body), p = new Float64Array(3 * n), v = new Float64Array(3 * n);
      for (const dt of [0, 5000, 3 * DAY]) {
        const t = T + dt, fs = newFrameState(), q = [0, 0, 0];
        some(t, every, p, v);
        computeFrame(spec, { count: n, pos: p, vel: v, gm: BODY_GM, t, orient: bodyOrientation, pole: ctx.pole, sunward: sunwardAxes }, fs);
        const s = m.at(t), x = [0, 1, 2].map((k) => p[3 * body + k] + s[k]);
        toFrame(fs, x, 0, q, 0);
        // (Left out of the sum where it cancels, the body's own place costs nothing: about it, only rounding at 1 au is between them.)
        expect(far(tr.at(m.when(m.E(t)), m.onward(m.E(t)))!, q), `${what} ${frameKey(spec, id)} +${dt}`).toBeLessThan(1e-2);
      }
      // And the dashes are pieces of it, from the craft on.
      const shape = shapeOf(m, T, tr);
      if (shape.span) {
        const d = traceDashes(m, T, shape, tr, 64, 6).flat();
        expect(d.length).toBeGreaterThan(60);
        expect(measure(m, T, shape, tr, [0, 0, 0])!.rev).toBeGreaterThan(0);
        for (const q of [d[0], d[1], d[d.length - 1]]) {
          // (As near to one of 4000 places along it as they are to each other: from another turning body's ground it is an astronomical unit wide.)
          let least = Infinity, gap = 0, last: ArrayLike<number> | null = null;
          for (let k = 0; k <= 4000; k++) {
            const x = m.E(T) + (shape.span * k) / 4000, y = Array.from(tr.at(m.when(x), m.onward(x))!), d = far(y, q);
            if (d < least) { least = d; gap = last ? far(y, last) : Infinity; }
            last = y;
          }
          expect(least, `${what} ${frameKey(spec, id)}`).toBeLessThanOrEqual(gap);
        }
      }
    }
  });

  it('over the ground: geostationary is one point for a day, Molniya and GPS close after one turn, and Mars has its own', () => {
    const still = (m: Motion, body: number) => { const tr = trace({ kind: 'surface', center: body }, body), a = tr.at(T, m.at(T))!; return Math.max(...[0.1, 0.25, 0.5, 0.77, 1].map((d) => far(tr.at(T + d * DAY, m.at(T + d * DAY))!, a))); };
    expect(still(preset('stationary'), E)).toBeLessThan(200); // m, of 42,164 km
    expect(still(preset('stationary', MARS), MARS)).toBeLessThan(200);
    expect(still(preset('low'), E)).toBeGreaterThan(5e6);
    const ground = trace({ kind: 'surface', center: E });
    for (const what of ['molniya', 'semi-sync']) {
      const m = preset(what), s = shapeOf(m, T, ground), from = m.E(T), at = (E1: number) => ground.at(m.when(E1), m.onward(E1))!;
      expect(s).toMatchObject({ kind: 'path', closed: true });
      expect(s.span).toBeCloseTo(4 * Math.PI, 9);
      expect(far(at(from + s.span), at(from)) / 1e3, what).toBeLessThan(20); // km
      expect(far(at(from + s.span / 2), at(from))).toBeGreaterThan(5e6); // (the other loop)
    }
  });

  it('what is drawn: one line where path and ring are the same, a path where the frame turns, a trail where the body goes', () => {
    const kind = (what: string, spec: FrameSpec, body = E) => shapeOf(preset(what, body), T, trace(spec, body));
    const ground: FrameSpec = { kind: 'surface', center: E }, line: FrameSpec = { kind: 'rotating', center: E, secondary: SUN }, sun: FrameSpec = { kind: 'sunward', center: E };
    for (const what of ['stationary', 'sun-sync', 'low', 'molniya', 'transfer']) {
      for (const f of [{ kind: 'inertial', center: E }, line, sun] as FrameSpec[]) expect(kind(what, f).kind, `${what} ${f.kind}`).toBe('ring');
      expect(kind(what, ground).kind, what).toBe('path');
      for (const f of [{ kind: 'inertial', center: SUN }, { kind: 'barycentric' }, { kind: 'inertial', center: MOON }] as FrameSpec[]) expect(kind(what, f).kind).toBe('trail');
    }
    expect(kind('low', ground)).toMatchObject({ closed: false, span: 6 * Math.PI });
    expect(kind('transfer', ground).closed).toBe(false);
    expect(kind('stationary', { kind: 'rotating', center: E, secondary: MOON }).kind).toBe('path');
    // Far out over a turning ground the ground's turns are counted, not the orbit's.
    const high = motionOf({ ...preset('low').orbit, rp: 3e8, ra: 3e8 }, BODIES[E]), s = shapeOf(high, T, trace(ground));
    expect((s.span / (2 * Math.PI)) * s.turns).toBeCloseTo(3, 1);
  });

  it('turning with the Sun: a sun-synchronous plane holds still for a year, where the stars see it go round and the line to the Sun sees it rock', () => {
    const m = preset('sun-sync'), worst = { sunward: 0, rotating: 0 };
    const normal = (spec: FrameSpec, t: number) => {
      const f = frameAt(ctx, spec, t)!.axes, q = motionOf(atTime(m, t), BODIES[E]).normal;
      return [0, 1, 2].map((k) => f[3 * k] * q[0] + f[3 * k + 1] * q[1] + f[3 * k + 2] * q[2]);
    };
    let turned = 0, last = m.orbit.raanDeg;
    for (let d = 0; d <= 365; d += 5) {
      const t = T + d * DAY, node = atTime(m, t).raanDeg;
      turned += ((node - last + 540) % 360) - 180;
      last = node;
      for (const [k, spec] of [['sunward', { kind: 'sunward', center: E }], ['rotating', { kind: 'rotating', center: E, secondary: SUN }]] as const) worst[k] = Math.max(worst[k], planesApart(normal(spec, t), normal(spec, T)));
    }
    expect(worst.sunward).toBeLessThan(0.1);
    expect(worst.rotating).toBeGreaterThan(15);
    expect(turned).toBeGreaterThan(358);
    expect(turned).toBeLessThan(362);
  });

  it('its axes: toward the Sun within the 17 minutes a sundial is off, up along the pole, turning as fast as it says', () => {
    for (const b of [E, MARS, MOON]) for (const d of [0, 100, 250]) {
      const t = T + d * DAY, spec: FrameSpec = { kind: 'sunward', center: b }, f = frameAt(ctx, spec, t)!, g = frameAt(ctx, spec, t + DAY)!, p = new Float64Array(3 * n), v = new Float64Array(3 * n);
      const row = (a: ArrayLike<number>, k: number) => [a[3 * k], a[3 * k + 1], a[3 * k + 2]], dot = (a: number[], c: number[]) => a[0] * c[0] + a[1] * c[1] + a[2] * c[2];
      some(t, every, p, v);
      const s = [0, 1, 2].map((k) => p[3 * SUN + k] - p[3 * b + k]);
      const lead = Math.atan2(dot(s, row(f.axes, 1)), dot(s, row(f.axes, 0))) / DEG;
      expect(Math.abs(lead), `${id(b)} ${d}`).toBeLessThan(b === MARS ? 14 : 4.3);
      expect(dot(row(f.axes, 2), [...spinOf(b, t).pole])).toBeCloseTo(1, 12);
      const w = dot([...f.omega], row(f.axes, 2)), turned = Math.atan2(dot(row(g.axes, 0), row(f.axes, 1)), dot(row(g.axes, 0), row(f.axes, 0)));
      expect(Math.abs(turned / DAY / w - 1), `${id(b)} ${d}`).toBeLessThan(0.02);
      expect(Math.abs(w / sunRate(b)! - 1)).toBeLessThan(0.01);
    }
  });

  it('where an orbit holds still is told from the orbit, not from how it was made', () => {
    const say = (o: VirtualOrbit) => { const i = bodyIndex(o.body); return stillIn(motionOf(o, BODIES[i]), spinOf(i, T).spin, sunRate(i)); };
    const of = (what: string, b = E) => preset(what, b).orbit;
    expect(['stationary', 'molniya', 'semi-sync', 'sun-sync', 'low', 'polar', 'transfer'].map((x) => say(of(x)))).toEqual(['surface', 'surface', 'surface', 'sunward', 'inertial', 'inertial', 'inertial']);
    expect(['stationary', 'sun-sync', 'low'].map((x) => say(of(x, MARS)))).toEqual(['surface', 'sunward', 'inertial']);
    // Shaped by hand: near enough counts, dragged away does not.
    const geo = of('stationary'), sync = of('sun-sync');
    expect(say(tilt(geo, 5))).toBe('surface'); // (a figure eight)
    expect(say(setEnd(geo, -1, geo.ra + 1000e3).orbit)).toBe('inertial');
    expect(say(tilt(sync, sync.incDeg + 0.1))).toBe('sunward');
    expect(say(tilt(sync, sync.incDeg + 1))).toBe('inertial');
    expect(say({ ...of('low'), rp: sync.rp, ra: sync.ra, incDeg: 98.2, raanDeg: 5 })).toBe('sunward');
    const g = (o: VirtualOrbit) => overGround(motionOf(o, BODIES[E]), T, spinOf(E, T))!;
    expect([geo, tilt(geo, 0.1), tilt(geo, 0.5), setEnd(geo, -1, geo.ra + 5e3).orbit, setEnd(geo, -1, geo.ra + 200e3).orbit].map((o) => isSlot(g(o)))).toEqual([true, true, false, true, false]);
    expect(nearSlot(g(setEnd(geo, -1, geo.ra + 200e3).orbit))).toBe(true);
    expect(g(setEnd(geo, -1, geo.ra + 200e3).orbit).dayDeg).toBeLessThan(-1); // (higher is slower: west)
    expect([of('low'), of('molniya'), of('transfer')].map((o) => slowOverGround(g(o)))).toEqual([false, false, false]);
    expect(repeats(motionOf(of('molniya'), BODIES[E]), spinOf(E, T).spin)).toEqual({ revs: 2, turns: 1 });
  });

  it("a real flight near the stationary orbit: its drift is the one it flies, and does not swing", () => {
    const r = presetOrbit(presetPlace(world, E), 'stationary', { lon: 0 })!.rp - BODIES[E].refRadius;
    const st = stateFromElements(BODIES[E].gm, BODIES[E].refRadius, spinOf(E, T).pole, { periAlt: r - 300e3, apoAlt: r + 100e3, incDeg: 2, raanDeg: 40, argPeDeg: 70, trueAnomalyDeg: 50 });
    engine!.replayFull(makePlan({
      data: WORLD_FINGERPRINT, epoch: T, duration: 4 * DAY, rtol: 1e-11, start: { kind: 'state', center: 'earth', state: Array.from(st) as [number, number, number, number, number, number] },
      spacecraft: { wetMass: 100, dryMass: 90, engines: [{ thrust: 1, isp: 300 }] }, burns: [],
    }), 'sandbox', null, 1);
    const x = engine!.relative(E, T, T + 4 * DAY, 400), at = Array.from({ length: x.length / 7 }, (_, k) => ({ t: x[7 * k], g: groundOf(E, Array.from(x.slice(7 * k + 1, 7 * k + 7)), x[7 * k])! }));
    const said = at.map((q) => q.g.dayDeg), turn = 86164.1, first = at[0], last = at.find((q) => q.t >= T + 3 * turn)!;
    const flown = ((((last.g.lonDeg - first.g.lonDeg + 540) % 360) - 180) * DAY) / (last.t - first.t);
    expect(nearSlot(first.g)).toBe(true);
    const mean = said.reduce((a, b) => a + b) / said.length;
    expect(Math.abs(mean - flown)).toBeLessThan(0.1);
    expect(Math.max(...said) - Math.min(...said)).toBeLessThan(0.1);
    expect(away(first.g.lonDeg, last.g.lonDeg)).toBeGreaterThan(2);
  });
});
