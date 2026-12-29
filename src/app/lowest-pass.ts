/** The lowest altitude the planner itself passes a body at, by id, m (planning/bodies.ts). Apart from low-pass.ts, whose texts need the page: the worker takes this too. */
import { BODY_DATA } from './physics';
import { minFlybyAltitude } from './planning-layer';

export function lowestPass(id: string): number {
  const b = BODY_DATA.find((q) => q.id === id);
  return b ? minFlybyAltitude(b) : 0;
}
