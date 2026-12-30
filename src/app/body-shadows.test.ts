/** Where a body is shown at its passes (body-shadows.ts): against the ephemeris, and in a system of nobody's. */
import { describe, expect, it } from 'vitest';
import { madeUp, twoBody } from '../../test/helpers/made-up-system';
import { BodyShadows, bodyAt, oneMark, parentFrame, shadowName, uncrowded, type ShadowPass } from './body-shadows';
import { deriveMeta } from './body-meta';
import { loadTestCore } from './core-test-module';
import type { FrameSpec } from './frames';
import { bodyOrientation, displayPole } from './orientation';
import type { FrameContext } from './paths';
import { BODIES, BODY_GM, bodyIndex, sourcedEphemeris } from './physics';
import { placePass } from './profile-map';
import type { Pass } from './profile';
import type { PassPair } from './profile-view';
import { sunwardAxes } from './sun-frame';

const HOUR = 3600, utc = (s: string) => (Date.parse(`${s}Z`) - Date.UTC(2000, 0, 1, 12)) / 1000;
const far = (a: ArrayLike<number>, b: ArrayLike<number>) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const [SUN, EARTH, VENUS, MOON, JUPITER] = ['sun', 'earth', 'venus', 'moon', 'jupiter'].map(bodyIndex);
const PARENTS = deriveMeta(BODIES).map((m) => m.parent);
const inFrame = (center: number): FrameSpec => ({ kind: 'inertial', center });
const engine = await loadTestCore();

describe.skipIf(!engine)('shadows of the real bodies', () => {
  const eph = sourcedEphemeris((k) => { engine!.ensureChunk(k); return engine!.chunk(k)!; }), n = BODIES.length, all = BODIES.map((_, i) => i);
  const evaluate = (t: number, p: Float64Array, v: Float64Array) => { eph.evaluateBodies(t, all, p, v); return true; };
  const ctx: FrameContext = { count: n, gm: BODY_GM, evaluate, orient: bodyOrientation, pole: (b, out) => displayPole(b, 0, out), sunward: sunwardAxes };
  /** The passes of the flight this was made for (#376): planned and as expected. */
  const cases = [['earth', '2029-02-19T20:22', '2029-02-20T05:50', 9.47], ['venus', '2028-06-12T02:44', '2028-06-11T19:03', 7.68]] as const;

  it.each(cases)('%s is where the ephemeris has it at either time, as far apart as it flies meanwhile', (id, planned, now, hours) => {
    const b = bodyIndex(id), tp = utc(planned), tn = utc(now), p = new Float64Array(3 * n), v = new Float64Array(3 * n);
    const from = (t: number) => { evaluate(t, p, v); return { r: far(p.subarray(3 * b), p.subarray(3 * SUN)), at: [0, 1, 2].map((k) => p[3 * b + k] - p[3 * SUN + k]), v: far(v.subarray(3 * b), v.subarray(3 * SUN)) }; };
    const [s] = new BodyShadows().update(ctx, inFrame(SUN), [{ pair: 0, body: b, now: tn, planned: tp, late: null, named: true }], PARENTS, 0);
    const a = from(tp), z = from(tn);
    expect(Math.abs(Math.hypot(...s.plannedAt!) - a.r)).toBeLessThan(1);
    expect(Math.abs(Math.hypot(...s.nowAt!) - z.r)).toBeLessThan(1);
    expect(Math.abs(far(s.nowAt!, s.plannedAt!) - far(a.at, z.at))).toBeLessThan(1);
    expect(far(s.nowAt!, s.plannedAt!) / (a.v * hours * HOUR)).toBeCloseTo(1, 1);
    expect(far(s.nowAt!, s.plannedAt!)).toBeGreaterThan(0.9e9);
  });

  it('in the frame of what the body goes around the planned pass is at the planned shadow, further out beside the expected one', () => {
    const t = utc(cases[0][1]), late = t + 9.47 * HOUR, side = 9.387e6;
    const pass = (at: number): Pass => ({ body: 'earth', t: at, altitude: 3e6, speed: 1e4, theta: 0, vinf: 7e3, impact: false, at: [side, 0, 0], leaves: null });
    const p: PassPair = { planned: pass(t), now: pass(late), off: null };
    const at = (f: FrameSpec, x = t) => bodyAt(ctx, f, EARTH, x)!;
    const sun = placePass(ctx, inFrame(SUN), EARTH, p, PARENTS)!;
    expect(far(sun.at, at(inFrame(SUN)))).toBeCloseTo(side, 0);
    expect(far(sun.now!, at(inFrame(SUN), late))).toBeCloseTo(side, 0);
    const own = placePass(ctx, inFrame(EARTH), EARTH, p, PARENTS)!;
    expect(far(own.at, own.now!)).toBeLessThan(1);
    const elsewhere = placePass(ctx, inFrame(VENUS), EARTH, p, PARENTS)!;
    expect(far(elsewhere.at, at(inFrame(VENUS), late))).toBeCloseTo(side, 0);
  });

  it('only on the map of what the body goes around', () => {
    expect([SUN, EARTH, VENUS, JUPITER].map((c) => parentFrame(inFrame(c), EARTH, PARENTS))).toEqual([true, false, false, false]);
    expect(parentFrame(inFrame(EARTH), MOON, PARENTS)).toBe(true);
    expect(parentFrame(inFrame(SUN), MOON, PARENTS)).toBe(false);
    expect(parentFrame(inFrame(SUN), SUN, PARENTS)).toBe(false);
    expect(parentFrame({ kind: 'barycentric' }, EARTH, PARENTS)).toBe(false);
  });
});

