import { describe, expect, it } from 'vitest';
import { EventLister, LIST_MAX, listEvents, thinEvents, type ListedEvent } from './events-view';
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

it('lists flight after flight of a drag as if each were the first, and looks only at what is new', () => {
  const soi = new Map([['earth', 9e8], ['moon', 6.6e7]]);
  // Of the Moon, far off: its closest approach is the one of the whole flight, wherever that is.
  const moon = (t: number, distance: number): TrajectoryEvent => ({ ...ev(t, 'periapsis'), body: 'moon', distance });
  const sun = (t: number): TrajectoryEvent => ({ ...ev(t, 'apoapsis'), body: 'sun', distance: 1.5e11 });
  const flight = (k: number) => Array.from({ length: 300 }, (_, i) => (i % 40 === 7 ? moon(1000 + i, 2e8 + 1e6 * ((i * 37 + k * 50) % 90)) : i % 40 === 9 ? sun(1000 + i) : i === 200 + k ? ev(1000 + i, 'exit') : ev(1000 + i, i % 2 ? 'apoapsis' : 'periapsis')));
  const before = flight(0).slice(0, 120), lister = new EventLister();
  let asked = 0;
  const opts = (max?: number) => ({ max, dominant: (_t: number, e: TrajectoryEvent) => { asked++; return e.t % 80 < 40 ? e.body : 'earth'; } });
  for (const [k, n] of [[0, 180], [1, 180], [2, 40], [2, 90], [3, 0], [4, 180]]) {
    const events = [...before, ...flight(k).slice(120, 120 + n)];
    for (const max of [undefined, Infinity, 50]) expect(lister.list(events, soi, opts(max)), `flight ${k}, ${n} after`).toEqual(listEvents(events, soi, opts(max)));
  }
  const events = [...before, ...flight(5).slice(120)];
  asked = 0;
  lister.list(events, soi, opts());
  expect(asked).toBe(events.slice(120).filter((e) => e.body === 'sun').length);
  // Nor is it the same once the spheres or the failures are others.
  expect(lister.list(events, soi, { ...opts(), failureKinds: ['exit'] })).toEqual(listEvents(events, soi, { ...opts(), failureKinds: ['exit'] }));
  expect(lister.list(events, new Map([['earth', 9e8]]), opts())).toEqual(listEvents(events, new Map([['earth', 9e8]]), opts()));
});
