// The Flyby chain tab's plots (planning/chain-grid.ts): what moves with what (the coupling rules), and each
// cell's cost against evaluateChain at the dates the cell stands for.
import { beforeAll, describe, expect, it } from 'vitest';
import { realEphemeris } from './helpers/real-world';
import { handCapture, handTotal } from './helpers/chain-by-hand';
import { J2000_BODIES } from '../src/physics/solar-system';
import { utcToTdb } from '../src/planning/bodies';
import { evaluateChain, type LegSpec } from '../src/planning/flyby';
import { ChainSolver, cheapestCell, dayTime, GridJob, lineFlyby, moveStop, nearestWithinBudget, resonantFlags, retime, setDeparture, setFlightTime, stretchedLeg, timeDay, type Chain, type ChainSpec, type GridWindow, type LegGrid, type ReturnTimes } from '../src/planning/chain-grid';

const DAY = 86400;
const MIN = 5 * DAY;

/** Earliest time leg k can leave with earlier stops fixed (-Infinity for the first leg). */
function minStopDeparture(times: readonly number[], resonant: readonly boolean[], k: number, minTof: number, r: ReturnTimes): number {
  const p = stretchedLeg(resonant, k);
  if (p < 0) return -Infinity;
  let t = times[p] + minTof;
  for (let i = p + 1; i < k; i++) t = r.after(i, t);
  return t;
}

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

  it('each plot has the free-flyby line of the flyby its leg leaves, the first leg of the one it reaches', () => {
    expect([0, 1, 2].map((k) => lineFlyby(plain, k))).toEqual([1, 1, 2]);
    expect(lineFlyby([false], 0)).toBeNull();
    // Into a resonant return every flyby is free.
    expect(lineFlyby([false, true, false], 0)).toBeNull();
    expect(lineFlyby([false, true, false], 2)).toBe(2);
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

describe('reordering stops', () => {
  const plain: LegSpec = { type: 'auto' };
  const long: LegSpec = { type: 'long', revs: 1, branch: 'left' };
  const short: LegSpec = { type: 'short' };
  const res: LegSpec = { resonance: { m: 2, n: 1 }, crank: 0.5 };
  /** A chain from stop names, flight times (days) and legs, launched on day 7. */
  const chain = (names: string, tofs: number[], legs: LegSpec[]): Chain => {
    const times = [7 * DAY];
    for (const f of tofs) times.push(times[times.length - 1] + f * DAY);
    return { seq: names.split(' '), times, legs };
  };
  /** New legs fly for 1000 days, so they are easy to tell. */
  const moved = (c: Chain, from: number, to: number) => {
    const m = moveStop(c, from, to, () => 1000 * DAY);
    return { seq: m.seq.join(' '), start: m.times[0] / DAY, tofs: m.times.slice(1).map((t, i) => (t - m.times[i]) / DAY), legs: m.legs };
  };

  it('keeps the launch date and every leg whose two stops stay next to each other in order; the rest are new', () => {
    const c = chain('earth venus mars jupiter', [100, 200, 300], [long, short, long]);
    expect(moved(c, 3, 0)).toEqual({ seq: 'jupiter earth venus mars', start: 7, tofs: [1000, 100, 200], legs: [plain, long, short] });
    expect(moved(c, 0, 3)).toEqual({ seq: 'venus mars jupiter earth', start: 7, tofs: [200, 300, 1000], legs: [short, long, plain] });
    // Swapping neighbors turns their leg round: that is a new leg too.
    expect(moved(c, 1, 2)).toEqual({ seq: 'earth mars venus jupiter', start: 7, tofs: [1000, 1000, 1000], legs: [plain, plain, plain] });
    // The input is left alone (it goes on the Undo list).
    expect(c).toEqual(chain('earth venus mars jupiter', [100, 200, 300], [long, short, long]));
  });

  it('asks for a new leg by its bodies', () => {
    const asked: string[] = [];
    moveStop(chain('earth venus mars', [100, 200], [plain, plain]), 2, 0, (a, b) => (asked.push(`${a} ${b}`), DAY));
    expect(asked).toEqual(['mars earth']);
  });

  it('a leg between the same two bodies is kept even when the stops were others; each is used once', () => {
    // The first Earth goes between Venus and the second Earth: Venus to Earth is there as before.
    expect(moved(chain('earth venus earth jupiter', [100, 200, 300], [long, short, long]), 0, 1)).toEqual({ seq: 'venus earth earth jupiter', start: 7, tofs: [200, 1000, 300], legs: [short, plain, long] });
    expect(moved(chain('earth venus mars earth venus', [100, 200, 300, 400], [long, short, short, long]), 2, 4).tofs).toEqual([100, 1000, 400, 200]);
  });

  it('does nothing when the order of bodies stays the same', () => {
    const c = chain('earth earth venus', [100, 200], [long, short]);
    expect(moveStop(c, 1, 1, () => DAY)).toBe(c);
    expect(moveStop(c, 0, 1, () => DAY)).toBe(c);
  });

  it('a resonant return moves with its two stops; as the first leg, or with another body in between, it is a plain leg again', () => {
    const c = chain('venus earth earth mars', [100, 730, 300], [short, res, long]);
    expect(moved(c, 3, 0)).toEqual({ seq: 'mars venus earth earth', start: 7, tofs: [1000, 100, 730], legs: [plain, short, res] });
    expect(moved(c, 0, 3)).toEqual({ seq: 'earth earth mars venus', start: 7, tofs: [730, 300, 1000], legs: [plain, long, plain] });
    expect(moved(c, 0, 2)).toEqual({ seq: 'earth earth venus mars', start: 7, tofs: [730, 1000, 1000], legs: [plain, plain, plain] });
    // Earth to Mars is still there, from the other Earth.
    expect(moved(c, 3, 2).legs).toEqual([short, long, plain]);
    // Bodies that become neighbors start as a plain leg, as when a stop is added.
    expect(moved(chain('earth venus earth', [100, 200], [long, short]), 1, 0)).toEqual({ seq: 'venus earth earth', start: 7, tofs: [200, 1000], legs: [short, plain] });
  });
});

describe.skipIf(!realEphemeris)('chain grids against evaluateChain', () => {
  beforeAll(() => realEphemeris!.ensure(utcToTdb(2028, 1, 1), utcToTdb(2042, 1, 1)), 600_000);
  const day = (y: number, m: number, d: number) => dayTime(Math.round(timeDay(utcToTdb(y, m, d))));

  /** What the burns of the evaluated chain add up to, worked out from its v-infinity vectors alone. */
  const burns = (e: ReturnType<typeof evaluateChain>, orbit: Orbit | null) => {
    const i = J2000_BODIES.findIndex((b) => b.id === e.legs[e.legs.length - 1].to);
    return handTotal(realEphemeris!, e, orbit ? handCapture(e.arrivalVInf, realEphemeris!.gm[i], J2000_BODIES[i].referenceRadius, ...orbit) : 0);
  };
  /** Periapsis and apoapsis altitude of an orbit captured into at the last stop, m. */
  type Orbit = [number, number];

  /** Each case: every 7th cell of every plottable leg equals evaluateChain at the dates the coupling rules give. */
  function check(seq: string[], legs: LegSpec[], start: number, tofDays: number[], orbit: Orbit | null = null, headStart?: number[]): { finite: number; lows: number } {
    const R0 = J2000_BODIES.find((b) => b.id === seq[seq.length - 1])!.referenceRadius;
    const arrivalOrbit = orbit ? { kind: 'capture' as const, altitude: orbit[0], eccentricity: (orbit[1] - orbit[0]) / (2 * R0 + orbit[0] + orbit[1]) } : undefined;
    const c: ChainSpec = { seq, legs, arrivalOrbit, headStart };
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
        const e = evaluateChain(realEphemeris!, J2000_BODIES, seq, t, { legs, arrivalOrbit, headStart });
        if (!e.ok) {
          expect(g.total[q]).toBeNaN();
          continue;
        }
        finite++;
        // A resonant leg before this one returns within seconds of the cell's date, not exactly on it.
        expect(Math.abs(g.total[q] - e.totalDv), `leg ${k + 1} cell ${i},${j}`).toBeLessThan(res.some(Boolean) ? 0.5 : 0.01);
        expect(Math.abs(g.total[q] - burns(e, orbit)), `leg ${k + 1} cell ${i},${j} by hand`).toBeLessThan(res.some(Boolean) ? 0.5 : 0.01);
        const low = e.flybys.some((f) => f.poweredBelowMin);
        if (low) lows++;
        expect(!!g.low[q]).toBe(low);
        const v = k === 0 ? Math.sqrt(e.c3) : e.flybys[k - 1].vInfOutMag;
        expect(Math.abs(g.vOut[q] - v)).toBeLessThan(res.some(Boolean) ? 0.5 : 0.01);
        const stop = lineFlyby(res, k);
        if (stop === null) expect(g.match[q]).toBeNaN();
        else expect(Math.abs(g.match[q] - e.flybys[stop - 1].mismatch)).toBeLessThan(res.some(Boolean) ? 0.5 : 0.01);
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
    // However many legs have two branches.
    check(['earth', 'venus', 'venus', 'venus', 'venus', 'venus', 'venus'], [{}, ...Array.from({ length: 5 }, () => ({ revs: 1 }))], day(2030, 6, 2), [174, 500, 510, 490, 520, 505]);
  }, 120_000);
  it('resonant returns before and after a plotted leg', () => {
    check(['earth', 'venus', 'earth', 'earth', 'mars'], [{}, {}, { resonance: { m: 2, n: 1 }, crank: 0.4 }, {}], day(2031, 6, 2), [174, 332, 1, 334]);
    check(['earth', 'venus', 'venus', 'earth'], [{}, { resonance: 'half', crank: 1 }, {}], day(2031, 6, 2), [174, 1, 200]);
  }, 120_000);

  it('what the pull of the bodies saves the ship at each stop is in every cell', () => {
    check(['earth', 'mars', 'jupiter', 'saturn'], [{}, {}, {}], day(2031, 2, 1), [250, 900, 1100], null, [0.35, 0.1, 3.6, 2].map((d) => d * DAY));
  }, 120_000);

  it('a capture at the last stop is in every cell, circular and elliptical, whatever the legs', () => {
    for (const orbit of [[500e3, 500e3], [500e3, 30_000e3]] as Orbit[]) {
      check(['earth', 'venus', 'earth', 'mars'], [{}, {}, {}], day(2031, 6, 2), [174, 332, 334], orbit);
      check(['earth', 'mars'], [{}], day(2028, 12, 1), [293], orbit);
      // A resonant return after a plotted leg, and as the last one: then its end is the arrival.
      check(['earth', 'venus', 'earth', 'earth', 'mars'], [{}, {}, { resonance: { m: 2, n: 1 }, crank: 0.4 }, {}], day(2031, 6, 2), [174, 332, 1, 334], orbit);
      check(['earth', 'venus', 'venus'], [{}, { resonance: { m: 1, n: 1 }, crank: 0.4 }], day(2031, 6, 2), [174, 1], orbit);
      // The arrival counts in the choice between branches, also of the last leg.
      check(['earth', 'venus', 'venus', 'earth'], [{}, { revs: 1 }, { revs: 1 }], day(2031, 6, 2), [174, 500, 620], orbit);
      check(['earth', 'mars', 'mars'], [{}, { revs: 1 }], day(2028, 12, 1), [293, 1400], orbit);
    }
  }, 240_000);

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
    // Between cells too: solved for any dates in the range, nothing past it.
    const x = cut.win.x0;
    expect(cut.matchAt!(x, 200)).toBeCloseTo(cut.match[19 * cut.win.nx], 1);
    expect(cut.matchAt!(x, 2000)).toBeNaN();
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
