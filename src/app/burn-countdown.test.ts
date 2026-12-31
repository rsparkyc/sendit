import { afterEach, describe, expect, it } from 'vitest';
import { burnCount, burnCountdown, countdownText, listTimeTip, nextListTime, onBurnCountdown, separationCount, setBurnCountdown } from './burn-countdown';
import { ignite, nowMet } from './flight';
import { makePlan, type MissionPlan } from './mission-layer';
import { setTimeMode, timeMode } from './timefmt';

afterEach(() => setTimeMode('met'));
afterEach(() => setBurnCountdown(false));

describe('a click on a time in the Burns list', () => {
  const form = () => (burnCountdown() ? 'countdown' : timeMode());

  it('goes T+ → countdown → UTC → T+; from TDB to T+', () => {
    const seen = [form()];
    for (let k = 0; k < 4; k++) { nextListTime(); seen.push(form()); }
    expect(seen).toEqual(['met', 'countdown', 'utc', 'met', 'countdown']);
    setTimeMode('tdb');
    nextListTime();
    expect(form()).toBe('met');
  });

  it('counts down over T+ only: another time display ends it, and it cannot start under one', () => {
    let told = 0;
    const off = onBurnCountdown(() => told++);
    setBurnCountdown(true);
    expect(timeMode()).toBe('met');
    setTimeMode('utc');
    expect([burnCountdown(), told]).toEqual([false, 2]);
    setBurnCountdown(true);
    expect([burnCountdown(), told]).toEqual([false, 2]);
    setTimeMode('met');
    expect(burnCountdown()).toBe(false);
    off();
  });

  it('the tooltip says the time and what the next click does', () => {
    expect(listTimeTip(6000, 'Time to separation, at')).toMatch(/ UTC · click to count down/);
    setBurnCountdown(true);
    expect(listTimeTip(6000, 'Time to separation, at')).toMatch(/^Time to separation, at T\+01:40:00 · .* UTC · click to show times as UTC/);
    expect(listTimeTip(6000, '')).toMatch(/^T\+01:40:00 · /);
    setTimeMode('utc');
    expect(listTimeTip(6000, '')).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d UTC · T\+01:40:00 MET · click to show times as MET/);
  });
});

describe('countdown text', () => {
  it('days and hours far off, seconds within a day', () => {
    expect([192 * 86400 + 11 * 3600 + 3599, 86400, 86399.9, 9 * 3600 + 69, 3600, 69, 9.9, 0.5].map(countdownText))
      .toEqual(['in 192d 11h', 'in 1d 00h', 'in 23h 59m 59s', 'in 9h 01m 09s', 'in 1h 00m 00s', 'in 1m 09s', 'in 9s', 'in 0s']);
    expect(countdownText(NaN)).toBe('—');
  });

  const plan: MissionPlan = makePlan({
    data: 'abcdef01', epoch: 852_000_000, duration: 100_000, rtol: 1e-10, start: { kind: 'state', center: 'earth', state: [7e6, 0, 0, 0, 7546, 0] },
    spacecraft: { wetMass: 30000, dryMass: 12000, engines: [{ thrust: 10e3, isp: 450 }] },
    burns: [1000, 5000].map((start) => ({ start, duration: 100, engine: 0, direction: [1, 0, 0], frame: { kind: 'orbital', body: 'earth' } })),
  });

  it('a burn: to its ignition from the flight\'s start, then from now; due, burning, flown', () => {
    const at = (now: number | null, p = plan) => [0, 1].map((i) => burnCount({ plan: p, now }, i));
    const start = nowMet({ plan, now: null });
    expect(at(null)).toEqual([countdownText(1000 - start), countdownText(5000 - start)]);
    expect(at(970)).toEqual(['in 30s', 'in 1h 07m 10s']);
    expect(at(1000)).toEqual(['due', 'in 1h 06m 40s']);
    const fired = ignite(plan, () => '1111111111111111');
    expect(at(1000, fired)[0]).toBe('burning');
    expect(at(1099, fired)[0]).toBe('burning');
    expect(at(1100, fired)).toEqual(['flown', 'in 1h 05m 00s']);
  });

  it('a separation: to its time, then done', () => {
    expect(separationCount({ plan, now: 1000 }, 1010)).toBe('in 10s');
    expect(separationCount({ plan, now: 1010 }, 1010)).toBe('done');
  });
});
