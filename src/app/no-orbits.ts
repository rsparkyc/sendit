/**
 * Moons that nothing stays in orbit around: their sphere of influence is inside them or hardly larger (Phobos, Deimos, Mimas), so
 * the core keeps no sphere for them (core/src/mission/sandbox.rs). They can be passed, aimed at and hit like any other body.
 */
import { sandboxSpheres } from './core-ascent';
import { BODIES, BODY_DATA } from './physics';
import { memberOf, systemOf } from './planning-layer';

/** Why nothing stays in orbit around a body, in a sentence; null: it has a sphere of its own (or the core, which says so, is not there yet). */
export function noOrbitsText(id: string): string | null {
  const spheres = sandboxSpheres(), b = BODIES.find((x) => x.id === id);
  if (!spheres || !b?.parentId || spheres.some((s) => s.body === id)) return null;
  const s = memberOf(systemOf(BODY_DATA, b.parentId), id), planet = BODIES.find((x) => x.id === b.parentId);
  if (!s || !planet) return null;
  const inside = s.soi < b.refRadius;
  return `Nothing stays in orbit around ${b.name}: it is so light that ${planet.name}'s pull outweighs its own ${inside ? 'even at its surface' : `from ${Math.max(1, Math.round((s.soi - b.refRadius) / 1000))} km above its surface`}.`;
}
