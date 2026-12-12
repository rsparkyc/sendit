/**
 * The planner's Flyby chain tab: build a body sequence from chips (no typing),
 * tune each encounter date with a slider, choose the short or long way for
 * each leg, set a total Δv budget, and see the chain drawn (top-down sketch,
 * one close-up per flyby) with plain numbers beside it. Every change is
 * re-evaluated in the planner worker, coalesced so only one job runs at a time
 * and the latest settings always win.
 *
 * The budget is a single total (departure + flyby periapsis burns + arrival):
 * the chain's Δv is one sum, and a total trades naturally between burns. Each
 * date slider's track is coloured where the chain stays within the budget with
 * only that date moved (a scan run when a slider is released), and "Snap to
 * budget" moves to the nearest such date.
 */
import { el, esc } from './dom';
import { chainSvg, flybySvg, nextDate, verdict, VERDICT_COLOR, VERDICT_TEXT, type PickBody } from './flyby-view';
import { BODIES } from './physics';
import type { ChainResult, LegType } from './planning-layer';
import type { FromPlanner } from './protocol';
import { calendarToTdb, DAY, tdbToCalendar } from './time';
import { fromCenter, fromSurface } from './units';
import type { ChainSide } from './planner-ui';

const DEG = 180 / Math.PI;
type ChainMsg = Extract<FromPlanner, { type: 'chain' }>;

interface Host {
  runChain(job: { seq: string[]; times: number[]; windowDays: number | null; legTypes: LegType[]; scan?: { halfDays: number; steps: number } }, span: number, quiet: boolean): Promise<ChainMsg | null>;
  setChainSides(sides: ChainSide[]): void;
}

const dayStr = (t: number) => {
  const c = tdbToCalendar(t);
  return `${c.year}-${String(c.month).padStart(2, '0')}-${String(c.day).padStart(2, '0')}`;
};
const parseDay = (s: string): number | null => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s.trim());
  return m ? calendarToTdb({ year: +m[1], month: +m[2], day: +m[3], hour: 0, minute: 0, second: 0 }) : null;
};
const SUN = BODIES.find((b) => b.id === 'sun')!;
/** Bodies that orbit the sun directly (no moons: the chain's legs are heliocentric). */
const PICKABLE: PickBody[] = BODIES.filter((b) => b.id !== 'sun' && (b.parentId === null || b.parentId === 'sun') && b.id !== 'moon').map((b) => ({
  id: b.id,
  name: b.name,
  helio: b.state0.map((x, k) => x - SUN.state0[k]),
}));
const nameOf = (id: string) => BODIES.find((b) => b.id === id)?.name ?? id;
const muOf = (id: string) => BODIES.find((b) => b.id === id)?.gm ?? 0;
const pick = (id: string) => PICKABLE.find((b) => b.id === id) ?? PICKABLE[0];
const SCAN_STEPS = 60;

interface Stop { id: string; anchor: number; offset: number }

function btn(text: string, onClick: () => void, cls = '', title = ''): HTMLButtonElement {
  const b = el('button', { className: `btn pl-btn ${cls}`, textContent: text, type: 'button', title: title || text, ariaLabel: title || text });
  b.onclick = onClick;
  return b;
}

export class ChainEditor {
  readonly root: HTMLElement;
  readonly result = el('div', { className: 'pl-result' });
  private readonly visual = el('div', { className: 'pl-chain-visual' });
  private readonly list = el('div', { className: 'pl-stops' });
  private readonly status = el('div', { className: 'hint pl-chain-status', role: 'status' });
  private readonly budget = el('input', { type: 'range', className: 'pl-range', min: '1', max: '30', step: '0.1', value: '10', title: 'Δv budget, km/s' });
  private readonly budgetOut = el('span', { className: 'pl-budget-out' });
  private readonly win = el('input', { type: 'range', className: 'pl-range', min: '10', max: '365', step: '5', value: '60', title: 'Date range of each slider, ± days' });
  private readonly winOut = el('span');
  private stops: Stop[];
  private legTypes: LegType[];
  private scan: number[][] | null = null;
  private last: ChainMsg | null = null;
  private busy = false;
  private pending: { scan: boolean; loud: boolean } | null = null;
  private sliders: HTMLInputElement[] = [];
  private searching = false;

