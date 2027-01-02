/** Playing the time cursor through the flight (look-through.ts): which clock runs, where it goes and stops, and what Space means. */
import { describe, expect, it } from 'vitest';
import { cursorText } from './clock-ui';
import { flying, lookingThrough, pauseLook, playKey, startLook, stepLook } from './look-through';
import type { AppState } from './store';

const SPAN = [1000, 5000] as const;
const base = { t: 2000, loadingTarget: null, paused: true, clock: 'flight', lookHeld: null } as Pick<AppState, 't' | 'loadingTarget' | 'paused' | 'clock' | 'lookHeld'>;
type S = typeof base;
const after = (s: S, patch: Partial<AppState>): S => ({ ...s, ...patch }) as S;

describe('which clock runs', () => {
  it('one of them, or neither', () => {
    for (const clock of ['flight', 'cursor'] as const) {
      expect([flying({ paused: true, clock }), lookingThrough({ paused: true, clock })]).toEqual([false, false]);
      expect([flying({ paused: false, clock }), lookingThrough({ paused: false, clock })]).toEqual([clock === 'flight', clock === 'cursor']);
    }
  });
});

describe('a look-through', () => {
  it('starts where the cursor is, and touches nothing but the view', () => {
    const p = startLook(base, SPAN);
    expect(p).toEqual({ paused: false, clock: 'cursor', lookHeld: null });
    // (Still loading: from where the cursor is going.)
    expect(startLook({ ...base, loadingTarget: 3000 }, SPAN)).not.toHaveProperty('loadingTarget');
  });
  it('starts over from the end, or past it, and comes onto the flight from before it', () => {
    expect(startLook({ ...base, t: 5000 }, SPAN).loadingTarget).toBe(1000);
    expect(startLook({ ...base, t: 4999.9999 }, SPAN).loadingTarget).toBe(1000);
    expect(startLook({ ...base, t: 9000 }, SPAN).loadingTarget).toBe(1000);
    expect(startLook({ ...base, loadingTarget: 5000 }, SPAN).loadingTarget).toBe(1000);
    expect(startLook({ ...base, t: 10 }, SPAN).loadingTarget).toBe(1000);
  });
  it('goes on by the time that passed and stops exactly at the end', () => {
    expect(stepLook(2000, 50, SPAN)).toEqual({ t: 2050, stop: false });
    expect(stepLook(4990, 50, SPAN)).toEqual({ t: 5000, stop: true });
  });
  it('stays on the flight when an edit changes it under way', () => {
    expect(stepLook(4000, 1, [1000, 3000])).toEqual({ t: 3000, stop: true });
    expect(stepLook(1000, 1, [2000, 3000])).toEqual({ t: 2000, stop: false });
  });
});

describe('Space', () => {
  const playing = after(base, startLook(base, SPAN));
  it('pauses whichever runs', () => {
    expect(playKey(playing)).toBe('pause');
    expect(playKey({ ...base, paused: false })).toBe('pause');
  });
  it('flies when nothing was looked through', () => expect(playKey(base)).toBe('fly'));
  it('goes on with a paused look-through until the cursor is moved', () => {
    const held = after({ ...playing, t: 2500 }, pauseLook({ ...playing, t: 2500 }));
    expect(held.paused).toBe(true);
    expect(playKey(held)).toBe('look');
    expect(playKey({ ...held, t: 2600 })).toBe('fly');
    expect(playKey({ ...held, loadingTarget: 2600 })).toBe('fly');
  });
  it('also when it was paused while planet positions load: the cursor comes to where it was going', () => {
    const held = after({ ...playing, loadingTarget: 2700 }, pauseLook({ ...playing, loadingTarget: 2700 }));
    expect(playKey(held)).toBe('look');
    expect(playKey({ ...held, t: 2700, loadingTarget: null })).toBe('look');
  });
});

it('the clock bar says that it is a look-through', () => {
  const s = { plan: { epoch: 0 }, now: 1000, t: 1000, paused: false, clock: 'cursor' } as Parameters<typeof cursorText>[0];
  expect(cursorText(s)).toBe('Looking through: at now');
  expect(cursorText({ ...s, t: 4600 })).toBe('Looking through: 1 h 00 m ahead of now');
  expect(cursorText({ ...s, t: 940 })).toBe('Looking through: 1 m before now');
  expect(cursorText({ ...s, t: 4600, paused: true })).toBe('Looking 1 h 00 m ahead of now');
});
