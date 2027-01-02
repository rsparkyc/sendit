/** Tours as the player explores them on the Tisserand Graph (planning/explore.ts), for tests. */
import { comeBack, goals, goOn, hereOf, reachOfPass, type Here, type Place, type Refusal, type Step, type Tour } from '../../src/planning/explore';
import type { System } from '../../src/planning/system';
import { circular, curve, orbitMeeting, vInfAt, type Orbit } from '../../src/planning/tisserand';

export const placesOf = (s: System): Place[] => s.members.filter((m) => m.flat && m.useful).map(({ id, orbit, gm, minRadius }) => ({ id, a: (orbit.rp + orbit.ra) / 2, gm, minRadius }));

/** A return (periods of the body, revolutions); or on to a body: by its diamond, or the orbit in reach of one pass whose farthest distance is nearest to `ra`. */
export type Click = readonly [number, number] | { to: string; ra?: number };

/** Leaves `start` on `orbit` for the first body; then the clicks. */
export function exploredTour(s: System, start: string, { to, orbit }: { to: string; orbit: Orbit }, clicks: readonly Click[]): Tour {
  const mu = s.center.gm, all = placesOf(s);
  const place = (id: string) => all.find((p) => p.id === id)!;
  let tour: Tour = { start, steps: [] };
  const take = (by: (h: Here) => Step | Refusal) => {
    const step = by(hereOf(tour, all, mu));
    if ('why' in step) throw new Error(`refused: ${JSON.stringify(step)}`);
    tour = { ...tour, steps: [...tour.steps, step] };
  };
  take((h) => goOn(h, orbit, place(to), mu));
  for (const c of clicks) take((h) => {
    if (!('to' in c)) return comeBack(h, { m: c[0], n: c[1] }, mu);
    const { to, ra } = c;
    const orbit = ra === undefined ? goals(h, all, mu).find((g) => g.id === to)!.orbit : curve(circular(h.place.a, mu), h.w!, 0, mu, ...reachOfPass(h, mu)!, 2000).reduce((a, b) => (Math.abs(b.ra - ra) < Math.abs(a.ra - ra) ? b : a));
    return goOn(h, orbit, place(to), mu);
  });
  return tour;
}

/** The tour of a player who wanted to get low to the Sun: its last two legs are about 0.25 x 0.74 and 0.25 x 0.73 AU. */
export function lowTour(sun: System): Tour {
  const AU = 149597870700;
  const [venus, earth] = ['venus', 'earth'].map((id) => placesOf(sun).find((p) => p.id === id)!.a), mu = sun.center.gm;
  // (Fast enough at Venus for that.)
  const orbit = orbitMeeting(earth, 5.2e3, venus, vInfAt({ rp: 0.25 * AU, ra: 0.74 * AU }, venus, mu)!, mu)!;
  return exploredTour(sun, 'earth', { to: 'venus', orbit }, [[3, 4], [2, 3], { to: 'mercury', ra: 0.74 * AU }, { to: 'venus', ra: 0.73 * AU }]);
}
