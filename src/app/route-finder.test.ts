/** Suggest routes: dates for every route, in a few workers, and an order that is of the totals found and nothing else. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { realEphemeris } from '../../test/helpers/real-world';
import { utcToTdb } from '../planning/bodies';
import { JobPool } from './job-pool';
import { BODY_DATA } from './physics';
import { searchChainDates, type DateSearch, type Route, type RouteQuery } from './planning-layer';
import { RouteDates, routeWorkers, type FoundDates } from './route-dates';
import { ranked, RouteFinder, type FinderHost } from './route-finder';

const DAY = 86400;
const route = (...via: string[]): Route => ({ stops: ['earth', ...via, 'jupiter'], legs: [...via, 'jupiter'].map(() => ({ tof: 1e7, resonance: null, crank: 0, revs: 0, sweep: 1 })), vInf: [3e3, 6e3], time: 1e8, cost: 1 });
const found = (dv: number, flyable = true, at = 0) => ({ times: [1, 2], legs: [], result: { totalDv: dv }, flyable, at }) as unknown as FoundDates;
const QUERY = { from: 'earth', to: 'jupiter', maxVInf: 4e3, maxFlybys: 3, ratios: [], mu: 1 } as RouteQuery;
const later = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('workers for the dates of routes', () => {
  /** Jobs are numbers: what they answer, and how long they take, ms. */
  const pool = (size: number, log: string[] = []) => {
    let n = 0;
    return new JobPool<number, string>(() => {
      const id = ++n;
      log.push(`start ${id}`);
      return { run: async (ms) => { log.push(`${id}: ${ms}`); await later(ms); if (ms === 13) throw new Error('unlucky'); return `done ${ms}`; }, end: () => { log.push(`end ${id}`); } };
    }, size);
  };

  it('each job goes to whichever is free, in the order given, and no more workers start than there are jobs', async () => {
    const log: string[] = [];
    const p = pool(2, log);
    const all = Promise.all([30, 10, 5, 20].map((ms) => p.run(ms)));
    await vi.runAllTimersAsync();
    expect(await all).toEqual(['done 30', 'done 10', 'done 5', 'done 20']);
    expect(log).toEqual(['start 1', '1: 30', 'start 2', '2: 10', '2: 5', '2: 20']);
    const one = pool(4);
    void one.run(1);
    expect(one.workers).toBe(1);
  });

  it('stopping ends what runs and what waits; a job that fails takes nothing with it', async () => {
    const log: string[] = [];
    const p = pool(1, log);
    const was = Promise.all([p.run(50), p.run(60)]);
    p.stop();
    expect(await was).toEqual([null, null]);
    expect([p.workers, log.at(-1)]).toEqual([0, 'end 1']);
    const next = Promise.allSettled([p.run(13), p.run(7)]);
    await vi.runAllTimersAsync();
    expect((await next).map((r) => (r.status === 'fulfilled' ? r.value : (r.reason as Error).message))).toEqual(['unlucky', 'done 7']);
  });

  it('leaves cores for the page, the planner and the flight', () => {
    expect([undefined, 2, 4, 5, 6, 8, 64].map(routeWorkers)).toEqual([1, 1, 1, 2, 3, 4, 4]);
  });
});

/** A list on made-up answers: what each route's dates take, by its first flyby, and how long the search for them does. */
function list(dv: Record<string, number>, ms: (i: number) => number = () => 10, size = 2) {
  const log: string[] = [];
  const p = new JobPool<number, number>(() => ({ run: async (i) => { await later(ms(i)); return i; }, end: () => undefined }), size);
  const routes = Object.keys(dv).map((v) => route(v));
  const host: FinderHost = {
    find: async () => { log.push('find'); await later(5); return routes; },
    dates: async (rs, got) => {
      log.push(`dates ${rs.length}`);
      const all = await Promise.all(rs.map(async (r, i) => { const k = await p.run(i); if (k !== null) got(i, found(dv[r.stops[1]], Number.isFinite(dv[r.stops[1]]))); return k; }));
      return !all.includes(null);
    },
    stop: () => { p.stop(); log.push('stop'); },
  };
  const finder = new RouteFinder(host, () => undefined);
  const order = () => ranked(finder.rows).map((i) => finder.rows[i].route.stops[1]);
  return { finder, log, order };
}

