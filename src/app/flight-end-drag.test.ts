import { describe, expect, it } from 'vitest';
import { draggedLength, EDGE_PX, grownEdge, grownLength, lengthStep } from './flight-end-drag';

const DAY = 86400;

describe('dragging the end of the flight', () => {
  it('goes by a round step a few pixels wide', () => {
    expect(lengthStep(10)).toBe(60);
    expect(lengthStep((10 * DAY) / 1200)).toBe(1800); // 10 days on 1200 px: 12 min a pixel
    expect(lengthStep((365 * DAY) / 1200)).toBe(DAY);
    expect(lengthStep(1e9)).toBe(50 * DAY);
  });
  it('is where the pointer is on the scale, which stands still', () => {
    const a = 5e8, scale = [a, a + 10 * DAY] as const;
    expect(draggedLength(-600, a, scale, 1200)).toBe(5 * DAY);
    expect(draggedLength(-1200, a, scale, 1200)).toBe(0);
    expect(draggedLength(0, a, scale, 1200)).toBe(10 * DAY);
    // Zoomed in: the scale's own pixels, from its right edge.
    expect(draggedLength(-600, a, [a + 9 * DAY, a + 10 * DAY], 1200)).toBe(9.5 * DAY);
  });
  it('grows past the edge, faster the farther out, the same however the time is cut up', () => {
    const scale: [number, number] = [0, 10 * DAY];
    expect(grownEdge(EDGE_PX, 1, scale)).toBe(10 * DAY);
    const near = grownEdge(20, 1, scale), far = grownEdge(110, 1, scale);
    expect(near).toBeGreaterThan(10 * DAY);
    expect(far).toBeGreaterThan(near + 10 * DAY);
    expect(grownEdge(500, 1, scale)).toBe(far);
    let e = scale[1];
    for (let k = 0; k < 60; k++) e = grownEdge(110, 1 / 60, [0, e]);
    expect(e).toBeCloseTo(far, 3);
  });
  it('stops at the most it can be, and never goes back to get on a step', () => {
    expect(grownLength(10.3 * DAY, 10 * DAY, [60, 20 * DAY], 700)).toEqual({ t: 10.3 * DAY - ((10.3 * DAY) % 1800) + 1800 * Math.round(((10.3 * DAY) % 1800) / 1800), stopped: null });
    expect(grownLength(25 * DAY, 10 * DAY, [60, 20 * DAY], 700)).toEqual({ t: 20 * DAY, stopped: 'most' });
    expect(grownLength(10 * DAY + 12, 10 * DAY + 7, [60, 20 * DAY], 700).t).toBe(10 * DAY + 7);
    // Past the most already (an old plan): not taken the other way.
    expect(grownLength(31 * DAY, 30 * DAY, [60, 20 * DAY], 700)).toEqual({ t: 30 * DAY, stopped: 'most' });
  });
});
