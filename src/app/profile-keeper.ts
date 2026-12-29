/**
 * Keeps the flight as planned (profile.ts) flown for the page: whenever there is another one it is flown in a worker of its
 * own (profile-worker.ts), and its passes and path are put in the state (`planned`) for the map and the windows.
 *
 * A FLIGHT UNDER WAY WITHOUT ONE (from an older link, or planned by hand) is asked once whether its burns, as commanded, still
 * go by the passes its aims name (meetsAims). If so that is the flight as planned, and it is kept from then on, before a
 * correction can hide it. If not, burns have been changed or added since, and what was planned cannot be told any more:
 * `plannedState` says 'lost'.
 */
import { coreModule } from './core-module';
import { burnsIgnited } from './flight';
import { isHistorical } from './missions';
import { commanded, meetsAims, sameProfile, type PlannedFlight } from './profile';
import type { FlownProfile } from './profile-flight';
import type { FromProfile, ToProfile } from './profile-worker';
import type { AppState, Store } from './store';

export type FlyProfile = (p: PlannedFlight) => { done: Promise<FlownProfile>; stop(): void };

/** One flight in a worker that ends with it. */
export const flyInWorker: FlyProfile = (profile) => {
  let worker: Worker | null = null, stopped = false;
  const stop = () => { stopped = true; worker?.terminate(); worker = null; };
  const done = coreModule().then((module) => new Promise<FlownProfile>((resolve, reject) => {
    if (stopped) return;
    worker = new Worker(new URL('./profile-worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (ev: MessageEvent<FromProfile>) => {
      stop();
      if ('error' in ev.data) reject(new Error(ev.data.error));
      else resolve(ev.data.flown);
    };
    worker.onerror = (e) => { stop(); reject(new Error(e.message || 'the worker could not start')); };
    worker.postMessage({ module, profile } satisfies ToProfile);
  }));
  return { done, stop };
};

export class ProfileKeeper {
  private job: { of: PlannedFlight; stop(): void } | null = null;
  /** The commanded flight last found not to be the one planned, so that it is not flown at every change. */
  private lost: PlannedFlight | null = null;

  constructor(private readonly store: Store<AppState>, private readonly fly: FlyProfile = flyInWorker) {
    store.subscribe((s, p) => { if (s.profile !== p.profile || s.plan !== p.plan || s.aims !== p.aims) this.look(); });
    this.look();
  }

  private look(): void {
    const s = this.store.get();
    if (s.profile === 'none') return this.settle(null, 'none');
    if (s.profile) {
      if (s.planned?.of !== s.profile && this.job?.of !== s.profile) this.start(s.profile, false);
      return;
    }
    if (!burnsIgnited(s.plan) || !s.aims.length || isHistorical(s.missionId)) return this.settle(null, 'none');
    const own = commanded(s.plan);
    if (this.job && sameProfile(this.job.of, own)) return;
    if (this.lost && sameProfile(this.lost, own)) return this.settle(null, 'lost');
    this.start(own, true);
  }

  private settle(planned: AppState['planned'], plannedState: AppState['plannedState']): void {
    this.job?.stop();
    this.job = null;
    const s = this.store.get();
    if (s.planned !== planned || s.plannedState !== plannedState) this.store.set({ planned, plannedState, selectedPass: null });
  }

  /** `asked`: to find out whether it is the flight as planned. */
  private start(of: PlannedFlight, asked: boolean): void {
    this.job?.stop();
    const run = this.fly(of);
    const job = (this.job = { of, stop: run.stop });
    // (What was planned before stays on the map until the new one is there; what may not be a profile shows nothing.)
    if (asked) this.store.set({ planned: null, plannedState: 'flying' });
    else this.store.set({ plannedState: 'flying' });
    run.done.then((f) => {
      if (this.job !== job) return;
      this.job = null;
      if (asked && !meetsAims(f.passes, this.store.get().aims)) {
        this.lost = of;
        this.store.set({ planned: null, plannedState: 'lost' });
        return;
      }
      this.store.set({ ...(asked ? { profile: of } : {}), planned: { of, ...f }, plannedState: 'ready', selectedPass: null });
    }, (e: unknown) => {
      if (this.job !== job) return;
      this.job = null;
      console.warn('sendit flight as planned:', e instanceof Error ? e.message : e);
      this.store.set({ planned: null, plannedState: 'failed' });
    });
  }
}