describe('the list of routes', () => {
  const DV = { venus: 4930, mars: 3860, earth: NaN, mercury: 3860, saturn: 3700 };

  it('cheapest first, alike as they were, those without dates last; the same with any number of workers, whichever is done first', async () => {
    for (const size of [1, 2, 4]) for (const ms of [() => 10, (i: number) => 100 - 20 * i, (i: number) => ((7 * i) % 5) * 10 + 1]) {
      const { finder, order } = list(DV, ms, size);
      finder.want(QUERY, 'a');
      await vi.runAllTimersAsync();
      expect(finder.state).toBe('done');
      expect(order()).toEqual(['saturn', 'mars', 'mercury', 'venus', 'earth']);
    }
  });

  it('asked for the same again it does nothing; with other dates to look at it stops, drops what it had, and looks again', async () => {
    const { finder, log } = list(DV);
    finder.want(QUERY, 'a');
    await vi.runAllTimersAsync();
    const { rows } = finder;
    log.length = 0;
    // (A route taken: the chain is another, what the searches go by is not.)
    finder.want({ ...QUERY }, 'a');
    await vi.runAllTimersAsync();
    expect([log, finder.rows]).toEqual([[], rows]);
    finder.want(QUERY, 'b');
    expect(finder.rows.map((r) => r.found)).toEqual([null, null, null, null, null]);
    // (Several changes in a row, as in a drag, are one.)
    finder.want(QUERY, 'c');
    await vi.runAllTimersAsync();
    expect(log).toEqual(['stop', 'stop', 'dates 5']);
    expect(finder.state).toBe('done');
  });

  it('what a stopped search still answers is not shown', async () => {
    const { finder, log } = list(DV, () => 1000);
    finder.want(QUERY, 'a');
    await vi.advanceTimersByTimeAsync(400);
    expect(finder.state).toBe('dates');
    finder.want({ ...QUERY, maxFlybys: 4 }, 'a');
    expect([finder.state, finder.rows]).toEqual(['routes', []]);
    await vi.runAllTimersAsync();
    expect(log.filter((x) => x !== 'stop')).toEqual(['find', 'dates 5', 'find', 'dates 5']);
    finder.want(QUERY, 'z');
    finder.pause();
    await vi.runAllTimersAsync();
    expect([finder.state, finder.rows]).toEqual(['idle', []]);
  });

  it('a row has what the player’s own search found for it, if that went by the same', async () => {
    const { finder, order } = list(DV, () => 1000);
    finder.want(QUERY, 'a');
    await vi.advanceTimersByTimeAsync(400);
    const legs = [{ type: 'auto' as const }, { type: 'auto' as const }];
    finder.tell(['earth', 'venus', 'jupiter'], legs, found(3000), 'other');
    finder.tell(['earth', 'venus', 'jupiter'], [{ type: 'auto', revs: 1 }, legs[1]], found(3000), 'a');
    expect(finder.rows[0].found).toBeNull();
    finder.tell(['earth', 'venus', 'jupiter'], legs, found(3000), 'a');
    await vi.runAllTimersAsync();
    expect(finder.rows[0].found!.result.totalDv).toBe(3000);
    expect(order()[0]).toBe('venus');
  });
});

describe.skipIf(!realEphemeris)('dates for a route', () => {
  it('are the same whatever other planet positions a worker holds', async () => {
    vi.useRealTimers();
    const t = utcToTdb(2028, 1, 1);
    const [a, b] = [realEphemeris!.chunkIndex(t), realEphemeris!.chunkIndex(t + 1500 * DAY)];
    const at = (k: number) => realEphemeris!.t0 + k * realEphemeris!.layout.chunkSpan;
    const search: DateSearch = { from: t, to: t + 365 * DAY, tof: [[60 * DAY, 400 * DAY], [100 * DAY, 500 * DAY]], range: { from: at(a), to: at(b + 1) } };
    const run = () => searchChainDates(realEphemeris!, BODY_DATA, ['earth', 'venus', 'mars'], search);
    await realEphemeris!.ensure(at(a), at(b + 1) - 1);
    const few = run();
    await realEphemeris!.ensure(at(a - 4), at(b + 5));
    expect(run()).toEqual(few);
  }, 120_000);
});

it('the workers are not started, nor planet positions held, before there is something to do', () => {
  const require = vi.fn();
  const d = new RouteDates({} as never, { require }, 3);
  expect(d.workers).toEqual({ now: 0, most: 3 });
  expect(require).not.toHaveBeenCalled();
});
