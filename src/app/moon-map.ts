/**
 * The map of a tour of moons (moon-editor.ts): every orbit about the planet is a point, its closest across and its farthest up, with
 * each moon's lines of equal v∞. The map itself is the one of the Tisserand Graph in the Flyby chain tab (OrbitMap in pass-map.ts): here is what a tour has on it, and what is said of that.
 * On it the orbits the tour goes through, joined in order and in the color of the moon that turned the ship; what the pass
 * looked at could have done; and the goal. Pointing says what an orbit is, a click on one of the tour's looks at that pass, and one on a pass that can come next takes it.
 */
import type { PlotAxes } from './porkchop-plot';
import { el } from './dom';
import { bodyColor } from './flyby-view';
import type { MoonGoalAsked, MoonNext, MoonStop } from './moon-types';
import { orbitAfter, nameOf, tourLook, tourPass, tourTurn } from './moon-view';
import { OrbitMap } from './pass-map';
import { meets, onLook, orbitSize, speedsText, type MapLayers, type MapPoint, type MapSystem, type Spot } from './pass-map-view';
import { orbitPeriod, type Orbit } from './planning-layer';
import type { SystemView } from './system-view';
import { bodyRadius } from './units';

export interface TourOnMap {
  stops: readonly MoonStop[];
  /** The stop looked at (0: the capture); null: none. */
  selected: number | null;
  goal: MoonGoalAsked;
  /** The passes that can come next, the best first, and the one looked at. */
  next?: readonly MoonNext[];
  aimed?: number | null;
  /** Why there is nothing to click, or no tour: said under the map too, as the list is out of view while that is enlarged. */
  say?: string;
  /** What comes next is still being worked out: this is said of it. */
  wait?: string;
}

/** The tour's orbits with the stop that leads to each, those that are on the map. */
export function tourPoints(center: string, stops: readonly MoonStop[]): { i: number; o: Orbit }[] {
  const look = tourLook(center);
  return stops.flatMap((z, i) => {
    const o = orbitAfter(center, z);
    return o && onLook(o, look) ? [{ i, o }] : [];
  });
}

const byDistance = (center: string, o: { periapsis: number; apoapsis: number }): Orbit => ({ rp: o.periapsis + bodyRadius(center), ra: o.apoapsis + bodyRadius(center) });
/** The passes that can come next, each at the orbit the ship comes on, those that are on the map. */
export function nextPoints(center: string, next: readonly MoonNext[]): { i: number; o: Orbit }[] {
  const look = tourLook(center);
  return next.flatMap((q, i) => {
    const o = byDistance(center, q.on);
    return onLook(o, look) ? [{ i, o }] : [];
  });
}
/** How large one is drawn: the less there is still to spend, the larger. */
export function nextSize(next: readonly MoonNext[], i: number): number {
  const all = next.flatMap((q) => (q.deadEnd || q.rest === null ? [] : [q.dv + q.rest]));
  const q = next[i];
  if (q.deadEnd || q.rest === null) return 3;
  const [lo, hi] = [Math.min(...all), Math.max(...all)];
  return 7.5 - (hi > lo ? 4 * Math.sqrt((q.dv + q.rest - lo) / (hi - lo)) : 0);
}

const stopKey = (i: number) => `stop:${i}`;
/** (Nothing else is at that moon then, coming from that height: the same option in another list is the same one.) */
const nextKey = (q: MoonNext) => `next:${q.body}:${q.t}:${q.altitude}`;