it('a moon of a made-up planet has them in its planet\'s frame; worked out again only when something is new, or was lacking', () => {
  const bodies = madeUp([
    { id: 'kessa', name: 'Kessa', gm: 1e20, radius: 6e8 },
    { id: 'orro', name: 'Orro', gm: 1e16, radius: 5e7, a: 3e11 },
    { id: 'tib', name: 'Tib', parent: 'orro', gm: 1e12, radius: 1e6, a: 6e8 },
  ]), eph = twoBody(bodies);
  let have = true, looked = 0;
  const x = new Float64Array(6);
  const ctx: FrameContext = { count: 3, gm: eph.gm, evaluate: (t, p, v) => { looked++; if (have) for (let i = 0; i < 3; i++) { eph.bodyState(i, t, x); p.set(x.subarray(0, 3), 3 * i); v.set(x.subarray(3), 3 * i); } return have; } };
  const parents = [null, 0, 1], one = (x: Partial<ShadowPass> = {}): ShadowPass => ({ pair: null, body: 2, now: 5000, planned: null, late: null, named: true, ...x });
  const s = new BodyShadows();
  expect(s.update(ctx, inFrame(0), [one()], parents, 0)).toEqual([]);
  const a = s.update(ctx, inFrame(1), [one({ planned: 9000 })], parents, 0)[0];
  expect(Math.hypot(...a.nowAt!) / 6e8).toBeCloseTo(1, 3);
  expect(far(a.nowAt!, a.plannedAt!) / (Math.sqrt(1e16 / 6e8) * 4000)).toBeCloseTo(1, 2);
  // (The same frame object, as the store keeps it.)
  const f = inFrame(1);
  s.update(ctx, f, [one()], parents, 0);
  const was = looked;
  s.update(ctx, f, [one()], parents, 1);
  expect(looked).toBe(was);
  have = false;
  expect(s.update(ctx, f, [one({ now: 6000 })], parents, 1)[0].nowAt).toBeNull();
  have = true;
  expect(s.update(ctx, f, [one({ now: 6000 })], parents, 2)[0].nowAt).not.toBeNull();
});

it('a body passed again is shown for the pass that matters alone, and for all of them when none does', () => {
  const p = (body: number, now: number, named: boolean): ShadowPass => ({ pair: null, body, now, planned: null, late: null, named });
  expect(uncrowded([p(1, 0, true), p(2, 1, true), p(2, 2, false), p(3, 3, false), p(3, 4, false)]).map((x) => x.now)).toEqual([0, 1, 3, 4]);
});

it('two outlines are one mark while they lie on each other, and it goes on saying how late', () => {
  expect(oneMark({ x: 0, y: 0, d: 18 }, { x: 10, y: 0, d: 18 })).toBe(true);
  expect(oneMark({ x: 0, y: 0, d: 18 }, { x: 19, y: 0, d: 18 })).toBe(false);
  expect(shadowName('now', 'Earth', '9 h late')).toBe('Earth when you pass · 9 h late');
  expect(shadowName('now', 'Earth', null)).toBe('Earth when you pass');
});
