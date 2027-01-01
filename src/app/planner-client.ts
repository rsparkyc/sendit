/**
 * Main-thread side of the planner worker. Every job first asks the chunk pool
 * for ephemeris coverage of its whole date range (built in parallel, without
 * blocking the page), hands those chunks to the worker, then runs the job
 * with progress. One job at a time; a new job cancels the previous one.
 * Cancel: the porkchop stops at its next chunk of cells; the corrector,
 * departure and chain search are synchronous inside the worker, so the
 * worker is terminated and a fresh one takes over.
 */
import type { ChunkPool } from './chunk-pool';
import type { Ephemeris } from './physics';
import type { MissionPlan } from './mission-layer';
import type { MoonProgress } from './moon-types';
import type { FromPlanner, ToPlanner } from './protocol';
import { reportCore } from './core-report';
import { coreFailed } from './core-failure';
import { pageLeaving } from './page-leaving';
import { coreModule } from './core-module';

type Job = Exclude<ToPlanner, { type: 'chunks' } | { type: 'cancel' } | { type: 'core-module' } | { type: 'tracking' }>;
type Result<T extends Job['type']> = Extract<FromPlanner, { type: T }>;
/** `moons`: a tour of moons as flown so far (moon-types.ts). */
export type Progress = (label: string, done: number, total: number, moons?: MoonProgress) => void;

export class Canceled extends Error {
  constructor() {
    super('canceled');
  }
}

export class PlannerClient {
  private worker: Worker;
  /** Ephemeris chunks this worker has (it keeps them all): each about a megabyte to copy, so sent once. */
  private readonly sent = new Set<number>();
  private nextId = 1;
  private current: { id: number; type: Job['type']; reject: (e: Error) => void; release: () => void } | null = null;
  private listeners = new Map<number, (m: FromPlanner) => void>();
  /** Propagations of terminated workers (canceled jobs), so the counts below cover the session. */
  private past = 0;
  private latest = 0;
  /** Propagations the planner ran (all in the Rust core) and core load errors (the last message). */
  readonly core = { core: 0, errors: 0, last: null as string | null };

  /** `levels`: what is known of the errors of a plan's flown burns (tracking.ts planningLevels): every job plans from that. */
  constructor(private readonly eph: Ephemeris, private readonly pool: ChunkPool, private readonly levels: (plan: MissionPlan) => number[] | null) {
    this.worker = this.spawn();
  }

  private spawn(): Worker {
    this.sent.clear();
    const w = new Worker(new URL('./planner-worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (ev: MessageEvent<FromPlanner>) => {
      const m = ev.data;
      if (m.type === 'ready') return;
      if (m.type === 'core-error') {
        if (pageLeaving()) return; // loads cut off by the browser as the page is left: not a core error
        this.core.errors++;
        this.core.last = m.message;
        console.warn('sendit core (planner):', m.message);
        reportCore({ surface: 'planner', missionId: null, field: m.message || 'core error' });
        if (!m.recovered) coreFailed(m.message);
        return;
      }
      if (m.type === 'core-stats') {
        this.latest = m.core;
        this.core.core = this.past + this.latest;
        return;
      }
      this.listeners.get(m.id)?.(m);
    };
    w.onerror = (e) => { if (!pageLeaving()) console.error('planner worker:', e.message); };
    // The page compiles the module once (core-module.ts); each worker gets the compiled module.
    coreModule().then(
      (module) => w.postMessage({ type: 'core-module', module, error: null } satisfies ToPlanner),
      (e: unknown) => w.postMessage({ type: 'core-module', module: null, error: e instanceof Error ? e.message : String(e) } satisfies ToPlanner),
    );
    if (this.exact) w.postMessage({ type: 'exact', on: true } satisfies ToPlanner);
    return w;
  }

  /** Tests only: plan with flights without burn execution errors (protocol.ts, 'exact'). */
  private exact = false;
  setExact(on: boolean): void {
    this.exact = on;
    this.worker.postMessage({ type: 'exact', on } satisfies ToPlanner);
  }

  get busy(): boolean {
    return this.current !== null;
  }

  /** Cancel the running job (its promise rejects with Canceled). */
  cancel(): void {
    const c = this.current;
    if (!c) return;
    this.current = null;
    this.listeners.delete(c.id);
    c.release();
    if (c.type === 'porkchop') this.worker.postMessage({ type: 'cancel', id: c.id } satisfies ToPlanner);
    else {
      this.worker.terminate();
      this.past += this.latest;
      this.latest = 0;
      this.worker = this.spawn();
    }
    c.reject(new Canceled());
  }

  /** Run a job over ephemeris span [ta, tb]. */
  async run<T extends Job['type']>(job: Omit<Extract<Job, { type: T }>, 'id'> & { type: T }, ta: number, tb: number, onProgress: Progress): Promise<Result<T>> {
    this.cancel();
    const id = this.nextId++;
    const cov = this.pool.require(ta, tb, (missing, total) => onProgress(`ephemeris: ${total - missing} of ${total} chunks`, total - missing, total));
    let rejectEarly: (e: Error) => void = () => {};
    const early = new Promise<never>((_, rej) => (rejectEarly = rej));
    this.current = { id, type: job.type, reject: rejectEarly, release: cov.release };
    await Promise.race([cov.ready, early]);
    // Hand the worker the chunks for the span that it does not have (copies: the main thread keeps its own).
    const chunks: { k: number; coeffs: Float64Array }[] = [];
    for (let k = this.eph.chunkIndex(Math.min(ta, tb)); k <= this.eph.chunkIndex(Math.max(ta, tb)); k++) {
      const c = this.sent.has(k) ? null : this.eph.chunk(k);
      if (!c) continue;
      chunks.push({ k, coeffs: c.slice() });
      this.sent.add(k);
    }
    this.worker.postMessage({ type: 'tracking', levels: 'plan' in job && job.plan ? this.levels(job.plan as MissionPlan) : null } satisfies ToPlanner);
    this.worker.postMessage({ type: 'chunks', chunks, upTo: this.eph.chunkIndex(Math.max(ta, tb)) + 1 } satisfies ToPlanner, chunks.map((c) => c.coeffs.buffer));
    return new Promise<Result<T>>((resolve, reject) => {
      this.current = { id, type: job.type, reject, release: cov.release };
      early.catch(() => {});
      this.listeners.set(id, (m) => {
        if (m.type === 'progress') {
          onProgress(m.label, m.done, m.total, m.moons);
          return;
        }
        this.listeners.delete(id);
        if (this.current?.id === id) {
          this.current.release();
          this.current = null;
        }
        if (m.type === 'error') reject(new Error(m.message));
        else resolve(m as Result<T>);
      });
      this.worker.postMessage({ ...job, id } as unknown as ToPlanner);
    });
  }
}
