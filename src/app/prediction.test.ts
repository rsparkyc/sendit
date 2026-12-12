import { describe, expect, it } from 'vitest';
import { WORLD_FINGERPRINT, type MissionPlan } from './mission-layer';
import { initialPlan, missionById } from './missions';
import { DEFAULT_SECONDS_PER_STEP, lastActionMet, measuredPace, MIN_PREDICTION_TAIL, predictionEnd } from './prediction';
import { DAY } from './time';

const base = (): MissionPlan => ({ ...initialPlan(missionById('sandbox')!, WORLD_FINGERPRINT), duration: 365 * DAY });
const burn = (start: number, duration: number) => ({ start, duration, engine: 0, direction: [1, 0, 0] as [number, number, number], frame: { kind: 'inertial' as const } });

describe('prediction horizon (#143)', () => {
  it('runs past the last burn end by the step budget', () => {
    const p = { ...base(), burns: [burn(2 * DAY, 100)] };
    expect(lastActionMet(p)).toBe(2 * DAY + 100);
    expect(predictionEnd(p, { cursorMet: 0, steps: 1000, secondsPerStep: 60 })).toBe(2 * DAY + 100 + 60_000);
  });

  it('runs past the cursor when it is later than the last action', () => {
    const p = { ...base(), burns: [burn(DAY, 100)] };
    expect(predictionEnd(p, { cursorMet: 10 * DAY, steps: 1000, secondsPerStep: 60 })).toBe(10 * DAY + 60_000);
  });

  it('never passes the plan length', () => {
    const p = { ...base(), duration: 5 * DAY };
    expect(predictionEnd(p, { cursorMet: 4 * DAY, steps: 1e6, secondsPerStep: 600 })).toBe(5 * DAY);
  });

  it('uses the default pace before a measurement and a minimum tail', () => {
    const p = base();
    const from = lastActionMet(p);
    expect(predictionEnd(p, { cursorMet: NaN, steps: 10_000, secondsPerStep: NaN })).toBe(from + 10_000 * DEFAULT_SECONDS_PER_STEP);
    expect(predictionEnd(p, { cursorMet: NaN, steps: 0, secondsPerStep: 60 })).toBe(from + MIN_PREDICTION_TAIL);
  });

  it('measures pace from a run', () => {
    expect(measuredPace(0, 1280, 10)).toBe(128);
    expect(measuredPace(0, 1000, 10)).toBe(128);
    expect(measuredPace(0, 1000, 0)).toBeNull();
    expect(measuredPace(10, 10, 5)).toBeNull();
  });
});