  constructor(private readonly host: Host) {
    const t0 = parseDay('2026-03-20')!;
    this.stops = [{ id: 'earth', anchor: t0, offset: 0 }];
    for (const id of ['venus', 'earth']) this.stops.push({ id, anchor: this.defaultDate(this.stops.length, id), offset: 0 });
    this.legTypes = ['auto', 'auto'];
    const chips = el('div', { className: 'pl-chips', role: 'group', ariaLabel: 'Add a stop' },
      el('span', { className: 'pl-chips-label', textContent: 'Add a stop:' }),
      ...PICKABLE.map((b) => {
        const c = btn(b.name, () => this.addStop(b.id), 'pl-chip', `Add ${b.name} to the end of the chain`);
        return c;
      }));
    this.budget.oninput = () => {
      this.syncBudget();
      this.paintTracks();
      if (this.last) this.render(this.last);
    };
    this.win.oninput = () => {
      this.winOut.textContent = `± ${this.win.value} days`;
      this.renderStops();
    };
    this.win.onchange = () => this.request(true);
    this.winOut.textContent = `± ${this.win.value} days`;
    this.syncBudget();
    this.renderStops();
    this.root = el('div', { className: 'pl-chain' },
      el('div', { className: 'pl-form' },
        el('p', { className: 'blurb', textContent: 'Pick the bodies in order (departure, flybys, arrival), then drag the date sliders: the drawing and the numbers follow. Search dates finds the cheapest dates within each slider\'s range.' }),
        chips,
        this.list,
        el('label', { className: 'pl-field' }, el('span', { textContent: 'Δv budget (total of all burns)' }), el('div', { className: 'pl-slider-row' }, this.budget, this.budgetOut)),
        el('label', { className: 'pl-field' }, el('span', { textContent: 'Date slider range' }), el('div', { className: 'pl-slider-row' }, this.win, this.winOut)),
        el('div', { className: 'pl-row' },
          btn('Check these dates', () => this.request(true, true), 'primary'),
          btn('Search dates', () => void this.search()),
          btn('Snap to budget', () => this.snap(), '', 'Move the one date that brings the chain within the Δv budget with the smallest change')),
        this.status,
        el('p', { className: 'pl-warn', textContent: 'Plausibility check only: planet-center to planet-center Lambert legs, zero revolutions. Resonant returns, multi-revolution legs and deep-space maneuvers are not considered; refine any chain in the Transfer and Target flyby tabs.' })),
      el('div', { className: 'pl-chain-out' }, this.visual, this.result));
  }

  // -- Sequence -------------------------------------------------------------------

  private time(i: number): number {
    return this.stops[i].anchor + this.stops[i].offset * DAY;
  }

  private defaultDate(i: number, id: string): number {
    const prev = this.stops[i - 1];
    return nextDate(this.time(i - 1), pick(prev.id), pick(id), SUN.gm);
  }

  private addStop(id: string): void {
    this.stops.push({ id, anchor: this.defaultDate(this.stops.length, id), offset: 0 });
    this.legTypes.push('auto');
    this.changed();
  }

  private removeStop(i: number): void {
    if (this.stops.length <= 2) return;
    this.stops.splice(i, 1);
    this.legTypes.splice(Math.max(0, i - 1), 1);
    this.changed();
  }

  private changed(): void {
    this.scan = null;
    this.renderStops();
    this.request(true);
  }

  private renderStops(): void {
    const W = Number(this.win.value);
    const n = this.stops.length;
    this.sliders = [];
    const rows: HTMLElement[] = [];
    this.stops.forEach((s, i) => {
      if (i > 0) {
        const way = el('select', { className: 'pl-input', title: `Leg ${i} way round` });
        for (const [v, l] of [['auto', 'Prograde (auto)'], ['short', 'Short way, Type I (< 180°)'], ['long', 'Long way, Type II (> 180°)']] as const) way.append(el('option', { value: v, textContent: l }));
        way.value = this.legTypes[i - 1];
        way.onchange = () => {
          this.legTypes[i - 1] = way.value as LegType;
          this.scan = null;
          this.request(true);
        };
        const legInfo = el('span', { className: 'pl-leg-info', textContent: `Leg ${i}: ${nameOf(this.stops[i - 1].id)} → ${nameOf(s.id)}, ${Math.round((this.time(i) - this.time(i - 1)) / DAY)} days` });
        rows.push(el('div', { className: 'pl-legrow' }, legInfo, way));
      }
      const sel = el('select', { className: 'pl-input', title: `Stop ${i + 1} body` });
      for (const b of PICKABLE) sel.append(el('option', { value: b.id, textContent: b.name }));
      sel.value = s.id;
      sel.onchange = () => {
        s.id = sel.value;
        this.changed();
      };
      const date = el('input', { type: 'date', className: 'pl-input', title: `Stop ${i + 1} date`, value: dayStr(this.time(i)) });
      date.onchange = () => {
        const t = parseDay(date.value);
        if (t === null) return;
        s.anchor = t;
        s.offset = 0;
        this.changed();
      };
      s.offset = Math.max(-W, Math.min(W, s.offset));
      const slider = el('input', { type: 'range', className: 'pl-range pl-date-range', min: String(-W), max: String(W), step: '1', value: String(s.offset), title: `Stop ${i + 1} date slider` });
      slider.oninput = () => {
        s.offset = Number(slider.value);
        date.value = dayStr(this.time(i));
        this.updateLegInfo();
        this.request(false);
      };
      slider.onchange = () => this.request(true);
      this.sliders.push(slider);
      const role = i === 0 ? 'Depart' : i === n - 1 ? 'Arrive' : 'Flyby';
      const rm = btn('✕', () => this.removeStop(i), 'pl-rm', `Remove stop ${i + 1}`);
      rm.disabled = n <= 2;
      rows.push(el('div', { className: 'pl-stop', dataset: { stop: String(i + 1) } },
        el('span', { className: 'pl-stop-n', textContent: `${i + 1}. ${role}` }), sel, date, rm,
        el('div', { className: 'pl-slider-row pl-stop-slider' }, slider)));
    });
    this.list.replaceChildren(...rows);
    this.paintTracks();
  }

