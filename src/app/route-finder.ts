/**
 * What "Suggest routes" lists (route-list.ts), apart from how it looks: the sequences found, then real dates for each, and
 * the order. It starts over when what they were asked with changes, and only then: taking a route changes the chain and its
 * departure, but not where dates were looked for.
 */
import type { FoundDates } from './route-dates';
import type { LegSpec, Route, RouteQuery } from './planning-layer';

export interface FinderHost {
  find(query: RouteQuery): Promise<Route[] | null>;
  /** Dates for each route, told as they come; false: stopped. */
  dates(routes: readonly Route[], got: (i: number, found: FoundDates) => void): Promise<boolean>;
  stop(): void;
}

export interface RouteRow {
  route: Route;
  /** Null: still looked for. */
  found: FoundDates | null;
}

export type FinderState = 'idle' | 'routes' | 'dates' | 'done' | 'failed';

/** Changes closer together than this, ms, as in a drag, are one. */
const REST_MS = 300;

/** The same planets by the same kinds of legs. (A crank angle and the way round are the search's to choose.) */
const kind = (seq: readonly string[], legs: readonly Pick<LegSpec, 'resonance' | 'revs'>[]): string =>
  JSON.stringify([seq, legs.map((l) => (l.resonance ? (l.resonance === 'half' ? 'half' : [l.resonance.m, l.resonance.n]) : l.revs ?? 0))]);

export class RouteFinder {
  state: FinderState = 'idle';
  /** In the order they were found, the likeliest first. */
  rows: RouteRow[] = [];
  error = '';
  private asked = '';
  private by = '';
  private query: RouteQuery | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly host: FinderHost, private readonly changed: () => void) {}

  /** Routes for a query (null: none can be asked for), with dates by `by`: all else the searches for dates go by, as text. */
  want(query: RouteQuery | null, by: string): void {
    const asked = JSON.stringify(query);
    if (asked === this.asked && by === this.by) return;
    const same = asked === this.asked && this.rows.length > 0;
    this.drop();
    [this.asked, this.by, this.query] = [asked, by, query];
    this.rows = same ? this.rows.map(({ route }) => ({ route, found: null })) : [];
    this.state = !query ? 'idle' : same ? 'dates' : 'routes';
    if (query) this.timer = setTimeout(() => void this.work(same), REST_MS);
    this.changed();
  }

  /** Nobody looks any more: what is not finished is begun again when it is next wanted. */
  pause(): void {
    if (this.state !== 'routes' && this.state !== 'dates') return;
    this.drop();
    this.asked = this.by = '';
    this.state = 'idle';
    this.rows = [];
  }

  /** A search of the player's own for a chain found these dates (or none that can be flown), going by `by`. */
  tell(seq: readonly string[], legs: readonly LegSpec[], found: FoundDates, by: string): void {
    const row = by === this.by && this.rows.find((r) => kind(r.route.stops, r.route.legs.map((l) => ({ revs: l.revs, ...(l.resonance ? { resonance: l.resonance } : {}) }))) === kind(seq, legs));
    if (!row) return;
    row.found = found;
    this.mine.add(row);
    this.changed();
  }
  private readonly mine = new Set<RouteRow>();

  private drop(): void {
    clearTimeout(this.timer);
    this.run = {};
    this.mine.clear();
    this.error = '';
    this.host.stop();
  }
  private run = {};

  private async work(known: boolean): Promise<void> {
    const mine = this.run;
    try {
      if (!known) {
        const routes = await this.host.find(this.query!);
        if (this.run !== mine || !routes) return;
        this.rows = routes.map((route) => ({ route, found: null }));
        this.state = 'dates';
        this.changed();
      }
      const { rows } = this;
      const all = await this.host.dates(rows.map((r) => r.route), (i, found) => {
        // (What the player's own search found is what the chain has.)
        if (this.run !== mine || this.mine.has(rows[i])) return;
        rows[i].found = found;
        this.changed();
      });
      if (this.run !== mine || !all) return;
      this.state = 'done';
    } catch (e) {
      if (this.run !== mine) return;
      this.host.stop();
      this.state = 'failed';
      this.error = (e as Error).message;
    }
    this.changed();
  }
}

/** Cheapest first, by the total Δv found; then those with no dates. Alike: as they were. */
export function ranked(rows: readonly RouteRow[]): number[] {
  const dv = rows.map((r) => (r.found?.flyable ? r.found.result.totalDv : Infinity));
  return rows.map((_, i) => i).sort((a, b) => (dv[a] === dv[b] ? a - b : dv[a] - dv[b]));
}
