/**
 * The Routes view of the Flyby chain tab: sequences of planets that could get from the first stop to another planet with
 * a small launch, each on the best real dates there are for it. The sequences come from a search without dates
 * (planning/routes.ts); then dates are looked for in each, as "Search dates" does (route-finder.ts, route-dates.ts), and the
 * list goes by what those take. It takes the top-down map's place while it is wanted, as the Tisserand Graph does. A click on a
 * route makes it the chain, on the dates found (chain-editor.ts).
 */
import { el, note, setText, wholeDays } from './dom';
import type { Ratio, Route, RouteQuery } from './planning-layer';
import type { FoundDates } from './route-dates';
import { ranked, RouteFinder, type FinderHost, type RouteRow } from './route-finder';
import type { SystemView } from './system-view';

const YEAR = 365.25;
const FLYBYS = [1, 2, 3, 4, 5];
/** Departure v∞ that can be asked for, and to begin with, km/s about the Sun (elsewhere times the system's `speed`). */
const V_LEAST = 0.5, V_MOST = 15, V_USUAL = 4;

export interface RouteListHost extends FinderHost {
  view: SystemView;
  ratios: readonly Ratio[];
  /** All a search for dates to a body goes by now besides the route, as text; and the departures it looks at, in words. */
  by(to: string): string;
  leaving(): string;
  /** Make it the chain, on the dates found; null: they are still to be found. */
  use(route: Route, found: FoundDates | null): void;
}

/** Set a text with dates in it. */
const write = (e: HTMLElement, text: string): void => { if (e.textContent !== text) e.innerHTML = wholeDays(text); };

export class RouteList {
  private readonly title = el('span', { className: 'pl-routes-from' });
  private readonly to = el('select', { className: 'ui-input', title: 'Where the routes go' });
  private readonly speed = el('input', { className: 'ui-input', type: 'number', step: '0.1', title: 'Most departure v∞ when choosing routes, km/s' });
  private readonly c3 = el('span', { className: 'pl-routes-c3' });
  private readonly flybys = el('select', { className: 'ui-input', title: 'Most flybys' }, ...FLYBYS.map((n) => el('option', { value: String(n), textContent: String(n) })));
  private readonly said = el('div', { className: 'pl-routes-said', role: 'status' });
  private readonly list = el('div', { className: 'pl-routes-list' });
  readonly root: HTMLElement;
  private ids: readonly string[] = [];
  /** The planet picked here, until the chain ends somewhere else. */
  private picked = '';
  /** It was picked after the chain changed, before `update`: it is for the chain that comes. */
  private pickedSince = false;
  private readonly places: number;
  private readonly finder: RouteFinder;
  private buttons = new Map<Route, HTMLButtonElement>();
  /** The chain has changed since `update`: the routes may leave from another stop than it does, so none is taken. */
  private stale = false;

  constructor(private readonly host: RouteListHost) {
    this.flybys.value = '3';
    const { speed, noun } = host.view;
    const [least, most] = [V_LEAST, V_MOST].map((v) => Number((v * speed).toPrecision(3)));
    this.places = Math.max(1, 1 - Math.floor(Math.log10(speed) + 1e-9));
    this.speed.min = String(least);
    this.speed.max = String(most);
    this.speed.step = String(10 ** -this.places);
    this.speed.value = this.figure(V_USUAL * speed);
    this.finder = new RouteFinder(host, () => this.render());
    this.root = el('div', { className: 'pl-routes', hidden: true },
      el('div', { className: 'pl-routes-head' }, el('label', {}, this.title, this.to)),
      el('div', { className: 'pl-routes-head' }, el('label', {}, 'Leave at v∞ up to ', this.speed, ' km/s'), this.c3, el('label', {}, 'Flybys up to ', this.flybys)),
      note('hint', `The v∞ limit only picks which routes to try, as if the ${noun}s moved on circles in one plane. On real dates a route can leave faster than that. Click one to make it the chain.`, 'pl-routes-caveat'),
      this.said, this.list);
    this.to.onchange = () => {
      this.picked = this.to.value;
      this.pickedSince = this.stale;
      this.refresh();
    };
    this.speed.onchange = () => {
      const v = Number(this.speed.value);
      this.speed.value = this.figure(Number.isFinite(v) && v > 0 ? Math.max(least, Math.min(most, v)) : V_USUAL * speed);
      this.refresh();
    };
    this.flybys.onchange = () => this.refresh();
    // (Rows do not move while the pointer is over them.)
    this.list.addEventListener('pointerleave', () => this.render());
  }

  /** v∞ as the field has it: more places where speeds are small. */
  private figure(v: number): string {
    return v.toFixed(this.places);
  }

  /** The chain is another one now; until `update` has it, no route can be taken. */
  expire(): void {
    this.stale = true;
  }

  /** The chain's stops now. Called with every frame drawn: what the searches go by may have changed too. */
  update(ids: readonly string[]): void {
    const keep = this.pickedSince && this.picked !== ids[0];
    this.stale = this.pickedSince = false;
    if (ids.join() === this.ids.join()) return this.ask();
    if (!keep && (ids[ids.length - 1] !== this.ids[this.ids.length - 1] || ids[0] !== this.ids[0])) this.picked = '';
    this.ids = ids;
    this.refresh();
  }

  /** The tab is closed: nothing is looked for until it is back. */
  pause(): void {
    this.finder.pause();
  }

  /** The player's own search for a chain's dates has ended. */
  tell(...of: Parameters<RouteFinder['tell']>): void {
    this.finder.tell(...of);
  }

  private name(id: string): string {
    return this.host.view.bodies.find((p) => p.id === id)!.name;
  }

