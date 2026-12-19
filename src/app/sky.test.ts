import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { loadTestCore } from './core-test-module';
import { computeFrame, newFrameState, toFrame, type BodySnapshot, type FrameSpec } from './frames';
import { bodyOrientation, displayPole } from './orientation';
import { BODIES, bodyIndex, sourcedEphemeris } from './physics';
import { calendarToTdb, parseCalendar } from './time';
import { DEFAULT_SKY_STRENGTH, decodeStars, icrfDir, milkyWayUv, SKY_STRENGTHS, skyRotation, starColor, starsToMagnitude } from './sky';

const FS = 'node:fs'; // not a literal: the app's tsconfig has no Node types
const { readFileSync } = (await import(/* @vite-ignore */ FS)) as { readFileSync(p: URL): Uint8Array };
const file = readFileSync(new URL('../assets/sky/stars.bin', import.meta.url));
const cat = decodeStars(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer);
const DEG = 180 / Math.PI;
const angle = (a: ArrayLike<number>, b: ArrayLike<number>) => DEG * Math.acos(Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]));
/** The brightest catalog star within `deg` of a direction. */
const brightestNear = (d: ArrayLike<number>, deg: number) => {
  for (let i = 0; i < cat.count; i++) if (angle(cat.dir.subarray(3 * i, 3 * i + 3), d) < deg) return i; // sorted by brightness
  return -1;
};

// J2000 positions and V magnitudes as published (SIMBAD), independent of the shipped file.
const KNOWN: [string, number, number, number][] = [
  ['Sirius', 101.287, -16.716, -1.46], ['Canopus', 95.988, -52.696, -0.74], ['Vega', 279.235, 38.784, 0.03], ['Polaris', 37.955, 89.264, 2.0],
  ['Regulus', 152.093, 11.967, 1.4], ['Antares', 247.352, -26.432, 1.0], ['Acrux', 186.65, -63.099, 1.3], ['Dubhe', 165.932, 61.751, 1.8],
];
/** Galactic center (Sgr A*). */
const GC = icrfDir(266.417, -29.008);

describe('star catalog', () => {
  it('holds the naked-eye sky, brightest first', () => {
    expect(cat.count).toBeGreaterThan(8000);
    expect(cat.count).toBeLessThan(9500);
    for (let i = 1; i < cat.count; i++) expect(cat.mag[i]).toBeGreaterThanOrEqual(cat.mag[i - 1]);
    expect(cat.mag[cat.count - 1]).toBeLessThanOrEqual(6.5);
    expect(starsToMagnitude(cat.mag, 6)).toBeGreaterThan(4500); // about 5,000 stars to magnitude 6
    expect(starsToMagnitude(cat.mag, 6)).toBeLessThan(5500);
  });

  it.each(KNOWN)('%s is where it should be, as bright as it should be', (_name, ra, dec, mag) => {
    const i = brightestNear(icrfDir(ra, dec), 0.5);
    expect(angle(cat.dir.subarray(3 * i, 3 * i + 3), icrfDir(ra, dec))).toBeLessThan(0.02);
    expect(Math.abs(cat.mag[i] - mag)).toBeLessThan(0.2);
  });

  it('colors are subtle: Antares warmer than Vega, neither saturated', () => {
    const warm = starColor(1.84), white = starColor(0);
    expect(warm[2]).toBeLessThan(white[2]);
    for (const c of [warm, white, starColor(-9), starColor(9)]) for (const x of c) { expect(x).toBeGreaterThan(0.7); expect(x).toBeLessThanOrEqual(1); }
  });
});

