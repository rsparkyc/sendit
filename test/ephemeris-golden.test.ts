/**
 * Golden digests of Chebyshev ephemeris evaluation and of spacecraft
 * propagation on the real 29-body ephemeris, now computed by the Rust core
 * (WebAssembly, in Node): the chunks it builds, evaluated by the app's
 * Chebyshev evaluation (src/physics/chebyshev-ephemeris.ts), and its
 * propagation through the planner's call (src/app/core-propagate.ts). The
 * digests were recorded with the TypeScript physics; core/src/parity.rs checks
 * the same ones natively. Skipped without a core module (core/scripts/test.sh
 * runs it with CORE_WASM).
 *
 * Mission replays are compared bit for bit, so performance work on the
 * evaluation and derivative hot paths must not move a single bit. These
 * digests were recorded with the straightforward per-body implementation
 * (before the grouped-basis evaluation and the derivative trimming); any
 * optimisation must leave every one of them unchanged. If one changes, the
 * results changed: undo the change, do not re-record the digest.
 *
 * RE-RECORDED ONCE, for physics model 2 (a deliberate change of the physics
 * and data, not of the evaluation code, which is unchanged):
 *  - evaluation digests: 27 bodies instead of 26 (Miranda; every count grows
 *    by 27/26), and every chunk's coefficients changed because the integrated
 *    trajectories did (time-dependent poles, the Moon stored relative to the
 *    Earth-Moon barycenter in the Earth slot, new Pluto/Saturn/Uranus GMs and
 *    states, retuned fits for earth, moon, ariel, new fit for miranda);
 *  - propagation digests: the same ephemeris change, plus the Earth J2 field
 *    (LEO cases) and Jupiter's J2/J4 (Jovian pass) now turn with the IAU pole.
 *    Accepted-step counts (the number before the colon) are unchanged in all four.
 *
 * RE-RECORDED for stage 2 of physics model 2 (physics and data, not code paths):
 *  - evaluation digests: 29 bodies (Mimas and Enceladus; counts grow by 29/27),
 *    Saturn's GM without them, Saturn J3..J8 and Jupiter J3..J6 acting on their
 *    moons, new fits for mimas and enceladus;
 *  - propagation digests: that ephemeris, plus the spacecraft field (Earth and
 *    Moon to degree 4 with tesserals, J3..J9 of Mars and the giants, tapered
 *    beyond 35-136 body radii). The Jovian pass takes 2110 steps instead of
 *    2050 (Jupiter's J4..J8 at 3e9 m); the others are unchanged.
 *
 * They are of models 2 to 5 and are flown in model 5. Physics model 6 rounds otherwise (far bodies together) and has the shapes of
 * Jupiter's moons; its own Jovian pass is beside the golden one.
 *
 * Coverage: positions(), evaluate() with and without velocities, bodyState()
 * of every body and evaluateBodies() on several subsets, at a few thousand
 * pseudo-random times over chunks -2..2 (backward- and forward-integrated
 * chunks), at exact chunk and segment boundaries, in random, ascending,
 * descending and repeated-time order (exercising any per-call caching); and
 * full propagations: LEO with Earth J2 and solar 1PN, a heliocentric cruise,
 * finite burns in the inertial and orbital frames, and a pass through the
 * Jovian system (J2/J4, moons), each including every accepted step and dense
 * output samples.
 */
import { describe, expect, it } from 'vitest';
import type { ChebyshevEphemeris } from '../src/physics/chebyshev-ephemeris';
import { DAY, J2000_BODIES, MASSIVE_BODIES, bodyIndex } from '../src/physics/solar-system';
import type { Burn } from '../src/physics/types';
import { loadTestCore } from '../src/app/core-test-module';
import { corePropagator } from '../src/app/core-propagate';
import { sourcedEphemeris } from '../src/app/physics';
import { SIX_SITES_DATA } from '../src/fixtures/release-six-sites';
// The pinned digests, shared with the Rust core (core/src/parity.rs).
import GOLDEN from './fixtures/golden.json';

// The bodies the digests were recorded with. Phobos and Deimos (physics model 7) come after them, and leave their bits alone.
const N = MASSIVE_BODIES.length;
const engine = await loadTestCore();
const eph: ChebyshevEphemeris = sourcedEphemeris((k) => {
  engine!.ensureChunk(k);
  const c = engine!.chunk(k);
  if (!c) throw new Error(`the core built no chunk ${k}`);
  return c;
});
const C = eph.layout.chunkSpan;
// The digests are of the physics up to model 5, so they are flown in it (that release's data): model 6 takes far bodies together.
const older = await loadTestCore(SIX_SITES_DATA);
const propagate = older ? corePropagator(older, { core: 0 }) : null!;
const current = engine ? corePropagator(engine, { core: 0 }) : null!;