  /** Where the routes go: '' when that is still to be chosen. */
  private get goal(): string {
    const last = this.ids[this.ids.length - 1];
    return this.picked || (last === this.ids[0] ? '' : last);
  }

  private refresh(): void {
    const from = this.ids[0];
    // (A limit set before the chain is known: `update` goes by it.)
    if (!from) return;
    const { goal } = this;
    this.title.textContent = `${this.name(from)} to `;
    this.to.replaceChildren(...(goal ? [] : [el('option', { value: '', textContent: 'choose…' })]), ...this.host.view.routeBodies.filter((p) => p.id !== from).map((p) => el('option', { value: p.id, textContent: p.name })));
    this.to.value = goal;
    this.c3.textContent = `(C3 ${(Number(this.speed.value) ** 2).toFixed(1)})`;
    this.ask();
    this.render();
  }

  /** One of the two ends that no route can be worked out for. */
  private get off(): string | undefined {
    return [this.ids[0], this.goal].find((id) => !this.host.view.routeBodies.some((p) => p.id === id));
  }

  private ask(): void {
    const [from, to] = [this.ids[0], this.goal];
    const { mu, tick, speed } = this.host.view;
    const query: RouteQuery | null = !to || this.off ? null : { from, to, maxVInf: Number(this.speed.value) * 1e3, maxFlybys: Number(this.flybys.value), ratios: this.host.ratios, mu, tick, speed };
    this.finder.want(query, query ? this.host.by(to) : '');
  }

  /** The rows as they are known now. They are put in order when all are in, and not under the pointer. */
  private render(): void {
    const { rows, state } = this.finder;
    if (rows.length !== this.buttons.size || rows.some((r) => !this.buttons.has(r.route))) {
      this.buttons = new Map(rows.map((r) => [r.route, this.button(r.route)]));
      this.list.replaceChildren(...this.buttons.values());
    }
    rows.forEach((r) => this.fill(this.buttons.get(r.route)!, r));
    let sorted = false;
    if (state === 'done') {
      const order = ranked(rows).map((i) => this.buttons.get(rows[i].route)!);
      const moved = () => order.some((b, i) => this.list.children[i] !== b);
      if (moved() && !this.list.matches(':hover')) {
        const focus = this.list.contains(document.activeElement) ? document.activeElement as HTMLElement : null;
        this.list.replaceChildren(...order);
        focus?.focus({ preventScroll: true });
      }
      sorted = !moved();
    }
    write(this.said, this.text(sorted));
    this.mark();
  }

  private text(sorted: boolean): string {
    const { rows, state, error } = this.finder;
    const [from, to] = [this.ids[0], this.goal];
    if (!to) return `This chain ends where it starts. Choose where to go from ${this.name(from)}.`;
    if (this.off) return `Routes are worked out for orbits in one plane, all the same way around. ${this.name(this.off)}’s is not like that: only the search for dates can plan for it.`;
    if (state === 'failed') return `The search failed: ${error}`;
    if (state === 'idle' || state === 'routes') return 'Looking for routes…';
    if (!rows.length) return `No route from ${this.name(from)} to ${this.name(to)} within these limits. Allow a higher v∞ or more flybys.`;
    const many = rows.length === 1 ? 'One route' : `${rows.length} routes`;
    const leaving = `leaving ${this.host.leaving()}`;
    if (state === 'dates') return `${many}, finding dates ${leaving}…`;
    const farther = rows.some((r) => r.found!.at > 0) ? ', and farther where that gave none' : '';
    const order = rows.length === 1 ? '' : sorted ? ' by total Δv, cheapest first' : ', put in order of total Δv when the pointer leaves the list';
    return `${many}${order}. Searched ${leaving}${farther}. v∞ in km/s.`;
  }

  private button(r: Route): HTMLButtonElement {
    const via = r.stops.slice(1, -1).map((id) => this.name(id));
    const b = el('button', { type: 'button', className: 'ui-btn pl-route-row', title: `Make this the chain: ${r.stops.map((id) => this.name(id)).join(', ')}` },
      el('b', { textContent: via.length ? `By ${via.join(', ')}` : 'Direct' }), el('span', { className: 'pl-route-dv' }), el('span', { className: 'pl-route-more' }));
    b.onclick = () => {
      if (this.stale) return;
      const { found } = this.finder.rows.find((x) => x.route === r)!;
      this.host.use(r, found?.flyable ? found : null);
    };
    return b;
  }

  private fill(b: HTMLButtonElement, { route, found }: RouteRow): void {
    const [, dv, more] = b.children as unknown as HTMLElement[];
    const is = !found ? 'looking' : found.flyable ? 'found' : 'none';
    dv.dataset.is = is;
    setText(dv, !found ? 'finding dates…' : found.flyable ? `${(found.result.totalDv / 1e3).toFixed(2)} km/s` : 'no dates found');
    write(more, !found ? '' : found.flyable ? this.details(route, found) : 'On no date looked at is every flyby high enough.');
  }

  private details(r: Route, { times, result, at }: FoundDates): string {
    const { view } = this.host;
    const km = (v: number) => (v / 1e3).toFixed(1);
    const time = times[times.length - 1] - times[0];
    return `v∞ ${km(Math.sqrt(result.c3))} leaving ${this.name(r.stops[0])}, ${km(result.arrivalVInf)} reaching ${this.name(r.stops[r.stops.length - 1])}. ` +
      `Leaves ${view.date(times[0])}${at > 0 ? ' (searched farther)' : ''}, ${view.range.unit === 'years' ? `${(time / (YEAR * 86400)).toFixed(1)} years` : view.long(time)}.`;
  }

  /** Which of them the chain is. */
  private mark(): void {
    for (const [r, b] of this.buttons) b.setAttribute('aria-pressed', String(r.stops.join() === this.ids.join()));
  }
}
