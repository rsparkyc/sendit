import { describe, expect, it } from 'vitest';
import { arrivalOrbit, captureAt, captureFault, defaultCapture, orbitText, shapeOf } from './capture-orbit';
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
