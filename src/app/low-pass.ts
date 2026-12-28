/**
 * Passes lower than is safe: what the planner's fields and reports say of an altitude that was typed in, or came with a saved
 * plan. It is said, not changed: only the player knows whether a flight is meant to come down.
 */
import { ATMOSPHERE_HEIGHT } from '../mission/world';
import { esc } from './dom';
import { lowestPass } from './lowest-pass';
import { BODIES } from './physics';
import { fromSurface } from './units';

/** What is wrong with a pass this low, in words; null: nothing. */
export function lowPassText(id: string, altitude: number): string | null {
  const least = lowestPass(id);
  if (!(altitude < least)) return null;
  const name = BODIES.find((b) => b.id === id)?.name ?? id;
  const air = ATMOSPHERE_HEIGHT[id] ?? 0;
  const lowest = `The lowest safe altitude at ${name} is ${fromSurface(least, id)}.`;
  if (altitude <= 0) return `Too low: ${fromSurface(altitude, id)} is at or below the surface of ${name}. ${lowest}`;
  return air > 0 && altitude <= air ? `Too low: ${fromSurface(altitude, id)} is inside the atmosphere of ${name}, where the flight ends. ${lowest}` : `Too low: ${lowest.replace(/^The/, 'the').replace(/\.$/, '')}, and this is ${fromSurface(altitude, id)}.`;
}

/** The same as a box to go above a report, or nothing. */
export const lowPassHtml = (id: string, altitude: number): string => {
  const text = lowPassText(id, altitude);
  return text ? `<div class="pl-warn pl-lowpass">${esc(text)}</div>` : '';
};
