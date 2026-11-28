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
import type { FromPlanner, ToPlanner } from './protocol';
import { coreMode } from './core-flag';
import { reportCore } from './core-report';
import { coreModule } from './core-module';

type Job = Exclude<ToPlanner, { type: 'chunks' } | { type: 'cancel' } | { type: 'core' } | { type: 'core-module' }>;
type Result<T extends Job['type']> = Extract<FromPlanner, { type: T }>;
export type Progress = (label: string, done: number, total: number) => void;

export class Cancelled extends Error {
  constructor() {
    super('cancelled');
  }
}

export class PlannerClient {
  private worker: Worker;
  private nextId = 1;
  private current: { id: number; type: Job['type']; reject: (e: Error) => void; release: () => void } | null = null;
  private listeners = new Map<number, (m: FromPlanner) => void>();
  /** Propagations of terminated workers (cancelled jobs), so the counts below cover the session. */
  private past = { core: 0, typescript: 0, reruns: 0 };
  private latest = { core: 0, typescript: 0, reruns: 0 };
  /**
   * Rust core (core-flag.ts 'on'): propagations the planner ran in the core or
   * in TypeScript after a fallback (reruns: core propagation errors re-run in
   * TypeScript), core errors (each one a worker falling back to TypeScript).
   */
  readonly core = { mode: coreMode(), core: 0, typescript: 0, reruns: 0, errors: 0, last: null as string | null };

  constructor(private readonly eph: Ephemeris, private readonly pool: ChunkPool) {
    this.worker = this.spawn();
  }

  private spawn(): Worker {
    const w = new Worker(new URL('./planner-worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (ev: MessageEvent<FromPlanner>) => {
      const m = ev.data;
      if (m.type === 'ready') return;
      if (m.type === 'core-error') {
        this.core.errors++;
        this.core.last = m.message;
        console.warn('sendit core (planner):', m.message);
        reportCore({ kind: 'error', mode: 'on', surface: 'planner', missionId: null, digest: null, field: m.message || 'core error' });
        return;
      }
      if (m.type === 'core-stats') {
        this.latest = { core: m.core, typescript: m.typescript, reruns: m.reruns };
        for (const k of ['core', 'typescript', 'reruns'] as const) this.core[k] = this.past[k] + this.latest[k];
        return;
      }
      this.listeners.get(m.id)?.(m);
    };
    w.onerror = (e) => console.error('planner worker:', e.message);
    if (this.core.mode === 'on') {
      // The page compiles the module once (core-module.ts); each worker gets the compiled module.
      w.postMessage({ type: 'core', mode: 'on' } satisfies ToPlanner);
      coreModule().then(
        (module) => w.postMessage({ type: 'core-module', module, error: null } satisfies ToPlanner),
        (e: unknown) => w.postMessage({ type: 'core-module', module: null, error: e instanceof Error ? e.message : String(e) } satisfies ToPlanner),
      );
    }
    return w;
  }

  get busy(): boolean {
    return this.current !== null;
  }

  /** Cancel the running job (its promise rejects with Cancelled). */
  cancel(): void {
    const c = this.current;
    if (!c) return;
    this.current = null;
    this.listeners.delete(c.id);
    c.release();
    if (c.type === 'porkchop') this.worker.postMessage({ type: 'cancel', id: c.id } satisfies ToPlanner);
    else {
      this.worker.terminate();
      for (const k of ['core', 'typescript', 'reruns'] as const) this.past[k] += this.latest[k];
      this.latest = { core: 0, typescript: 0, reruns: 0 };
      this.worker = this.spawn();
    }
    c.reject(new Cancelled());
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
    // Hand the worker the chunks for the span (copies: the main thread keeps its own).
    const chunks: { k: number; coeffs: Float64Array }[] = [];
    for (let k = this.eph.chunkIndex(Math.min(ta, tb)); k <= this.eph.chunkIndex(Math.max(ta, tb)); k++) {
      const c = this.eph.chunk(k);
      if (c) chunks.push({ k, coeffs: c.slice() });
    }
    this.worker.postMessage({ type: 'chunks', chunks } satisfies ToPlanner, chunks.map((c) => c.coeffs.buffer));
    return new Promise<Result<T>>((resolve, reject) => {
      this.current = { id, type: job.type, reject, release: cov.release };
      early.catch(() => {});
      this.listeners.set(id, (m) => {
        if (m.type === 'progress') {
          onProgress(m.label, m.done, m.total);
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
