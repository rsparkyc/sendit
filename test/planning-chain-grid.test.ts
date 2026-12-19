// The Flyby chain tab's plots (planning/chain-grid.ts): what moves with what (the coupling rules), and each
// cell's cost against evaluateChain at the dates the cell stands for.
import { beforeAll, describe, expect, it } from 'vitest';
import { realEphemeris } from './helpers/real-world';
import { J2000_BODIES } from '../src/physics/solar-system';
import { utcToTdb } from '../src/planning/bodies';
import { evaluateChain, type LegSpec } from '../src/planning/flyby';
import { ChainSolver, cheapestCell, dayTime, GridJob, minStopDeparture, nearestWithinBudget, resonantFlags, retime, setDeparture, setFlightTime, stretchedLeg, timeDay, type ChainSpec, type GridWindow, type LegGrid, type ReturnTimes } from '../src/planning/chain-grid';

const DAY = 86400;
const MIN = 5 * DAY;

describe('chain coupling', () => {
  const none: ReturnTimes = { after: () => NaN, before: () => NaN };
  const plain = [false, false, false];
  const T = [0, 100, 300, 600].map((d) => d * DAY);
  const days = (t: number[]) => t.map((x) => x / DAY);

  it('flight time: later stops move along and keep their flight times', () => {
    expect(days(setFlightTime(T, plain, 1, 250 * DAY, MIN, none))).toEqual([0, 100, 350, 650]);
    expect(days(setFlightTime(T, plain, 0, 1 * DAY, MIN, none))).toEqual([0, 5, 205, 505]);
  });

  it('departure: the first leg moves the launch, a later one stretches the leg before it and the launch stays', () => {
    expect(days(setDeparture(T, plain, 0, 10 * DAY, MIN, none))).toEqual([10, 110, 310, 610]);
    expect(days(setDeparture(T, plain, 1, 130 * DAY, MIN, none))).toEqual([0, 130, 330, 630]);
    expect(days(setDeparture(T, plain, 2, 280 * DAY, MIN, none))).toEqual([0, 100, 280, 580]);
    // Not before the leg before it can get there.
    expect(days(setDeparture(T, plain, 2, 50 * DAY, MIN, none))).toEqual([0, 100, 105, 405]);
    expect(minStopDeparture(T, plain, 2, MIN, none) / DAY).toBe(105);
    expect(minStopDeparture(T, plain, 0, MIN, none)).toBe(-Infinity);
  });

  it('a resonant leg is never stretched: it moves as a block and the leg before it takes up the change', () => {
    const res = [false, true, false];
    const year: ReturnTimes = { after: (_, t) => t + 365 * DAY, before: (_, t) => t - 365 * DAY };
    const t = retime(T, res, year);
    expect(days(t)).toEqual([0, 100, 465, 765]);
    expect(stretchedLeg(res, 2)).toBe(0);
    expect(stretchedLeg(res, 1)).toBe(0);
    expect(stretchedLeg(res, 0)).toBe(-1);
    expect(days(setDeparture(t, res, 2, 485 * DAY, MIN, year))).toEqual([0, 120, 485, 785]);
    expect(days(setFlightTime(t, res, 0, 110 * DAY, MIN, year))).toEqual([0, 110, 475, 775]);
    expect(days(setFlightTime(t, res, 1, 7 * DAY, MIN, year))).toEqual(days(t));
    expect(minStopDeparture(t, res, 2, MIN, year) / DAY).toBe(370);
    // Two in a row move together.
    const two = [false, true, true, false];
    const u = retime([0, 100, 200, 300, 400].map((d) => d * DAY), two, year);
    expect(days(setDeparture(u, two, 3, 840 * DAY, MIN, year))).toEqual([0, 110, 475, 840, 940]);
  });

  it('cheapest cell skips flybys that are too low; the nearest cell within budget is measured in days', () => {
    const win: GridWindow = { x0: 0, y0: 50, sx: 1, sy: 10, nx: 3, ny: 2 };
    const g: LegGrid = { leg: 0, win, total: Float32Array.from([NaN, 5, 4, 3, 9, 6]), low: Uint8Array.from([0, 0, 0, 1, 0, 0]), vOut: new Float32Array(6), match: new Float32Array(6) };
    expect(cheapestCell(g)).toBe(2);
    expect(cheapestCell({ total: Float32Array.from([NaN, 2]), low: Uint8Array.from([0, 1]) })).toBe(-1);
    const t = [dayTime(1), dayTime(1 + 60)];
    expect(timeDay(t[0])).toBe(1);
    expect(nearestWithinBudget([g], t, 5)).toEqual({ leg: 0, cell: 1 });
    expect(nearestWithinBudget([g], t, 6)).toEqual({ leg: 0, cell: 5 });
    expect(nearestWithinBudget([g], t, 3.5)).toBeNull();
  });
});

