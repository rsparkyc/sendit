import { describe, expect, it } from 'vitest';
import { LIST_MAX, listEvents, thinEvents, type ListedEvent } from './events-view';
import type { TrajectoryEvent } from './mission-layer';

const ev = (t: number, kind: TrajectoryEvent['kind']): TrajectoryEvent => ({ kind, t, body: 'earth', distance: 7e6, altitude: 6e5, speed: 7500, rel: [0, 0, 0, 0, 0, 0], mass: 1 });

describe('thinning the event list', () => {
  const events = Array.from({ length: 1500 }, (_, i) => ev(i, i === 733 ? 'exit' : i % 2 ? 'apoapsis' : 'periapsis'));
  const soi = new Map([['earth', 9e8]]);
  it('lists at most LIST_MAX, by time, and keeps the crossings', () => {
    const out = listEvents(events, soi);
    expect(out.length).toBeLessThanOrEqual(LIST_MAX);
    expect(out.some((x) => x.index === 733)).toBe(true);
    expect(out.every((x, i) => !i || x.ev.t > out[i - 1].ev.t)).toBe(true);
  });
  it('is the same thinned afterwards, and the whole list (which the map marks from) has every event', () => {
    const all: ListedEvent[] = listEvents(events, soi, { max: Infinity });
    expect(all.length).toBe(events.length);
    expect(thinEvents(all)).toEqual(listEvents(events, soi));
  });
});
