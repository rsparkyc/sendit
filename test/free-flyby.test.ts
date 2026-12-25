// Snapping a chain plot's dot to its free-flyby line (app/free-flyby.ts): against evaluateChain on real dates.
import { beforeAll, describe, expect, it } from 'vitest';
import { realEphemeris } from './helpers/real-world';
import { findZero, freeLine, nearestOnLine, SNAP_PX, snapToFree, type FreeSearch } from '../src/app/free-flyby';
import { verdict } from '../src/app/flyby-view';
import { calendarToTdb } from '../src/app/time';
import { J2000_BODIES } from '../src/physics/solar-system';
import { evaluateChain, type LegSpec } from '../src/planning/flyby';
import { ChainSolver, dayTime, GridJob, lineFlyby, resonantFlags, setDeparture, setFlightTime, timeDay, type GridWindow } from '../src/planning/chain-grid';

const DAY = 86400;
const MIN = 5 * DAY;
const at = (year: number, month: number, day: number) => calendarToTdb({ year, month, day, hour: 0, minute: 0, second: 0 });

describe('finding the line', () => {
  it('the nearest place is measured on screen', () => {
    const w: GridWindow = { x0: 100, y0: 50, sx: 2, sy: 4, nx: 3, ny: 3 };
    // From (100, 50) to (104, 58) in days.
    const n = nearestOnLine([0, 0, 2, 2], w, { x: 102, y: 54 }, { x: 1, y: 1 })!;
    expect(n).toMatchObject({ at: { x: 102, y: 54 }, run: { x: 4, y: 8 }, dist: 0 });
    expect(nearestOnLine([0, 0, 2, 0], w, { x: 102, y: 51 }, { x: 2, y: 3 })!.dist).toBe(3);
    expect(nearestOnLine([], w, { x: 102, y: 54 }, { x: 1, y: 1 })).toBeNull();
  });

  it('a zero is found on either side; none, a jump or a gap gives nothing', () => {
    expect(findZero((v) => 130 * (v - 0.4) + (v - 0.4) ** 2, 0, 3)).toBeCloseTo(0.4, 5);
    expect(findZero((v) => Math.expm1(v + 2), 0, 3)).toBeCloseTo(-2, 3);
    expect(findZero((v) => v - 5, 0, 3)).toBeNaN();
    expect(findZero((v) => (v < 0.3 ? -1 : 1), 0, 3)).toBeNaN();
    expect(findZero((v) => (v > 0.2 ? NaN : v - 0.3), 0, 3)).toBeNaN();
  });
});