/** What lies over the moons' lines. */
export function tourLayers(view: SystemView, d: TourOnMap): MapLayers {
  const { central, about, noun } = view;
  const { goal, stops, selected, next = [] } = d;
  const orbits = tourPoints(central, stops);
  const coming = nextPoints(central, next);
  const last = orbits.at(-1);
  const priced = new Set(coming.slice(0, 3).map((p) => p.i));
  const points = [
    ...coming.map(({ i, o }): MapPoint => {
      const q = next[i];
      const name = priced.has(i) && !q.deadEnd && q.rest !== null ? `${nameOf(q.body)} ${Math.round(q.dv + q.rest).toLocaleString('en-US')} m/s` : undefined;
      return { key: nextKey(q), orbit: o, shape: 'dot', color: bodyColor(q.body), size: nextSize(next, i), hollow: q.deadEnd, label: name, takes: !q.deadEnd, cls: `pl-next-dot${q.deadEnd ? ' dead' : ''}`, data: { next: i } };
    }),
    ...orbits.map(({ i, o }): MapPoint => {
      if (i === selected) return { key: stopKey(i), orbit: o, shape: 'badge', color: '#fff', size: 9, label: i ? String(i) : 'C', takes: true, cls: 'pl-map-leg', data: { stop: i } };
      const named = i === 0 || i === last?.i || orbits.length < 12 || i % 5 === 0;
      return { key: stopKey(i), orbit: o, shape: 'dot', color: i ? bodyColor(stops[i].body) : '#fff', dark: true, size: i ? 3.5 : 5, label: !named ? undefined : i ? String(i) : 'Capture', takes: true, cls: 'pl-tour-orbit', data: { stop: i } };
    }),
  ];
  // What the pass looked at can do, from the orbit it comes on.
  const z = selected === null ? undefined : stops[selected];
  const pass = z && z.kind !== 'capture' ? tourPass(view, z, orbitAfter(central, stops[selected! - 1])) : null;
  // The way to the one aimed at, and what the pass there could do then.
  const aim = d.aimed == null ? undefined : next[d.aimed];
  const on = aim && byDistance(central, aim.on);
  const then = aim && tourPass(view, { ...aim.tour.stops[aim.tour.stops.length - 1], vInf: aim.vInf }, on!);
  const moon = goal.kind === 'moon' ? view.system.members.find((m) => m.id === goal.moon) : undefined;
  return {
    alt: `Orbits by their closest and farthest from ${about}, with each ${noun}’s lines of equal v∞, and those of the tour`,
    strong: new Set([...stops.map((q) => q.body), ...(stops.length && !d.next && !d.wait ? [] : view.bodies.map((b) => b.id)), ...(goal.kind === 'moon' ? [goal.moon] : [])]),
    home: stops.at(-1)?.body,
    points,
    passes: [...(pass ? [{ pass, color: bodyColor(z!.body), whole: true }] : []), ...(then ? [{ pass: then, color: bodyColor(aim.body), whole: false }] : [])],
    main: pass,
    ways: [
      ...orbits.slice(1).map(({ i, o }, k) => ({ from: orbits[k].o, to: o, color: bodyColor(stops[i].body), by: i === orbits[k].i + 1 ? tourTurn(view, stops[i], orbits[k].o, o) : [] })),
      ...(aim && last ? [{ from: last.o, to: on!, color: bodyColor(aim.tour.stops.at(-2)!.body), planned: true }] : []),
    ],
    goal: goal.kind === 'planet' ? { ra: goal.apoapsis + bodyRadius(central) } : moon ? { at: { rp: moon.a, ra: moon.a } } : null,
    aimed: aim && nextKey(aim),
  };
}

const systems = new Map<string, MapSystem>();
/** The planet's moons on the axes of its tours. */
function tourSystem(view: SystemView): MapSystem {
  const { central, about, noun, mu, bodies } = view;
  const v = systems.get(central) ?? { about, noun, mu, bodies, look: tourLook(central) };
  systems.set(central, v);
  return v;
}

export class MoonMap {
  private view: SystemView | null = null;
  private d: TourOnMap = { stops: [], selected: null, goal: { kind: 'capture' } };
  private readonly title = el('span');
  private readonly map: OrbitMap;
  readonly root: HTMLElement;

  constructor(private readonly select: (stop: number) => void, private readonly next: { aim(i: number): void; pick(i: number): void }, enlarge: (on: boolean) => void) {
    this.map = new OrbitMap({
      name: ({ noun }) => `Orbits of the tour: arrow keys with Shift go to the next pass or stop, without it anywhere; Page Up and Page Down go to where two ${noun}s’ lines cross; Enter goes there, or looks at that stop`,
      read: (at) => this.read(at),
      room: () => this.room(),
      take: (at) => this.take(at),
      point: (at) => {
        const i = this.option(at);
        if (i >= 0) this.next.aim(i);
      },
      enlarge,
    }, { head: [this.title] });
    this.root = this.map.root;
  }

