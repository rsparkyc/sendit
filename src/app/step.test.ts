import { describe, expect, it } from 'vitest';
import { DragSteps, levelOf, PX_PER_STEP, WheelSteps } from './step';

describe('levelOf', () => {
  const none = { shiftKey: false, altKey: false }, shift = { shiftKey: true, altKey: false }, alt = { shiftKey: false, altKey: true };
  const all = [0, 1, 2, 3, 4];
  it('is the chosen step without a modifier', () => {
    expect(all.map((l) => levelOf(none, l, 5))).toEqual(all);
  });
  it('Shift is one size larger and Alt one smaller, as far as there is one; Shift wins', () => {
    expect(all.map((l) => levelOf(shift, l, 5))).toEqual([1, 2, 3, 4, 4]);
    expect(all.map((l) => levelOf(alt, l, 5))).toEqual([0, 0, 1, 2, 3]);
    expect(levelOf({ shiftKey: true, altKey: true }, 2, 5)).toBe(3);
  });
});

describe('DragSteps', () => {
  it('gives one step per 12 px and keeps the rest', () => {
    const d = new DragSteps();
    expect(d.move(PX_PER_STEP - 1)).toBe(0);
    expect(d.move(1)).toBe(1);
    expect(d.move(30)).toBe(2);
    expect(d.move(6)).toBe(1);
  });
  it('is back where it began when the pointer is, however many moves it took', () => {
    const d = new DragSteps();
    let sum = 0;
    for (const px of [5, 9, 20, 3, -7, -18, -12]) sum += d.move(px);
    expect(sum).toBe(0);
  });
});

describe('WheelSteps', () => {
  const y = (deltaY: number, deltaMode = 0) => ({ deltaX: 0, deltaY, deltaMode });
  it('a notch is one step, up is more, in pixels or lines', () => {
    const w = new WheelSteps();
    expect(w.turn(y(-100))).toBe(1);
    expect(w.turn(y(120))).toBe(-1);
    expect(w.turn(y(-3, 1))).toBe(1);
    expect(w.turn(y(-360))).toBe(3);
  });
  it('small deltas add up, and turning back starts again', () => {
    const w = new WheelSteps();
    expect([w.turn(y(-20)), w.turn(y(-20)), w.turn(y(-20))]).toEqual([0, 0, 1]);
    expect(w.turn(y(-35))).toBe(0);
    expect(w.turn(y(10))).toBe(0);
    expect(w.turn(y(-45))).toBe(0);
    expect(w.turn(y(-45))).toBe(1);
  });
  it('takes the sideways wheel of a held Shift', () => {
    expect(new WheelSteps().turn({ deltaX: -100, deltaY: 0, deltaMode: 0 })).toBe(1);
  });
});
