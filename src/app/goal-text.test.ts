import { describe, expect, it } from 'vitest';
import { deltaVText, heldLine, timeLine, type Line, type Stand } from './goal-text';

const H = 3600, D = 86400, EPOCH = 1000;
const show = (l: Line | null) => (typeof l === 'string' || l === null ? l : l.map((x) => (typeof x === 'number' ? `<${x}>` : x)).join(''));
const at = (now: number, over: Partial<Stand> = {}): Stand => ({ now, known: true, settled: false, spent: true, ...over });
const ev = (missionTime: number, ok = true) => ({ missionTime, objectives: [{ objective: { kind: 'orbit' }, ok }, { objective: { kind: 'max-time' }, ok: true }] }) as never;

describe('the time limit', () => {
  it('is a finish still to come while projected, with the room left rounded down', () => {
    expect(show(timeLine(6 * D, true, ev(5 * D + 29 * 60), at(3 * D), false))).toBe(`on track to finish at <${5 * D + 29 * 60}>, 23.5 h before the limit`);
    expect(show(timeLine(6 * D, true, ev(2.75 * D), at(-Infinity), false))).toBe(`on track to finish at <${2.75 * D}>, 3.2 days before the limit`);
    expect(show(timeLine(6 * D, true, ev(6 * D - 130), at(D), false))).toBe(`on track to finish at <${6 * D - 130}>, 2 min before the limit`);
  });
  it('says so when it would be too late, and names no time when another goal is not reached', () => {
    expect(show(timeLine(6 * D, false, ev(6 * D + 5 * H), at(D), false))).toBe(`would finish at <${6 * D + 5 * H}>, 5.0 h after the limit`);
    expect(show(timeLine(6 * D, false, ev(6 * D, false), at(D), false))).toBe('no finish time yet: not every other goal is met as planned');
  });
  it('is in the past once finished; the core’s own text once it is done', () => {
    expect(show(timeLine(6 * D, true, ev(5 * D), at(5.1 * D, { known: false }), false))).toBe(`finished at <${5 * D}>, 24.0 h before the limit by the best estimate`);
    expect(timeLine(6 * D, true, ev(5 * D), at(5 * D), true)).toBeNull();
    expect(timeLine(6 * D, false, ev(6 * D, false), at(6 * D, { settled: true }), false)).toBeNull();
  });
});

describe('revolutions held', () => {
  const ok = { ok: true, at: EPOCH + 5 * D, detail: 'held 3 revolutions' };
  const no = (best: string) => ({ ok: false, detail: `orbit held for at most ${best} of 3 revolutions; first extrema periapsis 6578 km` });
  it('projected: what has been flown first, then when it completes', () => {
    expect(show(heldLine(3, ok, 1.5, EPOCH, at(3 * D)))).toBe(`1.5 of 3 so far; the third completes at <${5 * D}>`);
    expect(show(heldLine(3, ok, null, EPOCH, at(-Infinity)))).toBe(`0 of 3 so far; the third completes at <${5 * D}>`);
    expect(show(heldLine(8, ok, 0, EPOCH, at(D)))).toBe(`0 of 8 so far; all 8 complete at <${5 * D}>`);
    // It counts at the next high or low point.
    expect(show(heldLine(3, ok, 3, EPOCH, at(4.99 * D)))).toBe(`2.9 of 3 so far; the third completes at <${5 * D}>`);
  });
  it('out of reach: the most this flight gets to, and never as many as asked for', () => {
    expect(heldLine(3, no('1.50'), null, EPOCH, at(D))).toBe('only 1.50 of 3 by the end of the flight');
    expect(heldLine(3, no('3.00'), null, EPOCH, at(D))).toBe('only 2.99 of 3 by the end of the flight');
    expect(heldLine(3, no('0.00'), null, EPOCH, at(D))).toBe('only 0 of 3 by the end of the flight');
    expect(heldLine(3, no('1.50'), null, EPOCH, at(6 * D, { settled: true }))).toBe('1.50 of 3 at most');
  });
  it('complete', () => {
    expect(show(heldLine(3, ok, 3, EPOCH, at(5 * D)))).toBe(`3 of 3, completed at <${5 * D}>`);
    expect(show(heldLine(3, ok, 3, EPOCH, at(5.1 * D, { known: false })))).toBe(`3 of 3, completed at <${5 * D}> by the best estimate`);
    expect(heldLine(3, ok, 3, EPOCH, at(5 * D, { settled: true }))).toBe('3 of 3');
  });
});

it('delta-v: used only once it has been', () => {
  const text = 'used 13,707.0 of 14,390 m/s (ascent 9,384.0 + flight 4,323.0)';
  expect(deltaVText(text, at(D, { spent: false }))).toBe('will use 13,707.0 of 14,390 m/s (ascent 9,384.0 + flight 4,323.0)');
  expect(deltaVText(text, at(D, { known: false }))).toBe(`${text} by the best estimate`);
  expect(deltaVText(text, at(D))).toBe(text);
  expect(deltaVText(text, at(D, { spent: false, settled: true }))).toBe(text);
});
