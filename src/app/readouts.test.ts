/** The readouts list: sound, searchable, and quiet where there is nothing to show. */
import { describe, expect, it } from 'vitest';
import { DEFAULT_PICKS, GROUPS, READOUTS, parsePicks, readout, searchReadouts, type ReadoutSource } from './readouts';
import type { OrbitAtCursor } from './orbit-ui';
import { BODIES } from './physics';

const o = { bound: true, ra: 42164e3, rp: 6578e3, incDeg: 28.5, period: 37800, e: 0.73, r: 7000e3, speed: 9800, vr: 12, fpaDeg: 1 };
const at = (patch = {}): ReadoutSource => ({
  orbit: { body: 'earth', name: 'Earth', o: { ...o, ...patch }, alt: 0, plane: 'equator', mass: 1200, latLon: null, stage: null, over: null } as unknown as OrbitAtCursor,
  s: { focus: 3 }, frame: [], target: null, shownDv: () => null,
} as unknown as ReadoutSource);

describe('readouts', () => {
  it('ids are unique, every group is used, the defaults exist', () => {
    expect(new Set(READOUTS.map((r) => r.id)).size).toBe(READOUTS.length);
    expect(new Set(READOUTS.map((r) => r.name)).size).toBe(READOUTS.length);
    expect(new Set(READOUTS.map((r) => r.group))).toEqual(new Set(GROUPS));
    for (const id of DEFAULT_PICKS) expect(readout(id)).toBeDefined();
  });
  it('reads the orbit at the cursor', () => {
    expect(readout('ap').value(at())).toMatch(/^35,78\d km alt$/);
    expect(readout('inc').value(at())).toBe('28.500°');
    expect(readout('period').value(at())).toBe('10:30:00');
    expect(readout('ap').value(at({ bound: false }))).toBe('none (escape)');
  });
  it('a periapsis under the surface is a problem', () => {
    const R = BODIES.find((b) => b.id === 'earth')!.refRadius;
    expect(readout('pe').bad!(at({ rp: R + 1 }))).toBe(false);
    expect(readout('pe').bad!(at({ rp: R - 1 }))).toBe(true);
  });
  it('without an orbit there is no value, not a wrong one', () => {
    const none = { ...at(), orbit: null };
    for (const r of READOUTS.filter((x) => x.group === 'Orbit')) expect(r.value(none)).toBeNull();
  });
});

describe('the choice', () => {
  it('unreadable: the default; else the known ones, once each, in order', () => {
    expect(parsePicks(null)).toEqual([...DEFAULT_PICKS]);
    expect(parsePicks(['pe', 'gone', 'ap', 'pe', 4])).toEqual(['pe', 'ap']);
    expect(parsePicks([])).toEqual([]);
  });
  it('search finds by name or group, every word', () => {
    const ids = (q: string) => searchReadouts(q).flatMap((g) => g.items.map((i) => i.id));
    expect(ids('').length).toBe(READOUTS.length);
    expect(ids('apoapsis')).toEqual(['ap', 'toapo']);
    expect(ids('vehicle left')).toEqual(['dvleft', 'propleft']);
    expect(ids('delta-v left')).toEqual(['dvleft']);
    expect(readout('dvleft').name).toBe('Δv left at end'); // (the burn's own “Δv left” is another number: nodes.ts dvLeft)
    expect(ids('zzz')).toEqual([]);
  });
});