/** Collects float64 bit patterns and hashes them (two independent 32-bit lanes). */
class Digest {
  private h1 = 0x811c9dc5;
  private h2 = 0x9747b28c;
  private n = 0;
  private readonly f = new Float64Array(1);
  private readonly u = new Uint32Array(this.f.buffer);
  add(x: number): void {
    this.f[0] = x;
    for (let i = 0; i < 2; i++) {
      const w = this.u[i];
      this.h1 = Math.imul(this.h1 ^ w, 0x01000193) >>> 0;
      this.h2 = Math.imul((this.h2 ^ w) + 0x9e3779b9, 0x85ebca6b) >>> 0;
      this.h2 = (this.h2 ^ (this.h2 >>> 13)) >>> 0;
    }
    this.n++;
  }
  addAll(a: ArrayLike<number>, n = a.length): void {
    for (let i = 0; i < n; i++) this.add(a[i]);
  }
  hex(): string {
    return `${this.n}:${this.h1.toString(16).padStart(8, '0')}${this.h2.toString(16).padStart(8, '0')}`;
  }
}

/** Deterministic pseudo-random times in [-2C, 3C), plus boundaries. */
function times(): { random: number[]; boundaries: number[] } {
  let s = 0x2545f491;
  const rnd = () => {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0;
    return s / 4294967296;
  };
  const random: number[] = [];
  for (let i = 0; i < 3000; i++) random.push((-2 + 5 * rnd()) * C);
  const boundaries: number[] = [];
  const h = eph.layout.h;
  for (let k = -2; k <= 2; k++) {
    for (const steps of [0, 8, 16, 32, 64, 128, 512, 1024, 2048, 4095]) {
      boundaries.push(k * C + steps * h, k * C + steps * h - h / 7, k * C + steps * h + h / 3);
    }
  }
  return { random, boundaries };
}

const SUBSETS: number[][] = [
  [bodyIndex('io'), bodyIndex('earth'), bodyIndex('jupiter')],
  [bodyIndex('sun')],
  [bodyIndex('saturn'), bodyIndex('titan'), bodyIndex('rhea'), bodyIndex('saturn')],
  [bodyIndex('charon'), bodyIndex('pluto'), bodyIndex('moon'), bodyIndex('triton'), bodyIndex('oberon')],
  Array.from({ length: N }, (_, i) => N - 1 - i),
];

function evalDigests(order: number[]): Record<string, string> {
  const pos = new Float64Array(3 * J2000_BODIES.length);
  const vel = new Float64Array(3 * J2000_BODIES.length);
  const one = new Float64Array(6);
  const sp = new Float64Array(3 * N);
  const sv = new Float64Array(3 * N);
  const d = { positions: new Digest(), evaluateNull: new Digest(), evaluateVel: new Digest(), bodyState: new Digest(), evaluateBodies: new Digest() };
  for (const t of order) {
    eph.positions(t, pos);
    d.positions.addAll(pos, 3 * N);
    eph.evaluate(t, pos, null);
    d.evaluateNull.addAll(pos, 3 * N);
    eph.evaluate(t, pos, vel);
    d.evaluateVel.addAll(pos, 3 * N);
    d.evaluateVel.addAll(vel, 3 * N);
    for (let b = 0; b < N; b++) {
      eph.bodyState(b, t, one);
      d.bodyState.addAll(one);
    }
    for (const sub of SUBSETS) {
      eph.evaluateBodies(t, sub, sp, sv);
      d.evaluateBodies.addAll(sp, 3 * sub.length);
      d.evaluateBodies.addAll(sv, 3 * sub.length);
      eph.evaluateBodies(t, sub, sp, null);
      d.evaluateBodies.addAll(sp, 3 * sub.length);
    }
  }
  return Object.fromEntries(Object.entries(d).map(([k, v]) => [k, v.hex()]));
}

