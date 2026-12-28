// What the Flyby chain tab shows and counts in (system-view.ts): about the Sun exactly what it always was, and sensible about the rest.
import { describe, expect, it } from 'vitest';
import { openingChain } from './opening-chain';
import { onLook } from './pass-map-view';
import { BODY_DATA } from './physics';
import { systemsOf } from './planning-layer';
import { systemView } from './system-view';

const AU = 149597870700;
const DAY = 86400;
const ids = systemsOf(BODY_DATA).map((s) => s.center.id);

describe('the view of a system', () => {
  it('about the Sun: planets, days, years, AU, and the axes the map has always had', () => {
    const v = systemView();
    expect(systemView('sun')).toBe(v);
    expect([v.about, v.noun, v.tick, v.speed]).toEqual(['the Sun', 'planet', DAY, 1]);
    expect([...v.look.axes.x, ...v.look.axes.y]).toEqual([0.2 * AU, 52 * AU, 0.36 * AU, 62 * AU]);
    expect(v.range).toEqual({ unit: 'years', size: 365.25, usual: 2, least: 0.1, most: 10 });
    expect([v.long(123.4 * DAY), v.short(123.4 * DAY), v.long(12345 * DAY, true)]).toEqual(['123 days', '123 d', '12,345 days']);
    expect(v.bodies.every((b) => b.lines)).toBe(true);
    expect([v.far('venus'), v.hardly('venus')]).toEqual([1e11, 1e9]);
  });

  it('about Jupiter: moons, hours, thousands of km', () => {
    const v = systemView('jupiter');
    expect([v.about, v.noun, v.long(31 * 3600), v.look.unit.unit, v.range.unit]).toEqual(['Jupiter', 'moon', '31 h', 'thousand km', 'days']);
    expect(v.picks.map((p) => p.id)).toEqual(['io', 'europa', 'ganymede', 'callisto']);
    // (Times of day, where a leg takes hours.)
    expect(v.date(0)).toMatch(/\d\d:\d\d/);
  });

  it('every system has a map its members are on, and a chain to begin with', () => {
    expect(ids).toEqual(expect.arrayContaining(['sun', 'earth', 'jupiter', 'saturn', 'uranus', 'neptune', 'pluto']));
    for (const id of ids) {
      const v = systemView(id);
      for (const b of v.bodies) expect(onLook(b.orbit, v.look), `${id}: ${b.id}`).toBe(true);
      const { seq, times } = openingChain(8.5e8, v);
      expect(seq.every((s) => v.system.members.some((m) => m.id === s && m.useful)), id).toBe(true);
      for (let i = 1; i < times.length; i++) expect(times[i] - times[i - 1], id).toBeGreaterThanOrEqual(5 * v.tick);
      expect(times[0]).toBeGreaterThan(8.5e8);
    }
    expect(openingChain(8.5e8, systemView('jupiter')).seq).toEqual(['callisto', 'ganymede', 'callisto']);
  });
});