describe.skipIf(!realEphemeris)('chain grids against evaluateChain', () => {
  beforeAll(() => realEphemeris!.ensure(utcToTdb(2028, 1, 1), utcToTdb(2042, 1, 1)), 600_000);
  const day = (y: number, m: number, d: number) => dayTime(Math.round(timeDay(utcToTdb(y, m, d))));

  /** Each case: every 7th cell of every plottable leg equals evaluateChain at the dates the coupling rules give. */
  function check(seq: string[], legs: LegSpec[], start: number, tofDays: number[]): { finite: number; lows: number } {
    const c: ChainSpec = { seq, legs };
    const s = new ChainSolver(realEphemeris!, J2000_BODIES);
    const R = s.returns(c);
    const res = resonantFlags(legs);
    const raw = [start];
    for (const d of tofDays) raw.push(raw[raw.length - 1] + d * DAY);
    const times = retime(raw, res, R);
    let finite = 0, lows = 0;
    for (let k = 0; k < legs.length; k++) {
      if (res[k]) continue;
      const nx = 15, ny = 14;
      const win: GridWindow = { x0: Math.round(timeDay(times[k])) - 70, y0: Math.max(5, Math.round((times[k + 1] - times[k]) / DAY) - 70), sx: 10, sy: 10, nx, ny };
      const job = new GridJob(s, c, times, k, win, realEphemeris!.gm, { minTof: MIN });
      let steps = 1;
      while (!job.step(() => true)) steps++;
      expect(steps).toBe(nx);
      const g = job.grid;
      for (let q = 0; q < nx * ny; q += 7) {
        const i = q % nx, j = (q - i) / nx;
        const x = dayTime(win.x0 + i * win.sx);
        if (x < minStopDeparture(times, res, k, MIN, R)) {
          expect(g.total[q]).toBeNaN();
          continue;
        }
        const t = setFlightTime(setDeparture(times, res, k, x, MIN, R), res, k, (win.y0 + j * win.sy) * DAY, MIN, R);
        const e = evaluateChain(realEphemeris!, J2000_BODIES, seq, t, { legs });
        if (!e.ok) {
          expect(g.total[q]).toBeNaN();
          continue;
        }
        finite++;
        // A resonant leg before this one returns within seconds of the cell's date, not exactly on it.
        expect(Math.abs(g.total[q] - e.totalDv), `leg ${k + 1} cell ${i},${j}`).toBeLessThan(res.some(Boolean) ? 0.5 : 0.01);
        const low = e.flybys.some((f) => f.poweredBelowMin);
        if (low) lows++;
        expect(!!g.low[q]).toBe(low);
        const v = k === 0 ? Math.sqrt(e.c3) : e.flybys[k - 1].vInfOutMag;
        expect(Math.abs(g.vOut[q] - v)).toBeLessThan(res.some(Boolean) ? 0.5 : 0.01);
        if (k > 0) expect(Math.abs(g.match[q] - e.flybys[k - 1].mismatch)).toBeLessThan(res.some(Boolean) ? 0.5 : 0.01);
      }
    }
    console.log(`${seq.join('-')}: ${finite} cells compared, ${lows} with a low flyby`);
    expect(finite).toBeGreaterThan(20);
    return { finite, lows };
  }

  it('zero-revolution legs, with a way round chosen', () => {
    const n = check(['earth', 'venus', 'earth', 'mars'], [{}, {}, {}], day(2031, 6, 2), [174, 332, 334]);
    // Both kinds of cell are covered: flyable, and with a flyby too low.
    expect(n.lows).toBeGreaterThan(5);
    expect(n.finite - n.lows).toBeGreaterThan(5);
    check(['earth', 'venus', 'earth', 'mars'], [{}, { type: 'long' }, { type: 'short' }], day(2031, 6, 2), [174, 332, 334]);
  }, 120_000);
  it('N-revolution legs: the branch the chain check picks, and a fixed one', () => {
    check(['earth', 'venus', 'venus', 'earth'], [{}, { revs: 1 }, { revs: 1 }], day(2031, 6, 2), [174, 500, 620]);
    check(['earth', 'venus', 'earth'], [{}, { revs: 1, branch: 'right' }], day(2031, 6, 2), [174, 620]);
  }, 120_000);
  it('resonant returns before and after a plotted leg', () => {
    check(['earth', 'venus', 'earth', 'earth', 'mars'], [{}, {}, { resonance: { m: 2, n: 1 }, crank: 0.4 }, {}], day(2031, 6, 2), [174, 332, 1, 334]);
    check(['earth', 'venus', 'venus', 'earth'], [{}, { resonance: 'half', crank: 1 }, {}], day(2031, 6, 2), [174, 1, 200]);
  }, 120_000);

  it('nothing outside the date range, and the chain is whole up to it', () => {
    const c: ChainSpec = { seq: ['earth', 'venus', 'earth', 'earth'], legs: [{}, {}, { resonance: { m: 1, n: 1 } }] };
    const to = day(2033, 10, 1);
    const run = (s: ChainSolver) => {
      const t = retime([day(2031, 6, 2), day(2031, 11, 23), day(2032, 1, 20), day(2033, 1, 20)], resonantFlags(c.legs), new ChainSolver(realEphemeris!, J2000_BODIES).returns(c));
      const job = new GridJob(s, c, t, 1, { x0: Math.round(timeDay(t[1])), y0: 10, sx: 5, sy: 10, nx: 4, ny: 40 }, realEphemeris!.gm, { minTof: MIN });
      job.step();
      return job.grid;
    };
    const all = run(new ChainSolver(realEphemeris!, J2000_BODIES));
    const cut = run(new ChainSolver(realEphemeris!, J2000_BODIES, { from: day(2030, 1, 1), to }));
    let kept = 0;
    cut.total.forEach((v, q) => {
      if (Number.isNaN(v)) return;
      kept++;
      expect(v).toBe(all.total[q]);
    });
    expect(kept).toBeGreaterThan(0);
    expect(kept).toBeLessThan(all.total.filter((v) => !Number.isNaN(v)).length);
  }, 120_000);

  it('a leg solved once is remembered', () => {
    const c: ChainSpec = { seq: ['earth', 'venus', 'earth', 'mars'], legs: [{}, {}, {}] };
    const s = new ChainSolver(realEphemeris!, J2000_BODIES);
    const t = [day(2031, 6, 2)];
    for (const d of [174, 332, 334]) t.push(t[t.length - 1] + d * DAY);
    const win: GridWindow = { x0: Math.round(timeDay(t[1])) - 40, y0: 250, sx: 3, sy: 3, nx: 24, ny: 20 };
    const run = (times: number[]) => new GridJob(s, c, times, 1, win, realEphemeris!.gm, { minTof: MIN }).step();
    run(t);
    const first = s.solved;
    run(t);
    expect(s.solved).toBe(first);
    // A later launch: only the leg from the launch to each flyby date is new.
    run(setDeparture(t, [false, false, false], 0, t[0] + DAY, MIN, s.returns(c)));
    expect(s.solved - first).toBeLessThanOrEqual(win.nx);
  }, 120_000);
});