  private updateLegInfo(): void {
    this.list.querySelectorAll('.pl-leg-info').forEach((e, k) => {
      const i = k + 1;
      e.textContent = `Leg ${i}: ${nameOf(this.stops[i - 1].id)} → ${nameOf(this.stops[i].id)}, ${Math.round((this.time(i) - this.time(i - 1)) / DAY)} days`;
    });
  }

  private syncBudget(): void {
    this.budgetOut.textContent = `${Number(this.budget.value).toFixed(1)} km/s`;
  }

  /** Colour each date slider's track: green where the chain is within budget (that date moved alone), red elsewhere. */
  private paintTracks(): void {
    const cap = Number(this.budget.value) * 1e3;
    const W = Number(this.win.value);
    this.sliders.forEach((sl, i) => {
      const row = this.scan?.[i];
      if (!row || this.scanW !== W) {
        sl.style.background = '';
        sl.removeAttribute('data-scan');
        return;
      }
      const stops = row.map((v, k) => `${v <= cap ? '#2f8f55' : '#6b2b2b'} ${((k / (row.length - 1)) * 100).toFixed(1)}%`);
      sl.style.background = `linear-gradient(to right, ${stops.join(', ')})`;
      sl.setAttribute('data-scan', 'true');
    });
  }

  private scanW = 0;

  /** Move the single date that reaches the budget with the smallest change. */
  private snap(): void {
    const cap = Number(this.budget.value) * 1e3;
    if (this.last && this.last.result.totalDv <= cap) {
      this.status.textContent = 'Already within the budget.';
      return;
    }
    if (!this.scan) {
      this.status.textContent = 'Release a slider or press Check these dates first (the budget scan runs then).';
      return;
    }
    let best: { i: number; off: number } | null = null;
    this.scan.forEach((row, i) => {
      row.forEach((v, k) => {
        if (!(v <= cap)) return;
        const off = -this.scanW + (2 * this.scanW * k) / SCAN_STEPS;
        if (!best || Math.abs(off - this.stops[i].offset) < Math.abs(best.off - this.stops[best.i].offset)) best = { i, off };
      });
    });
    if (!best) {
      this.status.textContent = 'No single date within the sliders\' range brings this chain within the budget. Try Search dates, a wider range or another sequence.';
      return;
    }
    const b: { i: number; off: number } = best;
    this.stops[b.i].offset = Math.round(b.off);
    this.status.textContent = `Moved stop ${b.i + 1} (${nameOf(this.stops[b.i].id)}) to ${dayStr(this.time(b.i))}.`;
    this.renderStops();
    this.request(true);
  }

  // -- Worker ---------------------------------------------------------------------

  private job(scan: boolean, windowDays: number | null = null) {
    const W = Number(this.win.value);
    return {
      job: { seq: this.stops.map((s) => s.id), times: this.stops.map((_, i) => this.time(i)), windowDays, legTypes: this.legTypes.slice(), scan: scan ? { halfDays: W, steps: SCAN_STEPS } : undefined },
      span: (Math.max(W, windowDays ?? 0) + 1) * DAY,
    };
  }

  /** Evaluate the current settings; coalesced so one job runs at a time and the latest settings win. */
  request(scan: boolean, loud = false): void {
    if (this.searching) return;
    if (this.busy) {
      this.pending = { scan: scan || !!this.pending?.scan, loud: loud || !!this.pending?.loud };
      return;
    }
    void this.runNow(scan, loud);
  }

