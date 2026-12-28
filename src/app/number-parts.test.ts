import { describe, expect, it } from 'vitest';
import { digitBeside, readNumber, showNumber, stepNumber, withUnit, wrapDegrees } from './number-parts';
import { limitTo } from './step';
import { partAt } from './time-parts';

const DEG = [1, 2] as const, KM = [0, 3] as const;
const text = (v: number, d: readonly [number, number] = DEG) => showNumber(v, d).text;

describe('what is shown', () => {
  it('the digits asked for, and more only while there are any', () => {
    expect([90, 72.5, 72.53, 72.5312, 0, 359.999].map((v) => text(v))).toEqual(['90.0', '72.5', '72.53', '72.53', '0.0', '360.0']);
    expect([185, 6563.137, 0.44, 1000, 1e9].map((v) => text(v, KM))).toEqual(['185', '6563.137', '0.44', '1000', '1000000000']);
  });
  it('a sign, but none for a zero', () => {
    expect(text(-28.5)).toBe('-28.5');
    expect(text(-0.001)).toBe('0.0');
    expect(text(-0)).toBe('0.0');
  });
  it('nothing when it is empty', () => {
    expect(showNumber(NaN, DEG)).toEqual({ text: '', parts: [] });
  });
  it('each digit where it says', () => {
    const { text: s, parts } = showNumber(-128.57, DEG);
    expect(s).toBe('-128.57');
    expect(parts.map((p) => [p.part, s.slice(p.from, p.to)])).toEqual([['2', '1'], ['1', '2'], ['0', '8'], ['-1', '5'], ['-2', '7']]);
    expect([0, 1, 3, 5, 7].map((at) => partAt(parts, at))).toEqual(['2', '2', '1', '-1', '-2']);
  });
});

describe('the digit beside', () => {
  const { parts } = showNumber(119.5, DEG);
  it('is the next one, and stays at the end', () => {
    expect((['2', '1', '0', '-1'] as const).map((p) => digitBeside(parts, p, 1))).toEqual(['1', '0', '-1', '-1']);
    expect((['2', '1', '0', '-1'] as const).map((p) => digitBeside(parts, p, -1))).toEqual(['2', '2', '1', '0']);
  });
  it('is the nearest one when the digit picked is not there now', () => {
    expect([digitBeside(parts, '-2', -1), digitBeside(parts, '-2', 1), digitBeside(parts, '3', 1), digitBeside(parts, '3', -1)]).toEqual(['-1', '-1', '2', '2']);
  });
});

describe('stepping', () => {
  it('leaves no noise behind, however often', () => {
    let v = 90;
    for (let k = 0; k < 1000; k++) v = stepNumber(v, '-1', 1);
    expect(v).toBe(190);
    expect(stepNumber(0.1, '-1', 2)).toBe(0.3);
    expect(stepNumber(100.1, '2', -1)).toBe(0.1);
    expect(stepNumber(1, '0', 0.1)).toBe(1.1);
  });
  it('keeps the digits that are not shown, and comes back to them', () => {
    expect(stepNumber(62.76691234, '0', 1)).toBe(63.76691234);
    for (const place of ['-1', '0', '1', '2'] as const) expect(stepNumber(stepNumber(62.76691234, place, 10), place, -10)).toBe(62.76691234);
  });
  it('is zero without a sign', () => {
    expect(Object.is(stepNumber(1, '0', -1), 0)).toBe(true);
    expect(stepNumber(0, '3', 1)).toBe(1000);
  });
  it('an angle goes round', () => {
    expect([359.5, 0, 360, 360.3, -0.5, -720].map(wrapDegrees)).toEqual([359.5, 0, 0, 0.3, 359.5, 0]);
  });
  it('stops at a limit, and from past one never goes the other way', () => {
    expect(limitTo(stepNumber(175, '1', 1), 175, 1, [0, 180])).toEqual({ t: 180, stopped: 'most' });
    expect(limitTo(stepNumber(200, '0', 1), 200, 1, [0, 180])).toEqual({ t: 200, stopped: 'most' });
    expect(limitTo(stepNumber(3000, '2', -1), 3000, -1, [2950, 1e9])).toEqual({ t: 2950, stopped: 'least' });
  });
});

describe('typing', () => {
  it('a plain number, to the bit what the text box made of it', () => {
    for (const s of ['62.7669', '0.1', '-28.5', '1e3', '.5', '148900000']) expect(readNumber(s, 'km')).toBe(Number(s));
    expect(readNumber(' 1,5 ', 'km')).toBe(1.5);
    expect(readNumber('−3', 'km')).toBe(-3);
  });
  it('or with its unit', () => {
    expect(['90°', '90 °', '90 deg', '90 degrees'].map((s) => readNumber(s, '°'))).toEqual([90, 90, 90, 90]);
    expect(['185 km', '185KM', '185'].map((s) => readNumber(s, 'km'))).toEqual([185, 185, 185]);
    expect(readNumber('340 s', 's')).toBe(340);
  });
  it('with commas between thousands only where such are asked for', () => {
    expect(['35,786', '-1,234,567.5', '35,786 km', '1,5', '1,2345'].map((s) => readNumber(s, 'km', true))).toEqual([35786, -1234567.5, 35786, 1.5, 1.2345]);
    expect(['35,786', '1,000.5'].map((s) => readNumber(s, 'km'))).toEqual([35.786, null]);
    expect(readNumber('1,00,000', 'km', true)).toBeNull();
  });
  it('nothing that is no number, or has another unit', () => {
    for (const s of ['', ' ', 'km', 'east', '185 m', '1,000.5', '90 90', 'Infinity', '1e999', 'NaN']) expect(readNumber(s, 'km'), s).toBeNull();
  });
  it('reads back what is shown', () => {
    for (const v of [90, 72.53, -28.5]) expect(readNumber(withUnit(text(v), '°'), '°')).toBe(v);
    expect([withUnit('185', 'km'), withUnit('3', '')]).toEqual(['185 km', '3']);
  });
});