  update(view: SystemView, d: TourOnMap): void {
    this.view = view;
    this.d = d;
    this.title.textContent = `Orbits about ${view.about}`;
    this.map.wait(d.wait ?? '');
    this.map.update(tourSystem(view), tourLayers(view, d));
  }

  get axes(): PlotAxes {
    return this.map.axes;
  }

  /** Back to the size it has beside the rest. */
  smaller(): void {
    this.map.smaller();
  }

  /** The pass that can come next, or the stop, that is pointed at; -1: none. */
  private option(at: Spot | null): number {
    return at?.key === undefined ? -1 : (this.d.next ?? []).findIndex((q) => nextKey(q) === at.key);
  }

  private stop(at: Spot | null): number {
    return at?.key === undefined ? -1 : this.d.stops.findIndex((_, i) => stopKey(i) === at.key);
  }

  private take(at: Spot): boolean {
    const i = this.option(at);
    if (i >= 0) this.next.pick(i);
    else this.select(this.stop(at));
    return i >= 0;
  }

  private room(): string[][] {
    const { central, about, long, mu, system, noun } = this.view!;
    const { axes: { x, y }, unit } = tourLook(central);
    const names = system.members.filter((m) => m.useful).map((m) => m.name);
    const M = names.reduce((a, b) => (b.length > a.length ? b : a), '');
    const size = unit.digits === 2 ? '88.88 × 88.88' : '88,888 × 88,888';
    const period = long(orbitPeriod({ rp: x[1], ra: y[1] }, mu), true);
    return [
      [`To ${M}: a dead end, no pass can follow`, `After the capture at ${nameOf(central)}: ${size} ${unit.unit}, period ${period}`, `After 88. ${M}: ${size} ${unit.unit}, period ${period}`, `Thick line: what one pass of ${M} can do, v∞ 88.88 km/s`, `Every orbit about ${about} is a point`],
      [`${size} ${unit.unit}, one of 88 here: the others are in the list`, `v∞ ${names.slice(0, 4).map((n) => `${n} 88.8`).join(', ')} km/s${names.length > 4 ? `, and ${names.length - 4} more` : ''}`, 'The larger, the less is still to spend; hollow: a dead end', `Lines: orbits that meet a ${noun} at the v∞ on them, km/s`],
    ];
  }

  private read(at: Spot | null): string[] {
    const { d } = this;
    const { central, about, bodies, mu, long, noun } = this.view!;
    const look = tourLook(central);
    const q = d.next?.[this.option(at)];
    if (at && q) {
      const here = d.next!.filter((p) => Math.abs(p.on.periapsis / q.on.periapsis - 1) < 0.02 && Math.abs(p.on.apoapsis / q.on.apoapsis - 1) < 0.02).length;
      return [`To ${nameOf(q.body)}${q.deadEnd ? ': a dead end, no pass can follow' : ': click to go there'}`, `${orbitSize(look, at.orbit)}${here > 1 ? `, one of ${here} here: the others are in the list` : ''}`];
    }
    if (at) {
      const i = this.stop(at);
      const after = i < 0 ? '' : `After ${i ? `${i}. ` : 'the capture at '}${nameOf(d.stops[i].body)}: `;
      return [`${after}${orbitSize(look, at.orbit)}, period ${long(orbitPeriod(at.orbit, mu), true)}`, speedsText(meets(at.orbit, bodies, mu), d.stops.map((s) => s.body), noun)];
    }
    if (d.say) return [d.say];
    if (d.next?.length) return ['Each large dot is a pass that can come next: click one', 'The larger, the less is still to spend; hollow: a dead end'];
    if (!d.stops.length) return [`Every orbit about ${about} is a point`, `Lines: orbits that meet a ${noun} at the v∞ on them, km/s`];
    const z = d.selected === null ? null : d.stops[d.selected];
    return z && z.kind === 'pass' && z.vInf !== null ? [`Thick line: what one pass of ${nameOf(z.body)} can do, v∞ ${(z.vInf / 1e3).toFixed(2)} km/s`, 'Each dot is the orbit after a stop: click one'] : ['Each dot is the orbit after a stop: click one', 'White dashes: the goal'];
  }
}
