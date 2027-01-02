/** What the dates found for a tour explored on the Tisserand Graph made of its orbits, in words (chain-editor.ts). */
import { legOrbits, NEAR_ORBIT, orbitMiss, type RoutePlan } from './planning-layer';
import { orbitSize } from './pass-map-view';
import type { FoundDates } from './route-dates';
import type { MapLook } from './system-view';

/** No more legs than this are told one by one. */
const MOST = 3;
const list = (all: readonly string[]): string => (all.length < 2 ? all.join() : `${all.slice(0, -1).join(', ')} and ${all[all.length - 1]}`);

/** Whether the legs are near the orbits explored, and which are not: what they are, and what was explored. */
export function keptText(look: MapLook, { orbits = [], legs }: RoutePlan, found: Pick<FoundDates, 'result' | 'legs'>, mu: number): string {
  const flown = legOrbits(found.result, mu);
  const off = orbits.flatMap((asked, i) => (orbitMiss(flown[i], asked) <= NEAR_ORBIT ? [] : [`leg ${i + 1} is ${flown[i] ? orbitSize(look, flown[i]) : 'on no closed orbit'}, explored ${orbitSize(look, asked)}`]));
  if (off.length) {
    const more = off.length - MOST;
    return `No dates were found that keep near the orbits you explored, so these are the cheapest, and the orbits differ: ${off.slice(0, MOST).join('; ')}${more > 0 ? `; and ${more} more` : ''}.`;
  }
  const around = found.legs.flatMap((l, i) => (!l.resonance && (l.revs ?? 0) > legs[i].revs ? [String(i + 1)] : []));
  const many = around.length > 1;
  return `Every leg is near the orbit you explored${around.length ? `; leg${many ? 's' : ''} ${list(around)} go${many ? '' : 'es'} around it more often, until the next stop is there` : ''}.`;
}
