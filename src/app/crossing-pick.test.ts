import { describe, expect, it } from 'vitest';
import { followCrossing, type FlightCrossings } from './crossing-pick';
import type { PlaneCrossing } from './plane-nodes';

/** Crossings every half period from t = first (mission time), ascending first. */
const flight = (o: { epoch?: number; first?: number; half?: number; n?: number; burns?: [number, number][]; plane?: string }): FlightCrossings => ({
  list: Array.from({ length: o.n ?? 8 }, (_, i): PlaneCrossing => ({ t: (o.epoch ?? 1000) + (o.first ?? 100) + i * (o.half ?? 500), ascending: i % 2 === 0, inclinationDeg: 28, r: [1, 0, 0] })),
  epoch: o.epoch ?? 1000, burns: (o.burns ?? []).map(([start, end]) => ({ start, end })), plane: o.plane ?? 'earth equator',
});
const at = (f: FlightCrossings, r: ReturnType<typeof followCrossing>) => (typeof r === 'string' ? r : f.list.indexOf(r));

describe('the selected node after the flight is flown again', () => {
  const a = flight({});
  it('is the one at the same time when nothing moved, though ones before it were missing', () => {
    const late = { ...a, list: a.list.slice(4) };
    expect(at(a, followCrossing(late.list[0], late, a))).toBe(4);
  });
  it('is the same one of the flight when the orbit or the launch time changed', () => {
    const b = flight({ first: 130, half: 700 });
    for (const i of [0, 3, 6]) expect(at(b, followCrossing(a.list[i], a, b))).toBe(i);
    const c = flight({ epoch: 90000 });
    expect(at(c, followCrossing(a.list[5], a, c))).toBe(5);
  });
  it('is the one of its leg: a longer burn before it does not make it another', () => {
    const b1 = flight({ burns: [[700, 720]] }), b2 = flight({ burns: [[700, 760]], half: 900 });
    // The first ascending one after the burn (1100 s) is the first after it still (1900 s).
    expect(at(b2, followCrossing(b1.list[2], b1, b2))).toBe(2);
  });
  it('stays with its node when a burn is added before it', () => {
    const b = flight({ burns: [[300, 310]], half: 520 });
    expect(at(b, followCrossing(a.list[4], a, b))).toBe(4);
  });
  it('is none, not a neighbor, when the flight ends before it, or on another plane', () => {
    const short = flight({ n: 3 });
    expect(followCrossing(a.list[6], a, short)).toBe('none');
    expect(followCrossing(a.list[2], a, flight({ plane: 'earth ecliptic' }))).toBe('none');
  });
  it('waits while a preview has not flown that far', () => {
    const b = flight({ first: 130, half: 700 });
    expect(followCrossing(a.list[6], a, b, 2000)).toBe('pending');
    expect(followCrossing(a.list[4], a, a, 1000)).toBe('pending');
  });
});
