import { describe, expect, it } from 'vitest';
import { arrivalOrbit, captureAt, captureBurn, captureFault, defaultCapture, looserOrbits, orbitText, shapeOf } from './capture-orbit';
import { BODY_DATA } from './physics';
import { systemsOf } from './planning-layer';
import { setDistanceMode } from './units';

const SOI = 577e6; // Mars, about
describe('capture orbit', () => {
  it('starts above the lowest safe altitude, and loose for an ellipse, at every body', () => {
    expect(defaultCapture('mercury', 'circular', 112e6)).toEqual({ periapsis: 500e3, apoapsis: 500e3 });
    expect(defaultCapture('mars', 'ellipse', SOI)).toEqual({ periapsis: 500e3, apoapsis: 30_000e3 });
    // Twice the 1,000 km that are safe.
    expect(defaultCapture('jupiter', 'circular', 48e9).periapsis).toBe(2000e3);
    for (const id of ['mercury', 'venus', 'earth', 'mars', 'jupiter', 'saturn', 'uranus', 'neptune']) for (const shape of ['circular', 'ellipse'] as const) for (const soi of [100e6, Infinity]) {
      const c = defaultCapture(id, shape, soi);
      if (soi === Infinity) expect(captureFault(id, c, soi), id).toBeNull();
      expect(shapeOf(c)).toBe(shape);
    }
  });

  it('fits inside the sphere of influence of every moon that has room for an orbit', () => {
    for (const s of systemsOf(BODY_DATA)) for (const m of s.members) for (const shape of ['circular', 'ellipse'] as const) {
      if (m.minRadius < m.soi) expect(captureFault(m.id, defaultCapture(m.id, shape, m.soi), m.soi), m.id).toBeNull();
    }
  });

  it('at a giant planet the ellipse is so loose that the burn is within 600 m/s of the loosest; elsewhere ten radii are enough', () => {
    const planets = systemsOf(BODY_DATA)[0].members;
    const of = (id: string) => defaultCapture(id, 'ellipse', planets.find((m) => m.id === id)!.soi);
    expect(Object.fromEntries(planets.map((m) => [m.id, of(m.id).apoapsis / 1e3]))).toMatchObject({ mercury: 21_000, venus: 54_000, earth: 57_000, mars: 30_000, jupiter: 3_400_000, saturn: 1_700_000, uranus: 420_000, neptune: 450_000 });
    for (const { id } of planets) expect(captureBurn(id, of(id), 6000) - captureBurn(id, { ...of(id), apoapsis: 1e15 }, 6000), id).toBeLessThan(620);
  });

  it('looser orbits: round apoapsides, each higher, well inside the sphere of influence, the periapsis as it was', () => {
    const all = looserOrbits('jupiter', { periapsis: 2000e3, apoapsis: 643e6 }, 48.2e9);
    expect(all.map((o) => o.apoapsis / 1e9)).toEqual([0.8, 1, 1.5, 2, 2.5, 3, 4, 5, 6]);
    expect(all.every((o) => o.periapsis === 2000e3)).toBe(true);
    expect(looserOrbits('mars', { periapsis: 500e3, apoapsis: 500e6 }, SOI)).toEqual([]);
    // From the lowest safe altitude, 1,000 km: with room under it (it comes back some 550 km lower).
    expect(looserOrbits('jupiter', { periapsis: 1000e3, apoapsis: 1000e3 }, 48.2e9)[0].periapsis).toBe(1800e3);
  });

  it('refuses what is too low, crossed or outside the sphere of influence, with the limit', () => {
    expect(captureFault('mars', { periapsis: 150e3, apoapsis: 150e3 }, SOI)).toBeNull();
    expect(captureFault('mars', { periapsis: 149e3, apoapsis: 500e3 }, SOI)).toEqual({ what: 'low', limit: 150e3 });
    expect(captureFault('mars', { periapsis: NaN, apoapsis: 500e3 }, SOI)?.what).toBe('low');
    expect(captureFault('mars', { periapsis: 500e3, apoapsis: 499e3 }, SOI)).toEqual({ what: 'crossed', limit: 500e3 });
    expect(captureFault('mars', { periapsis: 500e3, apoapsis: 580e6 }, SOI)?.what).toBe('far');
  });

  it('at another last stop: the altitudes if they are possible there, else its own of the same shape', () => {
    const low = { periapsis: 500e3, apoapsis: 500e3 }, loose = { periapsis: 500e3, apoapsis: 21_000e3 };
    expect(captureAt('venus', low, Infinity)).toBe(low);
    expect(captureAt('jupiter', low, Infinity)).toEqual(defaultCapture('jupiter', 'circular', Infinity));
    expect(captureAt('jupiter', loose, Infinity)).toEqual(defaultCapture('jupiter', 'ellipse', Infinity));
    expect(captureAt('mercury', { periapsis: 500e3, apoapsis: 300e6 }, 112e6)).toEqual(defaultCapture('mercury', 'ellipse', 112e6));
  });

  it('as the planning code takes it, and in words with alt or radius', () => {
    expect(arrivalOrbit('mars', null)).toEqual({ kind: 'flyby' });
    const o = arrivalOrbit('mars', { periapsis: 500e3, apoapsis: 30_000e3 });
    // Mars' reference radius, of its gravity field: 3,396 km.
    expect(o).toMatchObject({ kind: 'capture', altitude: 500e3 });
    expect((o as { eccentricity: number }).eccentricity).toBeCloseTo((33396 - 3896) / (33396 + 3896), 5);
    expect(orbitText('mars', { periapsis: 500e3, apoapsis: 500e3 })).toBe('500 km alt');
    expect(orbitText('mars', { periapsis: 500e3, apoapsis: 30_000e3 })).toBe('500 × 30,000 km alt');
    setDistanceMode('radius');
    try {
      expect(orbitText('mars', { periapsis: 500e3, apoapsis: 30_000e3 })).toBe('3,896 × 33,396 km radius');
    } finally {
      setDistanceMode('alt');
    }
  });
});