  private async runNow(scan: boolean, loud: boolean): Promise<void> {
    this.busy = true;
    const { job, span } = this.job(scan);
    const W = Number(this.win.value);
    const anchors = this.stops.map((_, i) => this.time(i));
    try {
      const r = await this.host.runChain(job, span, !loud);
      if (r) {
        const moved = this.stops.some((_, i) => this.time(i) !== anchors[i]);
        if (r.scan && !moved) {
          // Scan rows are centred on the dates evaluated: re-centre the sliders there.
          this.scan = r.scan;
          this.scanW = W;
          this.stops.forEach((s, i) => {
            s.anchor = anchors[i];
            s.offset = 0;
          });
          this.renderStops();
        }
        this.last = r;
        this.render(r);
        this.paintTracks();
      }
    } catch (e) {
      this.result.innerHTML = `<div class="pl-fail">${esc((e as Error).message)}</div>`;
    } finally {
      this.busy = false;
      const p = this.pending;
      this.pending = null;
      if (p && !this.searching) void this.runNow(p.scan, p.loud);
    }
  }

  private async search(): Promise<void> {
    const W = Number(this.win.value);
    const { job, span } = this.job(true, W);
    this.status.textContent = 'Searching dates…';
    this.searching = true;
    this.pending = null;
    try {
      const r = await this.host.runChain(job, span, false);
      if (!r) return;
      this.stops.forEach((s, i) => {
        s.anchor = r.times[i];
        s.offset = 0;
      });
      this.scan = r.scan ?? null;
      this.scanW = W;
      this.last = r;
      this.renderStops();
      this.render(r);
      this.status.textContent = `Search: ${r.evaluations.toLocaleString('en-US')} evaluations, ${r.ms.toFixed(0)} ms. Sliders re-centred on the found dates.`;
    } catch (e) {
      this.result.innerHTML = `<div class="pl-fail">${esc((e as Error).message)}</div>`;
    } finally {
      this.searching = false;
    }
  }

  // -- Output ---------------------------------------------------------------------

  private render(r: ChainMsg): void {
    const seq = this.stops.map((s) => s.id);
    if (r.result.legs.length !== seq.length - 1) return;
    const cap = Number(this.budget.value) * 1e3;
    const res = r.result;
    const map = chainSvg({ seq, names: seq.map(nameOf), times: r.times, states: res.states, result: res, muSun: SUN.gm });
    const cards = res.flybys.map((f, k) => {
      const v = verdict(f);
      const alt = Number.isFinite(f.rpPowered) ? fromSurface(f.rpPowered - f.radius, f.body) : '—';
      return `<div class="pl-flyby-card" data-body="${esc(f.body)}" data-verdict="${v}">` +
        `<div class="pl-card-title">Flyby ${k + 1}: ${esc(nameOf(f.body))}, ${dayStr(f.t)}</div>` + flybySvg(f, muOf(f.body), nameOf(f.body)) +
        `<div class="pl-verdict" style="color:${VERDICT_COLOR[v]}">${esc(VERDICT_TEXT[v])}</div>` +
        `<dl class="pl-kv"><dt>Closest approach (altitude)</dt><dd>${esc(alt)}</dd>` +
        `<dt>Lowest safe altitude</dt><dd>${esc(fromSurface(f.minRadius - f.radius, f.body))}</dd>` +
        `<dt>Turn needed</dt><dd>${(f.turnAngle * DEG).toFixed(1)}°</dd>` +
        `<dt>Most turn a free flyby gives at the lowest safe altitude</dt><dd>${(maxTurnAt(f) * DEG).toFixed(1)}°</dd>` +
        `<dt>Speed mismatch (v∞ out − in)</dt><dd>${f.mismatch.toFixed(0)} m/s</dd>` +
        `<dt>Periapsis burn (powered flyby)</dt><dd>${f.periapsisDv.toFixed(0)} m/s</dd></dl></div>`;
    }).join('');
    this.visual.innerHTML = `<div class="pl-map-wrap">${map}</div>${cards ? `<div class="pl-cards">${cards}</div>` : ''}`;
    this.result.innerHTML = chainTable(seq, r.times, res, r.ms, r.evaluations, cap);
    const sides: ChainSide[] = res.flybys.map((f, i) => ({ body: f.body, next: res.flybys[i + 1]?.body ?? seq[seq.length - 1], theta: r.sides[i] }));
    this.host.setChainSides(sides);
    if (sides.length) this.result.append(el('div', { className: 'hint', textContent: `Pass sides toward the next body (Refine and Target flyby offer them under Pass): ${sides.map((s) => `${nameOf(s.body)} ${s.theta.toFixed(1)}°`).join(', ')}.` }));
  }
}

