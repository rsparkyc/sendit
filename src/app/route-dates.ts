/**
 * The work behind the Routes tab (route-list.ts), in workers of its own (route-worker.ts), so that it never waits for or
 * cancels the planner's jobs: the search for sequences of planets, and then a search for dates for each. The planet
 * positions come from the page's pool of chunks, built once for all of them; each worker gets a copy of those its job takes.
 */
import type { ChunkPool } from './chunk-pool';
import { JobPool, type PoolWorker } from './job-pool';
import type { Ephemeris } from './physics';
import type { ArrivalOrbit, ChainResult, DateSearch, LegSpec, Route, RoutePlanet, RouteQuery } from './planning-layer';

/** Dates to look for: as "Search dates" does. `over`: what planet positions are needed for. */
export interface DatesTry { search: DateSearch; over: readonly [number, number] }
export interface DatesJob {
  central: string;
  seq: readonly string[];
  legs: readonly LegSpec[];
  arrivalOrbit: ArrivalOrbit;
  /** Where to look, and where (or for what) next when nothing there can be flown, or comes near the orbits asked for. */
  tries: readonly DatesTry[];
}

/** What a search for dates found. */
export interface FoundDates {
  times: number[];
  legs: LegSpec[];
  result: ChainResult;
  flyable: boolean;
  /** Every leg is near the orbit asked for (true when none were). */
  near: boolean;
  /** Which of the tries it is from. */
  at: number;
}

export type RouteTask =
  | { type: 'routes'; planets: readonly RoutePlanet[]; query: RouteQuery }
  | { type: 'dates'; central: string; seq: readonly string[]; legs: readonly LegSpec[]; arrivalOrbit: ArrivalOrbit; search: DateSearch };
export type RouteAnswer = { routes: Route[] } | { dates: Omit<FoundDates, 'at'> };
export type ToRouteWorker = { chunks: { k: number; coeffs: Float64Array }[]; task: RouteTask };
export type FromRouteWorker = RouteAnswer | { error: string };

/** More of them than this gain little (README, "The Routes tab"). */
const MOST_WORKERS = 4;
/** How many workers look for dates: cores are left for the page, the planner and the flight's replay. */
export const routeWorkers = (cores: number | undefined): number => Math.max(1, Math.min(MOST_WORKERS, (cores || 2) - 3));

interface Task { task: RouteTask; over: readonly [number, number] | null }

export class RouteDates {
  private readonly pool: JobPool<Task, RouteAnswer>;
  /** What was asked for last: anything before it is stopped. */
  private now = {};
  private held: (() => void)[] = [];

  constructor(private readonly eph: Ephemeris, private readonly chunks: Pick<ChunkPool, 'require'>, workers = routeWorkers(navigator.hardwareConcurrency)) {
    this.pool = new JobPool(() => this.spawn(), workers);
  }

  /** Workers there are now, and how many there may be. */
  get workers(): { now: number; most: number } {
    return { now: this.pool.workers, most: this.pool.size };
  }

  /** Stop all there is to do, and let go of the workers and the planet positions. */
  stop(): void {
    this.now = {};
    this.pool.stop();
    for (const release of this.held.splice(0)) release();
  }

  /** Planet sequences, without dates. Null: stopped. */
  async find(planets: readonly RoutePlanet[], query: RouteQuery): Promise<Route[] | null> {
    this.stop();
    const r = await this.pool.run({ task: { type: 'routes', planets, query }, over: null });
    return r && 'routes' in r ? r.routes : null;
  }

  /** Dates for each job, told as they come, whichever is first. Resolves when all are in: false if it was stopped. */
  async dates(jobs: readonly DatesJob[], got: (i: number, found: FoundDates) => void): Promise<boolean> {
    this.stop();
    const mine = this.now;
    let left = jobs.map((_, i) => i);
    /** What can be flown, but is not near what was asked for. */
    const flown = new Map<number, FoundDates>();
    // (Dates farther away only for those that need them: they take more planet positions.)
    for (let at = 0; left.length; at++) {
      const spans = left.map((i) => jobs[i].tries[at].over);
      const cover = this.chunks.require(Math.min(...spans.map(([a]) => a)), Math.max(...spans.map(([, b]) => b)));
      this.held.push(cover.release);
      await cover.ready;
      if (this.now !== mine) return false;
      const more: number[] = [];
      await Promise.all(left.map(async (i) => {
        const { tries, ...job } = jobs[i];
        const r = await this.pool.run({ task: { type: 'dates', central: job.central, seq: job.seq, legs: job.legs, arrivalOrbit: job.arrivalOrbit, search: tries[at].search }, over: tries[at].over });
        if (this.now !== mine || !r || !('dates' in r)) return;
        const found = { ...r.dates, at };
        if (found.flyable && !found.near) flown.set(i, found);
        if (!(found.flyable && found.near) && at + 1 < tries.length) more.push(i);
        else got(i, found.flyable ? found : flown.get(i) ?? found);
      }));
      if (this.now !== mine) return false;
      left = more.sort((a, b) => a - b);
    }
    this.stop();
    return true;
  }

  private spawn(): PoolWorker<Task, RouteAnswer> {
    const worker = new Worker(new URL('./route-worker.ts', import.meta.url), { type: 'module' });
    const sent = new Set<number>();
    return {
      run: ({ task, over }) => new Promise((resolve, reject) => {
        const chunks: { k: number; coeffs: Float64Array }[] = [];
        for (let k = over ? this.eph.chunkIndex(over[0]) : 0; over && k <= this.eph.chunkIndex(over[1]); k++) {
          const c = sent.has(k) ? null : this.eph.chunk(k);
          if (!c) continue;
          chunks.push({ k, coeffs: c.slice() });
          sent.add(k);
        }
        worker.onmessage = (ev: MessageEvent<FromRouteWorker>) => ('error' in ev.data ? reject(new Error(ev.data.error)) : resolve(ev.data));
        worker.onerror = (e) => reject(new Error(e.message || 'the search for routes did not load'));
        worker.postMessage({ chunks, task } satisfies ToRouteWorker, chunks.map((c) => c.coeffs.buffer));
      }),
      end: () => worker.terminate(),
    };
  }
}