describe.skipIf(!engine)('ephemeris evaluation golden digests', () => {
  it('random times over chunks -2..2', () => {
    expect(evalDigests(times().random)).toEqual(GOLDEN.eval.random);
  }, 120_000);

  it('chunk and segment boundaries', () => {
    expect(evalDigests(times().boundaries)).toEqual(GOLDEN.eval.boundaries);
  });

  it('ascending, descending and repeated times', () => {
    const r = times().random.slice(0, 600);
    const asc = [...r].sort((a, b) => a - b);
    const desc = [...asc].reverse();
    const rep = r.slice(0, 200).flatMap((t) => [t, t, t + 1e-3, t]);
    expect([evalDigests(asc), evalDigests(desc), evalDigests(rep)]).toEqual([GOLDEN.eval.ascending, GOLDEN.eval.descending, GOLDEN.eval.repeated]);
  }, 120_000);
});

function runDigest(y0: number[], t0: number, t1: number, burns: Burn[] = [], rtol?: number, fly = propagate): string {
  const d = new Digest();
  const tmp = new Float64Array(7);
  const r = fly(eph, y0, t0, t1, burns, {
    rtol,
    dryMass: 500,
    onStep: (t: number, y: ArrayLike<number>, interp: (t: number, out: Float64Array) => void, tPrev: number) => {
      d.add(t);
      d.addAll(y);
      interp(tPrev + (t - tPrev) * 0.37, tmp);
      d.addAll(tmp);
    },
  });
  d.add(r.t);
  d.addAll(r.y);
  d.add(r.accepted);
  d.add(r.rejected);
  return d.hex();
}

describe.skipIf(!engine)('propagation golden digests (real ephemeris)', () => {
  const EARTH = bodyIndex('earth');
  const JUPITER = bodyIndex('jupiter');
  const state = (b: number, t: number) => {
    const s = new Float64Array(6);
    eph.bodyState(b, t, s);
    return s;
  };

  it('LEO 30 days (Earth J2, solar 1PN)', () => {
    const e = state(EARTH, 0);
    const R = 6_778_000;
    const v = Math.sqrt(MASSIVE_BODIES[EARTH].gm / R);
    expect(runDigest([e[0] + R, e[1], e[2], e[3], e[4] + v, e[5], 1000], 0, 30 * DAY)).toBe(GOLDEN.prop.leo30);
  }, 120_000);

  it('LEO backward in time with orbital-frame and inertial burns', () => {
    const t0 = -1.5 * C;
    const e = state(EARTH, t0);
    const R = 6_978_000;
    const v = Math.sqrt(MASSIVE_BODIES[EARTH].gm / R);
    const burns: Burn[] = [
      { tStart: t0 + 3000, duration: 600, thrust: 50e3, isp: 450, direction: [1, 0.1, -0.05], frame: { kind: 'orbital', body: EARTH } },
      { tStart: t0 + 20000, duration: 300, thrust: 20e3, isp: 320, direction: [0.3, -1, 0.2], frame: { kind: 'inertial' } },
    ];
    expect(runDigest([e[0], e[1] + R, e[2], e[3] - v, e[4], e[5] + 100, 20000], t0, t0 + 3 * DAY, burns)).toBe(GOLDEN.prop.leoburns);
  }, 120_000);

  it('heliocentric cruise across chunks', () => {
    const e = state(EARTH, -C);
    const vn = Math.hypot(e[3], e[4], e[5]);
    const y0 = [e[0] + (1e9 * e[3]) / vn, e[1] + (1e9 * e[4]) / vn, e[2] + (1e9 * e[5]) / vn, e[3] * (1 + 3000 / vn), e[4] * (1 + 3000 / vn), e[5] * (1 + 3000 / vn), 1000];
    expect(runDigest(y0, -C, 2.5 * C)).toBe(GOLDEN.prop.helio);
  }, 120_000);

  it('Jovian system pass (J2/J4, moons, orbital burn about Jupiter)', () => {
    const t0 = 0.3 * C;
    const j = state(JUPITER, t0);
    const y0 = [j[0] + 3e9, j[1] - 1e9, j[2] + 2e8, j[3] - 9000, j[4] + 2500, j[5], 2000];
    const burns: Burn[] = [{ tStart: t0 + 2 * DAY, duration: 900, thrust: 4e3, isp: 320, direction: [-1, 0, 0.2], frame: { kind: 'orbital', body: JUPITER } }];
    // The golden pass is of the older models, in which Jupiter's moons are points: an engine on model 5's data flies it.
    expect(runDigest(y0, t0, t0 + 12 * DAY, burns, 1e-11)).toBe(GOLDEN.prop.jovian);
    // Physics model 6: their J2 and C22 (core/src/galilean.rs), and far bodies together.
    expect(runDigest(y0, t0, t0 + 12 * DAY, burns, 1e-11, current)).toBe('2110:28b0f34268ccc3a3');
  }, 120_000);
});
