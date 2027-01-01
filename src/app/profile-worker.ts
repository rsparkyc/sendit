/// <reference lib="webworker" />
/**
 * Flies the flight as planned (profile-flight.ts) in a core of its own, so that the replay worker's latest flight and the
 * planner's jobs are left alone. It is made for one flight and ended after it (profile-client.ts): a second engine would
 * hold some 40 MB of ephemeris for nothing.
 */
import { CoreEngine } from './core-engine';
import { firstCheckpoints, reach } from './checkpoints';
import { Ephemeris } from './physics';
import type { PlannedFlight } from './profile';
import { flyProfile, type FlownProfile } from './profile-flight';

declare const self: DedicatedWorkerGlobalScope;

export interface ToProfile { module: WebAssembly.Module; profile: PlannedFlight }
export type FromProfile = { flown: FlownProfile } | { error: string };

self.onmessage = async (ev: MessageEvent<ToProfile>) => {
  try {
    const engine = await CoreEngine.create(ev.data.module, await firstCheckpoints());
    const { epoch, duration } = ev.data.profile.plan;
    await reach(engine, new Ephemeris().chunkIndex(epoch + duration));
    const flown = flyProfile(engine, ev.data.profile);
    self.postMessage({ flown } satisfies FromProfile, [flown.samples.buffer]);
  } catch (e) {
    self.postMessage({ error: e instanceof Error ? e.message : String(e) } satisfies FromProfile);
  }
};
