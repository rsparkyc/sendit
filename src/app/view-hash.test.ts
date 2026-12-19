import { describe, expect, it } from 'vitest';
import { decodeView, encodeView, type UrlView } from './view-hash';

const V: UrlView = { focus: 'moon', frame: 'rot:earth:moon', t: 812345678.123456, warp: 5, paused: true, az: -1.2345678, el: 0.4321, dist: 3.84e8, node: 2, sep: null };

describe('view hash', () => {
  it('round trips within rounding', () => {
    const s = encodeView(V);
    expect(s).toMatch(/^1~moon~rot:earth:moon~812345678\.123~5~1~/);
    expect(encodeURIComponent(s)).toBe(s.replace(/:/g, '%3A'));
    const d = decodeView(s)!;
    expect(d.focus).toBe('moon');
    expect(d.frame).toBe('rot:earth:moon');
    expect(d.t).toBeCloseTo(V.t, 2);
    expect(d.warp).toBe(5);
    expect(d.paused).toBe(true);
    expect(Math.cos(d.az)).toBeCloseTo(Math.cos(V.az), 4);
    expect(Math.sin(d.az)).toBeCloseTo(Math.sin(V.az), 4);
    expect(d.el).toBeCloseTo(V.el, 4);
    expect(d.dist / V.dist).toBeCloseTo(1, 3);
    expect(d.node).toBe(2);
    expect(d.sep).toBeNull();
    expect(encodeView(d)).toBe(s);
  });

  it('ignores malformed or other-version values', () => {
    for (const bad of [null, '', 'x', '2~moon~in:earth~1~3~1~0~0~1~~', '1~moon~in:earth~1~3~1~0~0~1~~~', '1~moon~in:earth~abc~3~1~0~0~1~~', '1~m<x~in:earth~1~3~1~0~0~1~~', '1~moon~in:earth~1~3~2~0~0~1~~', '1~moon~in:earth~1~3~1~0~0~1e9~~']) {
      expect(decodeView(bad)).toBeNull();
    }
  });
});
