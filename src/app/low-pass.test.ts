// What is said of a pass that is too low, and the altitudes the planner asks for by itself.
import { afterEach, describe, expect, it } from 'vitest';
import { suggestedAltitude } from './aims';
import { arrivalAltitude } from './chain-apply';
import { lowPassHtml, lowPassText } from './low-pass';
import { lowestPass } from './lowest-pass';
import { BODIES } from './physics';
import { setDistanceMode } from './units';
import { ATMOSPHERE_HEIGHT } from '../mission/world';

afterEach(() => setDistanceMode('alt'));

describe('a pass that is too low', () => {
  it('is said to be that, with why and the lowest safe altitude', () => {
    expect(lowPassText('titan', 1000e3)).toBe('Too low: 1,000 km alt is inside the atmosphere of Titan, where the flight ends. The lowest safe pass at Titan is 1,525 km alt.');
    expect(lowPassText('mercury', 20e3)).toBe('Too low: the lowest safe pass at Mercury is 50 km alt, and this is 20 km alt.');
    expect(lowPassText('mercury', 0)).toMatch(/^Too low: 0 km alt is at or below the surface of Mercury\. The lowest/);
    expect(lowPassHtml('titan', 1000e3)).toContain('ui-note warn');
    setDistanceMode('radius');
    expect(lowPassText('mercury', 20e3)).toBe('Too low: the lowest safe pass at Mercury is 2,489 km radius, and this is 2,459 km radius.');
  });
  it('is not, at the limit and above it, or while a field holds no number', () => {
    for (const alt of [1525e3, 1e9, NaN]) expect(lowPassText('titan', alt)).toBeNull();
    expect(lowPassHtml('mercury', 50e3)).toBe('');
  });
  it('is never what the planner suggests or passes a last stop at', () => {
    for (const { id } of BODIES) {
      if (id === 'sun') continue;
      for (const alt of [suggestedAltitude(null, id), arrivalAltitude(id)]) {
        expect(lowPassText(id, alt), id).toBeNull();
        expect(alt, id).toBeGreaterThan(ATMOSPHERE_HEIGHT[id] ?? 0);
      }
    }
    expect([arrivalAltitude('mars'), arrivalAltitude('jupiter'), arrivalAltitude('titan'), lowestPass('io')]).toEqual([500e3, 1000e3, 1525e3, 40e3]);
  });
});
