import { describe, expect, it } from 'vitest';
import { BODIES } from './physics';
import { deriveMeta } from './body-meta';
import { autoPaths, cleanPathModes, commonAncestor, resolvePaths } from './orbit-lines';

const PARENTS = deriveMeta(BODIES).map((m) => m.parent);
const ix = (id: string) => BODIES.findIndex((b) => b.id === id);
const shown = (v: readonly boolean[]) => BODIES.filter((_, i) => v[i]).map((b) => b.id).sort();
const sun = ix('sun'), earth = ix('earth'), moon = ix('moon'), mars = ix('mars'), jupiter = ix('jupiter');

describe('orbit-line auto rule', () => {
  it('hides the outer planets in a heliocentric view of a Moon mission', () => {
    const v = autoPaths({ parents: PARENTS, center: sun, named: [moon], approached: [earth, moon], focus: null });
    expect(shown(v)).toEqual(['earth', 'moon']);
  });

  it('treats the barycentric frame like the root', () => {
    const v = autoPaths({ parents: PARENTS, center: null, named: [moon], approached: [earth], focus: null });
    expect(v[ix('neptune')]).toBe(false);
    expect(v[earth] && v[moon]).toBe(true);
  });

  it('shows every planet for an interplanetary mission', () => {
    const v = autoPaths({ parents: PARENTS, center: sun, named: [mars], approached: [earth], focus: null });
    for (const id of ['mercury', 'venus', 'earth', 'mars', 'jupiter', 'neptune']) expect(v[ix(id)], id).toBe(true);
    expect(v[sun]).toBe(false);
    expect(v[moon]).toBe(false); // not the center's child, not named
  });

  it('shows the center parent and children in a geocentric view', () => {
    const v = autoPaths({ parents: PARENTS, center: earth, named: [moon], approached: [earth], focus: null });
    expect(shown(v)).toEqual(['moon', 'sun']);
  });

  it('shows the Earth seen from the Moon', () => {
    const v = autoPaths({ parents: PARENTS, center: moon, named: [moon], approached: [earth, moon], focus: null });
    expect(v[earth]).toBe(true);
    expect(v[moon]).toBe(false);
  });

  it('adds the focused body with its chain', () => {
    const io = ix('io');
    const v = autoPaths({ parents: PARENTS, center: sun, named: [moon], approached: [earth], focus: io >= 0 ? io : jupiter });
    expect(v[jupiter]).toBe(true);
    if (io >= 0) expect(v[io]).toBe(true);
    expect(v[ix('saturn')]).toBe(false);
  });

  it('adds the target with its chain, and nothing else', () => {
    const inp = { parents: PARENTS, center: sun, named: [moon], approached: [earth], focus: null };
    expect(shown(autoPaths({ ...inp, target: mars }))).toEqual([...shown(autoPaths(inp)), 'mars'].sort());
  });

  it('shows the center children in a sandbox', () => {
    const v = autoPaths({ parents: PARENTS, center: sun, named: [], approached: [earth], focus: null });
    expect(v[ix('neptune')]).toBe(true);
  });

  it('commonAncestor', () => {
    expect(commonAncestor(PARENTS, [moon, earth])).toBe(earth);
    expect(commonAncestor(PARENTS, [moon, mars])).toBe(sun);
    expect(commonAncestor(PARENTS, [])).toBe(-1);
  });
});

describe('overrides', () => {
  it('show / hide win over auto', () => {
    expect(resolvePaths(['a', 'b', 'c'], { a: 'hide', b: 'show' }, [true, false, true])).toEqual([false, true, true]);
  });
  it('cleans persisted values', () => {
    expect(cleanPathModes({ a: 'show', b: 'auto', c: 3, d: 'hide' })).toEqual({ a: 'show', d: 'hide' });
    expect(cleanPathModes(null)).toEqual({});
  });
});