function maxTurnAt(f: ChainResult['flybys'][number]): number {
  const mu = muOf(f.body);
  return 2 * Math.asin(1 / (1 + (f.minRadius * f.vInfInMag * f.vInfInMag) / mu));
}

function chainTable(seq: string[], times: number[], r: ChainResult, ms: number, evals: number, cap: number): string {
  const kms = (v: number) => (Number.isFinite(v) ? `${(v / 1e3).toFixed(2)} km/s` : '—');
  const within = r.totalDv <= cap;
  const legRows = r.legs.map((l, i) => `<tr><td>Leg ${i + 1}</td><td>${esc(nameOf(l.from))} → ${esc(nameOf(l.to))}</td><td>${dayStr(l.t0)} → ${dayStr(l.t1)}</td><td>${Math.round((l.t1 - l.t0) / DAY)} d</td><td>${Number.isFinite(l.transferAngle) ? `${(l.transferAngle * DEG).toFixed(0)}° (${l.transferAngle < Math.PI ? 'Type I' : 'Type II'}${l.retrograde ? ', retrograde' : ''})` : '—'}</td></tr>`).join('');
  const burns = [`<tr><td>Departure burn from a 200 km parking orbit at ${esc(nameOf(seq[0]))}</td><td>${kms(r.departureDv)}</td></tr>`,
    ...r.flybys.map((f) => `<tr><td>Periapsis burn at ${esc(nameOf(f.body))}</td><td>${kms(Math.abs(f.mismatch))}</td></tr>`),
    `<tr><td>Arrival at ${esc(nameOf(seq[seq.length - 1]))} (flyby, no capture)</td><td>${kms(r.arrivalDv)}</td></tr>`,
    `<tr class="pl-total"><td><b>Total</b> (budget ${(cap / 1e3).toFixed(1)} km/s)</td><td><b class="${within ? '' : 'bad'}">${kms(r.totalDv)}</b> ${within ? 'within budget' : 'over budget'}</td></tr>`].join('');
  const rows = r.flybys.map((f) => {
    const flag = f.poweredBelowSurface ? '<b class="bad">below the surface</b>' : f.poweredBelowMin ? '<b class="warnc">below the minimum altitude</b>' : 'ok';
    return `<tr><td>${esc(nameOf(f.body))}<br><small>${dayStr(f.t)}</small></td><td>${(f.vInfInMag / 1e3).toFixed(2)} / ${(f.vInfOutMag / 1e3).toFixed(2)} km/s</td><td>${f.mismatch.toFixed(0)} m/s</td><td>${(f.turnAngle * DEG).toFixed(1)}°</td><td>${Number.isFinite(f.rpPowered) ? esc(fromCenter(f.rpPowered, f.body)) : '—'}<br><small>ballistic ${Number.isFinite(f.rpBallistic) ? esc(fromCenter(f.rpBallistic, f.body)) : '—'}</small></td><td>${flag}</td></tr>`;
  }).join('');
  return `<div class="${r.ok ? 'pl-ok' : 'pl-fail'}">${seq.map(nameOf).map(esc).join(' → ')}: departure C3 ${(r.c3 / 1e6).toFixed(2)} km²/s², arrival v∞ ${kms(r.arrivalVInf)}, Δv estimate ${kms(r.totalDv)}. ${evals > 1 ? `${evals.toLocaleString('en-US')} evaluations, ` : ''}${ms.toFixed(0)} ms.</div>` +
    `<table class="pl-table pl-legs"><tr><th>Leg</th><th>Route</th><th>Dates</th><th>Flight time</th><th>Transfer angle</th></tr>${legRows}</table>` +
    `<table class="pl-table pl-burns"><tr><th>Burn</th><th>Δv</th></tr>${burns}</table>` +
    (rows ? `<table class="pl-table"><tr><th>Flyby</th><th>v∞ in / out</th><th>Mismatch</th><th>Turn</th><th>Required periapsis</th><th>Check</th></tr>${rows}</table>` : '<div class="hint">No intermediate flybys (a direct leg).</div>') +
    `<div class="hint">Dates: ${times.map(dayStr).join(', ')}. Mismatch: |v∞ out| − |v∞ in|, which a ballistic flyby cannot provide (powered-flyby periapsis burn in the Δv estimate). Required periapsis from the powered-flyby model; minimum altitudes are the top of the atmosphere.</div>`;
}
