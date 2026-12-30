/** What the map says about the planned ship (profile-view.ts), and where it puts it (profile-map.ts). */
import { describe, expect, it } from 'vitest';
import type { Pass } from './profile';
import { passOff } from './profile';
import { plannedTrajectory } from './profile-map';
import type { AppState } from './store';
import { atPass, livePairs, offText, passAround, passPairs, shipAtPassLabel, shipLabel, shipOff, type PassPair } from './profile-view';
import { stateAt } from './trajectory';

const HOUR = 3600, DAY = 86400;
const pass = (body: string, t: number, x: Partial<Pass> = {}): Pass => ({ body, t, altitude: 3.009e6, speed: 1.1e4, theta: 10, vinf: 7200, impact: false, at: [9.387e6, 0, 0], leaves: null, ...x });
const pair = (planned: Pass, now: Pass | null): PassPair => ({ planned, now, off: now && passOff(planned, now) });
/** The Earth passed 9.47 h late and far off, as on the flight this was made for (PR #376). */
const T = 100 * DAY;
const late = pair(pass('earth', T), pass('earth', T + 34_080, { altitude: 3.2179e8, at: [3.2817e8, 0, 0] }));
const V = [0, 7200, 0];

describe('how far the ship is from the planned one', () => {
  it('says the time the pass itself says, and "away" where most of it is to the side', () => {
    const to = [-3.2817e8, 34_080 * 7200, 0];
    expect(shipOff(to, V, late)).toBe('410,000 km away, 9 h late at Earth');
    expect(shipOff(to, V, late, true)).toBe('410,000 km away, 9 h late');
    expect(shipAtPassLabel(late.planned, shipOff(to, V, late, true))).toBe('Planned Earth pass · your ship is 410,000 km away, 9 h late');
  });

  it('ahead or behind only along the flight, next to a pass, and never against its time', () => {
    const early = pair(pass('earth', T), pass('earth', T - 4 * HOUR)), onTime = pair(pass('earth', T), pass('earth', T + 60));
    expect(shipOff([0, -1e8, 1e7], V, early)).toBe('100,000 km ahead, 4 h early at Earth');
    expect(shipOff([0, 1e8, 1e7], V, late)).toBe('100,000 km behind, 9 h late at Earth');
    expect(shipOff([0, 1e8, 1e7], V, early)).toBe('100,000 km away, 4 h early at Earth');
    expect(shipOff([0, 4e5, 0], V, onTime)).toBe('400 km behind');
    // Between passes there is no being late for anything, and one that is missed altogether has no time.
    expect(shipOff([0, 1e8, 0], V, null)).toBe('100,000 km away');
    expect(shipOff([0, 1e8, 0], V, pair(late.planned, null))).toBe('100,000 km behind');
    expect(shipOff([0, 0, 0], V, null)).toBe('0 m away');
  });

  it('has the same time as the label of the pass', () => {
    const p: PassPair = { ...late, off: { ...late.off!, astray: { cost: 240 } } };
    const said = /\d+ h late/.exec(offText(p))![0];
    expect(shipOff([0, 1e8, 0], V, p)).toContain(said);
  });

  it('says nothing where there is no ship to tell of', () => expect(shipLabel(null)).toBe('Planned ship'));
});

it('follows a burn while it is dragged, where the other marks wait for the whole flight', () => {
  const ev = (t: number) => ({ kind: 'periapsis', body: 'earth', t, distance: 2e7, altitude: 1.36e7, speed: 1e4, rel: [2e7, 0, 0, 0, 1e4, 0], mass: 1 });
  const planned = { passes: [pass('earth', T)] }, at = (dt: number, preview: number | null) => ({ planned, replay: { preview, result: { events: [ev(T + dt)] } } }) as unknown as AppState;
  const before = at(9 * HOUR, null), during = at(2 * HOUR, 1e9), after = at(2 * HOUR, null);
  expect(livePairs(before)[0].off!.t).toBe(9 * HOUR);
  expect(livePairs(during)[0].off!.t).toBe(2 * HOUR);
  expect(livePairs(during)).toBe(livePairs(during)); // (worked out once for each step of the drag)
  expect(passPairs(during)[0].off!.t).toBe(9 * HOUR);
  expect(livePairs(after)).toBe(passPairs(after));
});

describe('the pass a ship is on its way through', () => {
  const pairs = [pair(pass('venus', 0), pass('venus', 0)), late, pair(pass('earth', T + 700 * DAY), null)];
  it('is the one it comes by within days, planned or as expected; none in between', () => {
    expect(passAround(pairs, 0)).toBe(0);
    expect(passAround(pairs, 40 * DAY)).toBeNull();
    expect(passAround(pairs, T - 3 * DAY)).toBe(1);
    expect(passAround(pairs, T - 4 * DAY)).toBeNull();
    expect(passAround(pairs, T + 3.5 * DAY)).toBe(1); // (3.1 days after the expected one)
    expect(passAround(pairs, T + 700 * DAY)).toBe(2);
    expect(passAround([], 0)).toBeNull();
  });

  it('about a planet with moons it is the nearest in time, for hours only', () => {
    const moons = [pair(pass('io', 0, { vinf: null, speed: 100 }), null), pair(pass('io', 1.77 * DAY), null)];
    expect(passAround(moons, 2 * HOUR)).toBe(0);
    expect(passAround(moons, 20 * HOUR)).toBeNull();
    expect(passAround(moons, 1.75 * DAY)).toBe(1);
  });

  it('is at the pass only at its time', () => {
    expect(atPass(late, T)).toBe(true);
    expect(atPass(late, T + HOUR)).toBe(false);
  });
});

it('between two points near a body the planned ship is on the curve, not on the straight line', () => {
  // A quarter of a circle of 10,000 km in 16 points, each with its mass, as the flight's samples are.
  const R = 1e7, w = Math.sqrt(3.986e14 / R ** 3), N = 16, step = Math.PI / 2 / (N - 1) / w;
  const on = (t: number) => [R * Math.cos(w * t), R * Math.sin(w * t), 0, -R * w * Math.sin(w * t), R * w * Math.cos(w * t), 0];
  const path = plannedTrajectory(Float64Array.from(Array.from({ length: N }, (_, i) => [i * step, ...on(i * step), 1000]).flat()));
  const x = new Float64Array(6), t = 7.5 * step, want = on(t), a = on(7 * step), b = on(8 * step);
  expect(stateAt(path, t, x)).toBe(true);
  expect(Math.hypot(x[0] - want[0], x[1] - want[1])).toBeLessThan(20);
  expect(Math.hypot((a[0] + b[0]) / 2 - want[0], (a[1] + b[1]) / 2 - want[1])).toBeGreaterThan(10e3);
  // Nowhere before it begins, or once it is over.
  expect(stateAt(path, -1, x) || stateAt(path, N * step, x)).toBe(false);
});
