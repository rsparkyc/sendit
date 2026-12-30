/**
 * Which replay events to list and mark. Pure.
 *
 * The replay reports a periapsis and apoapsis of EVERY body on every orbit,
 * which for a flight in low Earth orbit includes Jupiter's. The list keeps:
 *  - every terminal / crossing event (impact, atmosphere, sphere enter / exit);
 *  - periapsis and apoapsis of a body while the craft is inside that body's
 *    sphere of influence; for the Sun (no SOI) only while the craft is in no
 *    other body's SOI (`dominant`, when given, decides that);
 *  - one "closest approach" per other body, if the craft came within
 *    `nearFactor` sphere-of-influence radii of it. It is a real encounter
 *    (`distant: false`, marked on the map) only when the craft passed within
 *    `encounterFactor` SOI radii or the body is a `target` (the mission's
 *    objectives, or chosen by the player); otherwise it is a distant minimum
 *    (the Moon seen from low Earth orbit), kept in the list under a collapsed
 *    "distant bodies" summary and never drawn.
 */
import type { EventKind, TrajectoryEvent } from './mission-layer';
import { fromSurface } from './units';

export interface ListedEvent {
  /** Index into result.events. */
  index: number;
  ev: TrajectoryEvent;
  /** 'closest' marks a per-body closest approach outside that body's SOI. */
  role: 'event' | 'closest';
  failure: boolean;
  /** A closest approach that is not an encounter (see above). */
  distant?: boolean;
}

export const FAILURE_KINDS: readonly EventKind[] = ['impact', 'atmosphere-entry'];

/** Most events listed (a drag's or a long flight's rest are thinned evenly). */
export const LIST_MAX = 400;

export interface ListOptions { nearFactor?: number; encounterFactor?: number; targets?: readonly string[]; max?: number; failureKinds?: readonly EventKind[]; dominant?: (t: number, ev: TrajectoryEvent) => string }

export function listEvents(events: readonly TrajectoryEvent[], soi: ReadonlyMap<string, number>, opts: ListOptions = {}): ListedEvent[] {
  return new EventLister().list(events, soi, opts);
}

/**
 * listEvents, again and again: of a list that starts as the one before did, only the rest is looked at. While a burn is dragged that is
 * what comes after it, and before it there may be months of low orbit. `clear` when what `dominant` says has changed.
 */
export class EventLister {
  private events: readonly TrajectoryEvent[] = [];
  private key = '';
  /** What is listed, without the closest approaches, and what could be one of those (indices). */
  private out: ListedEvent[] = [];
  private approaches: number[] = [];

  clear(): void {
    this.events = [];
    this.out = [];
    this.approaches = [];
  }

  list(events: readonly TrajectoryEvent[], soi: ReadonlyMap<string, number>, opts: ListOptions = {}): ListedEvent[] {
    const key = JSON.stringify([soi.size, opts.nearFactor, opts.targets, opts.failureKinds]);
    if (key !== this.key) this.clear();
    this.key = key;
    let same = 0;
    while (same < events.length && events[same] === this.events[same]) same++;
    while (this.out.length && this.out[this.out.length - 1].index >= same) this.out.pop();
    while (this.approaches.length && this.approaches[this.approaches.length - 1] >= same) this.approaches.pop();
    this.events = events;
    return listFrom(events, same, this.out, this.approaches, soi, opts);
  }
}

/** Look at the events from `from` on, adding to `list` and `approaches`; the whole list. */
function listFrom(events: readonly TrajectoryEvent[], from: number, list: ListedEvent[], approaches: number[], soi: ReadonlyMap<string, number>, opts: ListOptions): ListedEvent[] {
  const near = opts.nearFactor ?? 10;
  const enc = opts.encounterFactor ?? 1.5;
  const targets = opts.targets ?? [];
  const max = opts.max ?? LIST_MAX;
  const failures = opts.failureKinds ?? FAILURE_KINDS;
  for (let index = from; index < events.length; index++) {
    const ev = events[index];
    const r = soi.get(ev.body);
    if (ev.kind !== 'periapsis' && ev.kind !== 'apoapsis') {
      list.push({ index, ev, role: 'event', failure: failures.includes(ev.kind) });
      continue;
    }
    const inside = r === undefined ? (opts.dominant ? opts.dominant(ev.t, ev) === ev.body : true) : ev.distance < r;
    if (inside) {
      list.push({ index, ev, role: 'event', failure: false });
      continue;
    }
    if (ev.kind === 'periapsis' && r !== undefined && (ev.distance < near * r || targets.includes(ev.body))) approaches.push(index);
  }
  const out = list.slice();
  const closest = new Map<string, number>();
  for (const index of approaches) {
    const ev = events[index], c = closest.get(ev.body);
    if (c === undefined || ev.distance < events[c].distance) closest.set(ev.body, index);
  }
  for (const [body, index] of closest) {
    const r = soi.get(body)!;
    out.push({ index, ev: events[index], role: 'closest', failure: false, distant: !(events[index].distance < enc * r) && !targets.includes(body) });
  }
  return thinEvents(out.sort((a, b) => a.ev.t - b.ev.t || a.index - b.index), max);
}