describe('orientation', () => {
  const E = bodyIndex('earth');
  const n = BODIES.length;
  const t = 8.5e8;
  const snap = (): BodySnapshot => {
    const pos = new Float64Array(3 * n), vel = new Float64Array(3 * n);
    pos[3 * E] = 1.4e11; pos[3 * E + 1] = -2e10;
    const m = bodyIndex('moon');
    pos.set([1.4e11 + 2e8, -2e10 + 3e8, 1e8], 3 * m); vel.set([-800, 500, 100], 3 * m);
    return { count: n, pos, vel, gm: new Float64Array(n).fill(1), t, orient: bodyOrientation, pole: (b, out) => displayPole(b, t, out) };
  };
  const scene = (spec: FrameSpec, d: ArrayLike<number>) => {
    const fs = computeFrame(spec, snap(), newFrameState());
    return new THREE.Vector3(d[0], d[1], d[2]).applyMatrix3(skyRotation(fs.axes)).toArray();
  };

  it('turns the sky exactly as the frame turns positions, in every kind of frame', () => {
    const d = icrfDir(101.287, -16.716);
    for (const spec of [{ kind: 'barycentric' }, { kind: 'inertial', center: E }, { kind: 'surface', center: E }, { kind: 'rotating', center: E, secondary: bodyIndex('moon') }] as FrameSpec[]) {
      const s = snap();
      const fs = computeFrame(spec, s, newFrameState());
      const q = new Float64Array(3);
      toFrame(fs, [0, 1, 2].map((k) => fs.origin[k] + 1e15 * d[k]), 0, q, 0);
      const v = scene(spec, d);
      for (let k = 0; k < 3; k++) expect(q[k] / 1e15).toBeCloseTo(v[k], 6);
    }
  });

  it('Earth view: Polaris overhead (scene +z)', () => {
    expect(angle(scene({ kind: 'inertial', center: E }, icrfDir(37.955, 89.264)), [0, 0, 1])).toBeLessThan(1);
  });

  it('Sun view (ecliptic axes): ecliptic coordinates of Sirius and the galactic center', () => {
    for (const [d, lon, lat] of [[icrfDir(101.287, -16.716), 104.08, -39.6], [GC, 266.85, -5.61]] as const) {
      const v = scene({ kind: 'barycentric' }, d);
      expect(Math.atan2(v[1], v[0]) * DEG + (v[1] < 0 ? 360 : 0)).toBeCloseTo(lon, 1);
      expect(Math.asin(v[2]) * DEG).toBeCloseTo(lat, 1);
    }
  });

  it('Milky Way map coordinates: RA increases with u, north is the top', () => {
    const [u, v] = milkyWayUv(GC);
    expect(u).toBeCloseTo(266.417 / 360, 6);
    expect(v).toBeCloseTo(0.5 - 29.008 / 180, 6);
  });
});

const core = await loadTestCore();
describe.skipIf(!core)('the Sun among the stars (the app\'s own ephemeris)', () => {
  const eph = sourcedEphemeris((k) => { core!.ensureChunk(k); return core!.chunk(k)!; });
  const sunFromEarth = (utc: string) => {
    const pos = new Float64Array(3 * BODIES.length);
    eph.evaluate(calendarToTdb(parseCalendar(utc)!), pos, null);
    const s = 3 * bodyIndex('sun'), e = 3 * bodyIndex('earth');
    const d = [0, 1, 2].map((k) => pos[s + k] - pos[e + k]);
    const r = Math.hypot(...d);
    return d.map((x) => x / r);
  };

  it('passes half a degree from Regulus on 23 August 2026', () => {
    const sun = sunFromEarth('2026-08-23 02:19');
    const i = brightestNear(sun, 1);
    expect(cat.mag[i]).toBeLessThan(1.5); // the only first-magnitude star there: Regulus
    expect(angle(cat.dir.subarray(3 * i, 3 * i + 3), icrfDir(152.093, 11.967))).toBeLessThan(0.02);
    expect(angle(sun, cat.dir.subarray(3 * i, 3 * i + 3))).toBeLessThan(0.7);
  });

  it('is at the vernal equinox point in March and about 6 degrees from the galactic center at the December solstice', () => {
    expect(angle(sunFromEarth('2026-03-20 14:46'), [1, 0, 0])).toBeLessThan(0.5); // J2000 axes: 26 years of precession, 0.37 deg
    const a = angle(sunFromEarth('2026-12-21 20:50'), GC);
    expect(a).toBeGreaterThan(5.5);
    expect(a).toBeLessThan(6.8);
  });
});

it('strength presets grow in order, and the default is the faintest', () => {
  expect(DEFAULT_SKY_STRENGTH).toBe('subtle');
  const { subtle, medium, strong } = SKY_STRENGTHS;
  for (const k of ['milkyWay', 'star', 'magLimit'] as const) {
    expect(subtle[k]).toBeLessThan(medium[k]);
    expect(medium[k]).toBeLessThan(strong[k]);
  }
});
