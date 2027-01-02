/// <reference lib="webworker" />
/**
 * One of the workers that look for routes and for their dates (route-dates.ts). Planning only, no physics: planet positions
 * are read from the chunks the page sends along, so there is no core to load and it starts at once.
 */
import { BODY_DATA, sourcedEphemeris } from './physics';
import { searchChainDates, searchRoutes } from './planning-layer';
import type { FromRouteWorker, RouteTask, ToRouteWorker } from './route-dates';

declare const self: DedicatedWorkerGlobalScope;

const ephem = sourcedEphemeris((k) => { throw new Error(`no planet positions for chunk ${k}`); });

function answer(t: RouteTask): FromRouteWorker {
  if (t.type === 'routes') return { routes: searchRoutes(t.planets, t.query) };
  const { times, legs, result, flyable, near } = searchChainDates(ephem, BODY_DATA, t.seq, t.search, { central: t.central, legs: t.legs, arrivalOrbit: t.arrivalOrbit });
  return { dates: { times, legs, result, flyable, near } };
}

self.onmessage = (ev: MessageEvent<ToRouteWorker>) => {
  let m: FromRouteWorker;
  try {
    for (const c of ev.data.chunks) ephem.addChunk(c.k, c.coeffs);
    m = answer(ev.data.task);
  } catch (e) {
    m = { error: e instanceof Error ? e.message : String(e) };
  }
  self.postMessage(m);
};
