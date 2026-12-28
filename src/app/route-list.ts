/**
 * "Suggest routes" in the Flyby chain tab: sequences of planets that could get from the first stop to another planet with
 * a small launch, from a search without dates (planning/routes.ts, in the planner worker). It takes the top-down map's
 * place while it is wanted, as "Where next?" does. A click on a route makes it the chain (chain-editor.ts); whether there
 * are dates for it is what the search for dates that follows finds out.
 */
import { el } from './dom';
import type { Ratio, Route, RouteQuery } from './planning-layer';
import type { SystemView } from './system-view';

const YEAR = 365.25;
const SHOWN = 8;
const FLYBYS = [1, 2, 3, 4, 5];
/** Departure v∞ that can be asked for, and to begin with, km/s about the Sun (elsewhere times the system's `speed`). */
const V_LEAST = 0.5, V_MOST = 15, V_USUAL = 4;

export interface RouteListHost {
  view: SystemView;
  ratios: readonly Ratio[];
  /** Runs the search when the planner has time for it; null: another one was asked for. */
  find(query: RouteQuery): Promise<Route[] | null>;
  use(route: Route): void;
}

export class RouteList {
  private readonly title = el('span', { className: 'pl-routes-from' });
  private readonly to = el('select', { className: 'ui-input', title: 'Where the routes go' });
  private readonly speed = el('input', { className: 'ui-input', type: 'number', step: '0.1', title: 'Most departure v∞, km/s' });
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
  private asked = '';
  private readonly places: number;
  private found: Route[] = [];
  /** The chain has changed since `update`: the routes may leave from another stop than it does, so none is taken. */
  private stale = false;

  /** `back`: the button to the top-down map. */
  constructor(private readonly host: RouteListHost, back: HTMLElement) {
    this.flybys.value = '3';
    const { speed, noun } = host.view;
    const [least, most] = [V_LEAST, V_MOST].map((v) => Number((v * speed).toPrecision(3)));
    this.places = Math.max(1, 1 - Math.floor(Math.log10(speed) + 1e-9));
    this.speed.min = String(least);
    this.speed.max = String(most);
    this.speed.step = String(10 ** -this.places);
    this.speed.value = this.figure(V_USUAL * speed);
    this.root = el('div', { className: 'pl-routes', hidden: true },
      el('div', { className: 'pl-routes-head' }, el('label', {}, this.title, this.to), back),
      el('div', { className: 'pl-routes-head' }, el('label', {}, 'Leave at v∞ up to ', this.speed, ' km/s'), this.c3, el('label', {}, 'Flybys up to ', this.flybys)),
      el('div', { className: 'pl-routes-caveat', textContent: `Estimates without dates: the ${noun}s may not line up. A click makes a route the chain and looks for dates. Real dates often need up to ${Number(speed.toPrecision(1))} km/s more at launch.` }),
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
  }

  /** v∞ as the field has it: more places where speeds are small. */
  private figure(v: number): string {
    return v.toFixed(this.places);
  }

  /** The chain is another one now; until `update` has it, no route can be taken. */
  expire(): void {
    this.stale = true;
  }

  /** The chain's stops now. */
  update(ids: readonly string[]): void {
    const keep = this.pickedSince && this.picked !== ids[0];
    this.stale = this.pickedSince = false;
    if (ids.join() === this.ids.join()) return;
    if (!keep && (ids[ids.length - 1] !== this.ids[this.ids.length - 1] || ids[0] !== this.ids[0])) this.picked = '';
    this.ids = ids;
    this.refresh();
  }

  private name(id: string): string {
    return this.host.view.bodies.find((p) => p.id === id)!.name;
  }

  private refresh(): void {
    const from = this.ids[0];
    const last = this.ids[this.ids.length - 1];
    const to = this.picked || (last === from ? '' : last);
    this.title.textContent = `${this.name(from)} to `;
    this.to.replaceChildren(...(to ? [] : [el('option', { value: '', textContent: 'choose…' })]), ...this.host.view.routeBodies.filter((p) => p.id !== from).map((p) => el('option', { value: p.id, textContent: p.name })));
    this.to.value = to;
    const v = Number(this.speed.value);
    this.c3.textContent = `(C3 ${(v * v).toFixed(1)})`;
    const { mu, tick, speed } = this.host.view;
    const query: RouteQuery = { from, to, maxVInf: v * 1e3, maxFlybys: Number(this.flybys.value), ratios: this.host.ratios, mu, tick, speed };
    const key = JSON.stringify([from, to, v, query.maxFlybys]);
    if (key === this.asked) return this.mark();
    this.asked = key;
    this.found = [];
    this.list.replaceChildren();
    if (!to) {
      this.said.textContent = `This chain ends where it starts. Choose where to go from ${this.name(from)}.`;
      return;
    }
    const off = [from, to].find((id) => !this.host.view.routeBodies.some((p) => p.id === id));
    if (off) {
      this.said.textContent = `Routes are worked out for orbits in one plane, all the same way around. ${this.name(off)}’s is not like that: only the search for dates can plan for it.`;
      return;
    }
    this.said.textContent = 'Looking for routes…';
    this.host.find(query).then((r) => {
      if (this.asked !== key || !r) return;
      this.said.textContent = r.length ? `${r.length > SHOWN ? `The best ${SHOWN} of ${r.length} routes` : r.length > 1 ? `${r.length} routes, best first` : 'One route'}. v∞ in km/s.`
        : `No route from ${this.name(from)} to ${this.name(to)} within these limits. Allow a higher v∞ or more flybys.`;
      this.found = r.slice(0, SHOWN);
      this.list.replaceChildren(...this.found.map((x) => this.row(x)));
      this.mark();
    }, (e: Error) => {
      if (this.asked !== key) return;
      this.asked = '';
      this.said.textContent = e.message;
    });
  }

  private row(r: Route): HTMLButtonElement {
    const km = (v: number) => (v / 1e3).toFixed(1);
    const via = r.stops.slice(1, -1).map((id) => this.name(id));
    const b = el('button', { type: 'button', className: 'ui-btn pl-route-row', title: `Make this the chain: ${r.stops.map((id) => this.name(id)).join(', ')}` },
      el('b', { textContent: via.length ? `By ${via.join(', ')}` : 'Direct' }),
      el('span', { textContent: `v∞ ${km(r.vInf[0])} out, ${km(r.vInf[r.vInf.length - 1])} in, about ${this.host.view.range.unit === 'years' ? `${(r.time / (YEAR * 86400)).toFixed(1)} years` : this.host.view.long(r.time)}` }));
    b.onclick = () => {
      if (!this.stale) this.host.use(r);
    };
    return b;
  }

  /** Which of them the chain is. */
  private mark(): void {
    [...this.list.children].forEach((b, i) => b.setAttribute('aria-pressed', String(this.found[i].stops.join() === this.ids.join())));
  }
}
