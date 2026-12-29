/**
 * Jobs for a few workers: each goes to whichever is free, in the order they were given. The workers are started when there
 * is something to do, and ended when there is nothing more or the jobs are no longer wanted: what they run cannot be
 * interrupted, so stopping ends the worker itself.
 */
export interface PoolWorker<J, R> {
  run(job: J): Promise<R>;
  end(): void;
}

export class JobPool<J, R> {
  private readonly queue: { job: J; done: (r: R | null) => void; failed: (e: Error) => void }[] = [];
  private free: PoolWorker<J, R>[] = [];
  private all: PoolWorker<J, R>[] = [];
  /** Workers started before the last stop are of no concern any more. */
  private round = {};

  constructor(private readonly spawn: () => PoolWorker<J, R>, readonly size: number) {}

  /** Workers there are now. */
  get workers(): number {
    return this.all.length;
  }

  /** The job's answer; null: it was stopped. */
  run(job: J): Promise<R | null> {
    return new Promise((done, failed) => {
      this.queue.push({ job, done, failed });
      this.next();
    });
  }

  /** Drop what waits and what runs, and end the workers. */
  stop(): void {
    this.round = {};
    const { all, waiting } = { all: this.all, waiting: [...this.running, ...this.queue.splice(0)] };
    this.all = [];
    this.free = [];
    this.running.clear();
    for (const w of all) w.end();
    for (const q of waiting) q.done(null);
  }

  private readonly running = new Set<{ done: (r: null) => void }>();

  private next(): void {
    while (this.queue.length) {
      let w = this.free.pop();
      if (!w) {
        if (this.all.length >= this.size) return;
        this.all.push((w = this.spawn()));
      }
      const worker = w, q = this.queue.shift()!, { round } = this;
      this.running.add(q);
      const over = (tell: () => void) => {
        if (round !== this.round) return;
        this.running.delete(q);
        this.free.push(worker);
        tell();
        this.next();
      };
      worker.run(q.job).then((r) => over(() => q.done(r)), (e: Error) => over(() => q.failed(e)));
    }
  }
}