describe.skipIf(!realEphemeris)('snapping to free flybys', () => {
  beforeAll(() => realEphemeris!.ensure(at(2028, 1, 1), at(2040, 1, 1)), 600_000);

  /** Leg k's plot around the chain's dates (2 px a day), as chain-editor.ts sets it up. */
  function plot(seq: string[], legs: LegSpec[], times: number[], k: number, step = 3) {
    const c = { seq, legs };
    const s = new ChainSolver(realEphemeris!, J2000_BODIES);
    const res = resonantFlags(legs);
    const dot = { x: timeDay(times[k]), y: (times[k + 1] - times[k]) / DAY };
    const n = 64;
    const win: GridWindow = { x0: Math.round(dot.x) - 32 * step, y0: Math.max(5, Math.round(dot.y) - 32 * step), sx: step, sy: step, nx: n, ny: n };
    const job = new GridJob(s, c, times, k, win, realEphemeris!.gm, { minTof: MIN });
    job.step();
    const R = s.returns(c);
    const timesAt = (p: { x: number; y: number }) => setFlightTime(setDeparture(times, res, k, dayTime(p.x), MIN, R), res, k, p.y * DAY, MIN, R);
    const search: FreeSearch = {
      grid: job.grid, stop: lineFlyby(res, k)!, anchor: { x: 0, y: 0 }, px: { x: 2, y: 2 },
      box: { x: [win.x0, win.x0 + (n - 1) * step], y: [win.y0, win.y0 + (n - 1) * step] },
      chain: (p) => s.chain(c, timesAt(p), false),
    };
    return { dot, search, eval: (p: { x: number; y: number }) => evaluateChain(realEphemeris!, J2000_BODIES, seq, timesAt(p), { legs }) };
  }
  const EVM = ['earth', 'venus', 'mercury'];
  const dates = [at(2030, 1, 12), at(2030, 6, 21), at(2030, 11, 4)];

  it('Earth 2030-01-12, Venus 2030-06-21, Mercury 2030-11-04: a burn of 1.07 m/s on whole days, none on the line, in both plots', () => {
    for (const k of [0, 1]) {
      const p = plot(EVM, [{}, {}], dates, k);
      const was = p.eval(p.dot).flybys[0];
      expect(was.mismatch).toBeCloseTo(1.447, 2);
      expect(was.periapsisDv).toBeCloseTo(1.072, 2);
      expect(verdict(was)).toBe('powered');
      const to = snapToFree(p.dot, p.search)!;
      const f = p.eval(to).flybys[0];
      expect(f.periapsisDv).toBeLessThan(0.001);
      expect(verdict(f)).toBe('ok');
      expect((f.rpPowered - f.radius) / 1e3).toBeGreaterThan(3300);
      expect((f.rpPowered - f.radius) / 1e3).toBeLessThan(3600);
      // Under a day away, and only one of the two axes is off its whole days.
      expect(Math.hypot(to.x - p.dot.x, to.y - p.dot.y)).toBeLessThan(1);
      expect([to.x - to.off.x, to.y - to.off.y].map((v) => Math.abs(v - Math.round(v)) < 1e-6)).toEqual([true, true]);
      expect([to.off.x, to.off.y].filter((v) => v === 0)).toHaveLength(1);
    }
  });

  it('along the line every place is a free flyby near the pointer; its altitude changes, so there is one to choose', () => {
    for (const [seq, legs, times] of [
      [EVM, [{}, {}], dates],
      [['earth', 'venus', 'earth', 'mars'], [{}, {}, {}], [at(2031, 6, 2), at(2031, 11, 23), at(2032, 10, 20), at(2033, 9, 19)]],
      [['earth', 'venus', 'earth'], [{}, { revs: 1 }], [at(2031, 6, 2), at(2031, 11, 23), at(2033, 8, 4)]],
    ] as [string[], LegSpec[], number[]][]) {
      for (let k = 0; k < legs.length; k++) {
        const p = plot(seq, legs, times, k);
        const { win } = p.search.grid;
        const t0 = performance.now();
        const seg = freeLine(p.search.grid).free;
        const ms = performance.now() - t0;
        let slow = 0;
        const alts: number[] = [];
        let asked = 0;
        for (let q = 0; q < seg.length; q += 4) {
          const on = { x: win.x0 + seg[q] * win.sx, y: win.y0 + seg[q + 1] * win.sy };
          asked++;
          const t1 = performance.now();
          const to = snapToFree(on, p.search);
          slow = Math.max(slow, performance.now() - t1);
          if (!to) continue;
          const r = p.eval(to);
          const f = r.flybys[p.search.stop - 1];
          expect(f.periapsisDv).toBeLessThan(0.01);
          expect(r.flybys.some((g) => g.poweredBelowMin)).toBe(false);
          expect(Math.hypot(to.x - on.x, to.y - on.y) * 2).toBeLessThanOrEqual(SNAP_PX + 2);
          alts.push((f.rpPowered - f.radius) / 1e3);
        }
        console.log(`${seq.join('-')} leg ${k + 1}: ${alts.length} of ${asked} places on the line, ${Math.min(...alts).toFixed(0)} to ${Math.max(...alts).toFixed(0)} km; line ${ms.toFixed(1)} ms, a snap at most ${slow.toFixed(2)} ms`);
        expect(asked).toBeGreaterThan(20);
        // (The rest are at the ends of the line, where the grid's cells and the dates themselves differ on what is too low.)
        expect(alts.length / asked).toBeGreaterThan(0.8);
      }
    }
  }, 120_000);

  it('nothing to snap to away from the line, where it is too low, or outside the plot', () => {
    const p = plot(EVM, [{}, {}], dates, 0);
    const { win } = p.search.grid;
    expect(snapToFree({ x: p.dot.x, y: p.dot.y + 20 }, p.search)).toBeNull();
    const { low } = freeLine(p.search.grid);
    const free = freeLine(p.search.grid).free;
    let tried = 0;
    for (let q = 0; q < low.length; q += 4) {
      const on = { x: win.x0 + low[q] * win.sx, y: win.y0 + low[q + 1] * win.sy };
      if ((nearestOnLine(free, win, on, p.search.px)?.dist ?? Infinity) <= SNAP_PX) continue;
      tried++;
      expect(snapToFree(on, p.search)).toBeNull();
    }
    console.log(`${tried} places on the line where it is too low`);
    expect(snapToFree(p.dot, { ...p.search, chain: () => null })).toBeNull();
    expect(snapToFree(p.dot, { ...p.search, box: { x: [p.dot.x - 9, p.dot.x + 9], y: [p.dot.y + 3, p.dot.y + 9] } })).toBeNull();
  });
});