/** Periapsis or apoapsis of the body whose sphere the craft is in. */
export const isApsis = (x: ListedEvent): boolean => x.role === 'event' && (x.ev.kind === 'periapsis' || x.ev.kind === 'apoapsis');

/** At most `max` of the events (by time): failures, crossings and closest approaches stay, the rest are thinned evenly. */
export function thinEvents(all: ListedEvent[], max = LIST_MAX): ListedEvent[] {
  if (all.length <= max) return all;
  const kept = (x: ListedEvent) => x.failure || !isApsis(x);
  const keep: ListedEvent[] = [], rest: ListedEvent[] = [];
  for (const x of all) (kept(x) ? keep : rest).push(x);
  const room = Math.max(0, max - keep.length);
  const stride = rest.length / Math.max(1, room);
  const thinned = rest.filter((_, i) => Math.floor(i / stride) !== Math.floor((i - 1) / stride));
  return [...keep, ...thinned.slice(0, room)].sort((a, b) => a.ev.t - b.ev.t || a.index - b.index);
}

const LABEL: Record<EventKind, string> = {
  periapsis: 'Periapsis',
  apoapsis: 'Apoapsis',
  impact: 'IMPACT',
  'atmosphere-entry': 'Atmosphere entry',
  'atmosphere-exit': 'Atmosphere exit',
  enter: 'Enters SOI',
  exit: 'Leaves SOI',
};

export function eventLabel(x: ListedEvent, bodyName: (id: string) => string): string {
  if (x.role === 'closest') return `Closest to ${bodyName(x.ev.body)}${x.distant ? ' (distant)' : ''}`;
  return `${LABEL[x.ev.kind]} ${bodyName(x.ev.body)}`;
}

/** Short marker text for the 3D view. */
export function eventMarker(x: ListedEvent, bodyName: (id: string) => string): string {
  const d = fromSurface(x.ev.altitude, x.ev.body);
  const b = bodyName(x.ev.body);
  switch (x.role === 'closest' ? 'closest' : x.ev.kind) {
    case 'closest': return `Closest to ${b} · ${d}`;
    case 'periapsis': return `Periapsis ${d}`;
    case 'apoapsis': return `Apoapsis ${d}`;
    case 'impact': return `IMPACT ${b}`;
    case 'atmosphere-entry': return `ENTRY ${b} ${(x.ev.speed / 1000).toFixed(2)} km/s`;
    case 'atmosphere-exit': return `exit atm ${b}`;
    case 'enter': return `→ ${b} SOI`;
    case 'exit': return `← ${b} SOI`;
  }
  return b;
}

/** One sentence saying what a marker is (tooltip and accessible name; shown on tap too). */
export function eventExplain(x: ListedEvent, bodyName: (id: string) => string): string {
  const b = bodyName(x.ev.body);
  const d = fromSurface(x.ev.altitude, x.ev.body);
  switch (x.role === 'closest' ? 'closest' : x.ev.kind) {
    case 'closest': return `Event: the craft's closest approach to ${b} on this flight, ${d}${x.distant ? ' (a distant body, not an encounter)' : ''}.`;
    case 'periapsis': return `Event: lowest point of the orbit around ${b}, ${d}.`;
    case 'apoapsis': return `Event: highest point of the orbit around ${b}, ${d}.`;
    case 'impact': return `Event: the craft hits ${b}'s surface here and the flight ends.`;
    case 'atmosphere-entry': return `Event: the craft enters ${b}'s atmosphere at ${(x.ev.speed / 1000).toFixed(2)} km/s.`;
    case 'atmosphere-exit': return `Event: the craft leaves ${b}'s atmosphere.`;
    case 'enter': return `Event: the craft enters ${b}'s sphere of influence.`;
    case 'exit': return `Event: the craft leaves ${b}'s sphere of influence.`;
  }
  return b;
}

/** The event in plain words, no abbreviations (timeline tooltips), e.g. "Apoapsis · Earth · 200 km alt". */
export function eventWords(x: ListedEvent, bodyName: (id: string) => string): string {
  const b = bodyName(x.ev.body);
  const d = fromSurface(x.ev.altitude, x.ev.body);
  switch (x.role === 'closest' ? 'closest' : x.ev.kind) {
    case 'closest': return `Closest approach to ${b} · ${d}`;
    case 'periapsis': return `Periapsis (lowest point) · ${b} · ${d}`;
    case 'apoapsis': return `Apoapsis (highest point) · ${b} · ${d}`;
    case 'impact': return `Impact on ${b}: the flight ends`;
    case 'atmosphere-entry': return `Enters ${b}'s atmosphere · ${(x.ev.speed / 1000).toFixed(2)} km/s`;
    case 'atmosphere-exit': return `Leaves ${b}'s atmosphere`;
    case 'enter': return `Enters ${b}'s sphere of influence`;
    case 'exit': return `Leaves ${b}'s sphere of influence`;
  }
  return b;
}
