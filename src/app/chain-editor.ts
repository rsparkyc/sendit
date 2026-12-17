/**
 * The planner's Flyby chain tab: build a body sequence from chips (no typing),
 * tune the departure date and each leg's flight time with sliders (a leg's
 * slider is centred on the Hohmann time between its bodies, and moving a stop
 * moves every later one with it, so later legs keep their flight times), choose the short or long way for
 * each leg (or a number of complete revolutions, or a resonant return to the
 * same body with a resonance ratio and crank angle), set a total Δv budget, and see the chain drawn (top-down sketch,
 * one close-up per flyby) with plain numbers beside it. Every change is
 * re-evaluated in the planner worker, coalesced so only one job runs at a time
 * and the latest settings always win.
 *
 * The budget is a single total (departure + flyby periapsis burns + arrival):
 * the chain's Δv is one sum, and a total trades naturally between burns. Each
 * slider's track is coloured where the chain stays within the budget with only
 * that slider moved (a scan run when a slider is released), and "Snap to
 * budget" moves to the nearest such setting.
 */
import { el, esc } from './dom';
import { chainSvg, flybySvg, legReference, MIN_TOF_DAYS, nextDate, rippleTimes, semiMajorAxis, tofSlider, verdict, VERDICT_COLOR, VERDICT_TEXT, type PickBody } from './flyby-view';
import { BODIES } from './physics';
import type { ChainResult, LegSpec, LegType, Resonance } from './planning-layer';
import type { ChainScan, FromPlanner } from './protocol';
import { calendarToTdb, DAY, tdbToCalendar } from './time';
import { fromCenter, fromSurface } from './units';
import type { ChainSide } from './planner-ui';

const DEG = 180 / Math.PI;
type ChainMsg = Extract<FromPlanner, { type: 'chain' }>;

interface Host {
  runChain(job: { seq: string[]; times: number[]; windowDays: number | null; legs: LegSpec[]; scan?: ChainScan; tofWindows?: [number, number][] }, span: number, quiet: boolean): Promise<ChainMsg | null>;
  setChainSides(sides: ChainSide[]): void;
  useChain(chain: { seq: string[]; times: number[]; result: ChainResult; sides: number[] }, out: HTMLElement, opts: { trims: boolean }): Promise<void>;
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
/** Resonance choices for a same-body leg: m body periods to n spacecraft revolutions, or a half-period return. */
const RATIOS = ['1:1', '2:1', '3:1', '3:2', '4:3', '1:2', '2:3', 'half'] as const;
const resonanceOf = (v: string): Resonance => (v === 'half' ? 'half' : { m: Number(v.split(':')[0]), n: Number(v.split(':')[1]) });
const ratioOf = (r: Resonance): string => (r === 'half' ? 'half' : `${r.m}:${r.n}`);
const MAX_REVS = 5;

/** A stop: body and absolute encounter time (s TDB). */
interface Stop { id: string; t: number }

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
  private readonly win = el('input', { type: 'range', className: 'pl-range', min: '10', max: '365', step: '5', value: '60', title: 'Range of each slider, ± days (around the Hohmann time for a leg)' });
  private readonly winOut = el('span');
  private stops: Stop[];
  private legs: LegSpec[];
  private scan: number[][] | null = null;
  private last: ChainMsg | null = null;
  private busy = false;
  private pending: { scan: boolean; loud: boolean } | null = null;
  private sliders: HTMLInputElement[] = [];
  private dates: HTMLInputElement[] = [];
  private searching = false;
  /** "Use this chain" (#161): shown once a check succeeds; its per-leg report below. */
  private readonly useOut = el('div', { className: 'pl-apply-out', role: 'status' });
  private readonly useBtn = btn('Use this chain', () => void this.useChain(), 'primary', 'Use this chain: insert the departure burn and a corrected burn per leg');
  /** Add correction trims before each encounter (#171), solved against the flight as flown. */
  private readonly useTrims = el('input', { type: 'checkbox', checked: true, title: 'Add correction trims before each encounter' });
  private readonly useBox = el('div', { className: 'pl-apply' },
    el('div', { className: 'sub', textContent: 'Use this chain' }),
    el('p', { className: 'hint', textContent: 'Inserts the departure burn, refines it to the first flyby at the chain\'s closest-approach altitude and pass side, then adds a burn two days after each flyby, corrected toward the next stop. Every burn is flown with a small execution error, so with correction trims on, each leg also gets midcourse trims of the spacecraft (early, midcourse and a few days before the encounter), each solved against the flight as flown. A leg counts only if the flight as flown passes on target. The plan changes once, at the end; canceled, it stays as it was. A leg that fails stops the run, and the legs before it are applied.' }),
    el('label', { className: 'pl-check' }, this.useTrims, ' Add correction trims before each encounter'),
    el('div', { className: 'pl-row' }, this.useBtn),
    this.useOut);
  private using = false;
  /** Last HTML written to the drawing. */
  private visualHtml = '';
  /** Centre of the departure date slider (s TDB); the slider's value is whole days from it. */
  private depAnchor: number;

  constructor(private readonly host: Host) {
    const t0 = parseDay('2026-03-20')!;
    this.depAnchor = t0;
    this.stops = [{ id: 'earth', t: t0 }];
    for (const id of ['venus', 'earth']) this.stops.push({ id, t: this.defaultDate(this.stops.length, id) });
    this.legs = [{ type: 'auto' }, { type: 'auto' }];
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
        el('p', { className: 'blurb', textContent: 'Pick the bodies in order (departure, flybys, arrival), then drag the sliders (the departure date, then each leg\'s flight time, centred on the Hohmann time): the drawing and the numbers follow, and later dates move with an earlier one. Search dates finds the cheapest dates within each slider\'s range.' }),
        chips,
        this.list,
        el('label', { className: 'pl-field' }, el('span', { textContent: 'Δv budget (total of all burns)' }), el('div', { className: 'pl-slider-row' }, this.budget, this.budgetOut)),
        el('label', { className: 'pl-field' }, el('span', { textContent: 'Slider range (departure date, flight time around Hohmann)' }), el('div', { className: 'pl-slider-row' }, this.win, this.winOut)),
        el('div', { className: 'pl-row' },
          btn('Check these dates', () => this.request(true, true), 'primary'),
          btn('Search dates', () => void this.search()),
          btn('Snap to budget', () => this.snap(), '', 'Move the one date that brings the chain within the Δv budget with the smallest change')),
        this.status,
        el('p', { className: 'pl-warn', textContent: 'Plausibility check only: planet-center to planet-center Lambert legs (zero or more complete revolutions), and resonant returns to the same body modelled on the v∞ sphere (two-body arcs; the return date follows from the body). Deep-space maneuvers are not considered; refine any chain in the Transfer and Target flyby tabs.' })),
      el('div', { className: 'pl-chain-out' }, this.visual, this.result, this.useBox));
    this.useBox.style.display = 'none';
  }

  // -- Sequence -------------------------------------------------------------------

  private time(i: number): number {
    return this.stops[i].t;
  }

  /** Move stop i to time t; every later stop moves with it, so later legs keep their flight times. */
  private moveStop(i: number, t: number): void {
    rippleTimes(this.stops.map((s) => s.t), i, t).forEach((x, j) => {
      this.stops[j].t = x;
    });
  }

  /** Leg i's (1-based) reference flight time: Hohmann between its bodies (one period for the same body), s. */
  private legRef(i: number): number {
    return legReference(pick(this.stops[i - 1].id), pick(this.stops[i].id), SUN.gm);
  }

  /** Leg i's flight-time slider: values are days from the reference time. */
  private legSlider(i: number) {
    return tofSlider(this.legRef(i), Number(this.win.value));
  }

  /** Reset leg i (1-based) to its reference flight time, later stops following. */
  private resetLeg(i: number): void {
    if (i < 1 || i >= this.stops.length) return;
    this.moveStop(i, this.time(i - 1) + Math.max(30 * DAY, this.legRef(i)));
  }

  private defaultDate(i: number, id: string): number {
    const prev = this.stops[i - 1];
    return nextDate(this.time(i - 1), pick(prev.id), pick(id), SUN.gm);
  }

  private addStop(id: string): void {
    this.stops.push({ id, t: this.defaultDate(this.stops.length, id) });
    this.legs.push({ type: 'auto' });
    this.changed();
  }

  private removeStop(i: number): void {
    if (this.stops.length <= 2) return;
    const tofs = this.stops.map((s, j) => (j > 0 ? s.t - this.stops[j - 1].t : 0));
    this.stops.splice(i, 1);
    this.legs.splice(Math.max(0, i - 1), 1);
    if (i === 0) this.depAnchor = this.time(0);
    else if (i < this.stops.length) {
      // The merged leg starts at its Hohmann time; legs after it keep their flight times.
      this.resetLeg(i);
      for (let j = i + 1; j < this.stops.length; j++) this.stops[j].t = this.stops[j - 1].t + tofs[j + 1];
    }
    this.dropBadResonances();
    this.changed();
  }

  /** A resonant leg needs the same body at both ends and an incoming leg; otherwise it goes back to a plain leg. */
  private dropBadResonances(): void {
    this.legs.forEach((l, k) => {
      if (l.resonance && !this.resonantAllowed(k + 1)) this.legs[k] = { type: 'auto' };
    });
  }

  /** Leg i (1-based) may be resonant. */
  private resonantAllowed(i: number): boolean {
    return i >= 2 && this.stops[i - 1].id === this.stops[i].id;
  }

  /** Move stop i to the resonance's approximate return date (the worker solves the exact one). */
  private placeReturn(i: number): void {
    const r = this.legs[i - 1].resonance;
    if (!r) return;
    const b = pick(this.stops[i].id);
    const a = semiMajorAxis(b.helio, SUN.gm);
    const P = 2 * Math.PI * Math.sqrt((a * a * a) / SUN.gm);
    this.moveStop(i, this.time(i - 1) + Math.round(((r === 'half' ? 0.5 : r.m) * P) / DAY) * DAY);
  }

  private changed(): void {
    this.scan = null;
    this.dropBadResonances();
    this.renderStops();
    this.request(true);
  }

  private renderStops(): void {
    const W = Number(this.win.value);
    const n = this.stops.length;
    this.sliders = [];
    this.dates = [];
    const rows: HTMLElement[] = [];
    this.stops.forEach((s, i) => {
      if (i > 0) {
        rows.push(this.legRow(i));
      }
      const sel = el('select', { className: 'pl-input', title: `Stop ${i + 1} body` });
      for (const b of PICKABLE) sel.append(el('option', { value: b.id, textContent: b.name }));
      sel.value = s.id;
      sel.onchange = () => {
        s.id = sel.value;
        // A new body changes the legs on both sides: both go back to their Hohmann times (later legs keep theirs).
        this.resetLeg(i);
        this.resetLeg(i + 1);
        this.changed();
      };
      const derived = i > 0 && !!this.legs[i - 1].resonance;
      const date = el('input', { type: 'date', className: 'pl-input', title: `Stop ${i + 1} date`, value: dayStr(this.time(i)) });
      date.disabled = derived;
      date.onchange = () => {
        const t = parseDay(date.value);
        if (t === null) return;
        if (i > 0 && !(t - this.time(i - 1) >= MIN_TOF_DAYS * DAY)) {
          date.value = dayStr(this.time(i));
          this.status.textContent = `Stop ${i + 1} must come at least ${MIN_TOF_DAYS} days after stop ${i}.`;
          return;
        }
        if (i === 0) this.depAnchor = t;
        this.moveStop(i, t);
        this.changed();
      };
      this.dates.push(date);
      let slider: HTMLInputElement;
      if (i === 0) {
        const v = Math.max(-W, Math.min(W, Math.round((this.time(0) - this.depAnchor) / DAY)));
        slider = el('input', { type: 'range', className: 'pl-range pl-date-range', min: String(-W), max: String(W), step: '1', value: String(v), title: 'Departure date slider', ariaLabel: 'Departure date slider' });
        slider.oninput = () => this.slide(0, this.depAnchor + Number(slider.value) * DAY);
      } else {
        const ls = this.legSlider(i);
        const ref = this.legRef(i);
        const v = Math.max(ls.min, Math.min(ls.max, Math.round((this.time(i) - this.time(i - 1) - ref) / DAY)));
        slider = el('input', { type: 'range', className: 'pl-range pl-date-range pl-tof-range', min: String(ls.min), max: String(ls.max), step: '1', value: String(v), title: `Leg ${i} flight time slider`, ariaLabel: `Leg ${i} flight time, days from the ${this.stops[i - 1].id === s.id ? 'one-period' : 'Hohmann'} time of ${Math.round(ref / DAY)} days (middle)` });
        slider.oninput = () => this.slide(i, this.time(i - 1) + ref + Number(slider.value) * DAY);
      }
      slider.onchange = () => this.request(true);
      slider.disabled = derived;
      if (derived) slider.title = `Leg ${i} flight time (set by the resonance)`;
      this.sliders.push(slider);
      const role = i === 0 ? 'Depart' : i === n - 1 ? 'Arrive' : 'Flyby';
      const rm = btn('✕', () => this.removeStop(i), 'pl-rm', `Remove stop ${i + 1}`);
      rm.disabled = n <= 2;
      rows.push(el('div', { className: 'pl-stop', dataset: { stop: String(i + 1) } },
        el('span', { className: 'pl-stop-n', textContent: `${i + 1}. ${role}` }), sel, rm,
        el('div', { className: 'pl-stop-date' }, date, el('div', { className: 'pl-slider-row pl-stop-slider' }, slider))));
    });
    this.list.replaceChildren(...rows);
    this.paintTracks();
  }

  /** A slider moved stop i to time t: later stops follow; refresh the dates and leg lines in place. */
  private slide(i: number, t: number): void {
    this.moveStop(i, t);
    this.dates.forEach((d, j) => {
      d.value = dayStr(this.time(j));
    });
    this.updateLegInfo();
    this.request(false);
  }

  /** Leg i's row (1-based): route and flight time, way round, revolutions and branch, or resonance and crank. */
  private legRow(i: number): HTMLElement {
    const leg = this.legs[i - 1];
    const refresh = () => {
      this.scan = null;
      this.renderStops();
      this.request(true);
    };
    const way = el('select', { className: 'pl-input', title: `Leg ${i} way round` });
    const ways: [string, string][] = [['auto', 'Prograde (auto)'], ['short', 'Short way, Type I (< 180°)'], ['long', 'Long way, Type II (> 180°)']];
    if (this.resonantAllowed(i)) ways.push(['resonant', 'Resonant return (same body)']);
    for (const [v, l] of ways) way.append(el('option', { value: v, textContent: l }));
    way.value = leg.resonance ? 'resonant' : leg.type ?? 'auto';
    way.onchange = () => {
      if (way.value === 'resonant') {
        this.legs[i - 1] = { resonance: { m: 1, n: 1 }, crank: 0 };
        this.placeReturn(i);
      } else {
        this.legs[i - 1] = { type: way.value as LegType, revs: leg.resonance ? 0 : leg.revs, branch: leg.branch };
      }
      refresh();
    };
    const legInfo = el('span', { className: 'pl-leg-info', textContent: this.legText(i) });
    const controls: HTMLElement[] = [way];
    if (leg.resonance) {
      const ratio = el('select', { className: 'pl-input', title: `Leg ${i} resonance` });
      for (const r of RATIOS) ratio.append(el('option', { value: r, textContent: r === 'half' ? 'Half a period (far side)' : `${r} (${r.split(':')[0]} body periods, ${r.split(':')[1]} spacecraft rev${r.split(':')[1] === '1' ? '' : 's'})` }));
      ratio.value = ratioOf(leg.resonance);
      ratio.onchange = () => {
        leg.resonance = resonanceOf(ratio.value);
        this.placeReturn(i);
        refresh();
      };
      controls.push(ratio);
      if (leg.resonance === 'half') {
        const side = el('select', { className: 'pl-input', title: `Leg ${i} out of plane side` });
        side.append(el('option', { value: '1', textContent: 'Tilt north (crank set by v∞)' }), el('option', { value: '-1', textContent: 'Tilt south (crank set by v∞)' }));
        side.value = (leg.crank ?? 0) >= 0 ? '1' : '-1';
        side.onchange = () => {
          leg.crank = Number(side.value);
          refresh();
        };
        controls.push(side);
      } else {
        const crank = el('input', { type: 'range', className: 'pl-range pl-crank', min: '-180', max: '180', step: '1', value: String(Math.round(((leg.crank ?? 0) * 180) / Math.PI)), title: `Leg ${i} crank angle` });
        const out = el('span', { className: 'pl-crank-out', textContent: `crank ${crank.value}°` });
        crank.oninput = () => {
          leg.crank = (Number(crank.value) * Math.PI) / 180;
          out.textContent = `crank ${crank.value}°`;
          this.request(false);
        };
        crank.onchange = () => this.request(true);
        controls.push(el('div', { className: 'pl-slider-row pl-crank-row' }, crank, out));
      }
    } else {
      const revs = el('select', { className: 'pl-input', title: `Leg ${i} revolutions` });
      for (let k = 0; k <= MAX_REVS; k++) revs.append(el('option', { value: String(k), textContent: k === 0 ? '0 revolutions' : `${k} full revolution${k > 1 ? 's' : ''}` }));
      revs.value = String(leg.revs ?? 0);
      revs.onchange = () => {
        leg.revs = Number(revs.value);
        refresh();
      };
      controls.push(revs);
      if ((leg.revs ?? 0) > 0) {
        const br = el('select', { className: 'pl-input', title: `Leg ${i} branch` });
        for (const [v, l] of [['best', 'Cheaper branch'], ['left', 'Left branch (longer period)'], ['right', 'Right branch (shorter period)']] as const) br.append(el('option', { value: v, textContent: l }));
        br.value = leg.branch ?? 'best';
        br.onchange = () => {
          leg.branch = br.value as LegSpec['branch'];
          refresh();
        };
        controls.push(br);
      }
    }
    return el('div', { className: 'pl-legrow' }, legInfo, el('div', { className: 'pl-leg-controls' }, ...controls));
  }

  private legText(i: number): string {
    const sameBody = this.stops[i - 1].id === this.stops[i].id;
    return `Leg ${i}: ${nameOf(this.stops[i - 1].id)} → ${nameOf(this.stops[i].id)}, ${Math.round((this.time(i) - this.time(i - 1)) / DAY)} days (${sameBody ? 'one period' : 'Hohmann'} ${Math.round(this.legRef(i) / DAY)} d)`;
  }

  private updateLegInfo(): void {
    this.list.querySelectorAll('.pl-leg-info').forEach((e, k) => {
      e.textContent = this.legText(k + 1);
    });
  }

  private syncBudget(): void {
    this.budgetOut.textContent = `${Number(this.budget.value).toFixed(1)} km/s`;
  }

  /** Colour each date slider's track: green where the chain is within budget (that date moved alone), red elsewhere. */
  private paintTracks(): void {
    const cap = Number(this.budget.value) * 1e3;
    this.sliders.forEach((sl, i) => {
      const row = this.scan?.[i];
      const r = this.scanRanges?.[i];
      if (!row || !r || sl.disabled || r[0] !== Number(sl.min) || r[1] !== Number(sl.max)) {
        sl.style.background = '';
        sl.removeAttribute('data-scan');
        return;
      }
      const stops = row.map((v, k) => `${v <= cap ? '#2f8f55' : '#6b2b2b'} ${((k / (row.length - 1)) * 100).toFixed(1)}%`);
      sl.style.background = `linear-gradient(to right, ${stops.join(', ')})`;
      sl.setAttribute('data-scan', 'true');
    });
  }

  /** Slider [min, max] each scan row covers (the scan is painted only while a slider still has that range). */
  private scanRanges: [number, number][] | null = null;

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
    // Each scan row spans its slider's range: value = min + (max - min) k / steps.
    let best: { i: number; v: number; d: number } | null = null;
    const ranges = this.scanRanges;
    this.scan.forEach((row, i) => {
      const r = ranges?.[i];
      const sl = this.sliders[i];
      if (!r || !sl || sl.disabled) return;
      row.forEach((c, k) => {
        if (!(c <= cap)) return;
        const v = Math.round(r[0] + ((r[1] - r[0]) * k) / SCAN_STEPS);
        const d = Math.abs(v - Number(sl.value));
        if (!best || d < best.d) best = { i, v, d };
      });
    });
    if (!best) {
      this.status.textContent = 'No single slider within its range brings this chain within the budget. Try Search dates, a wider range or another sequence.';
      return;
    }
    const b: { i: number; v: number } = best;
    this.moveStop(b.i, b.i === 0 ? this.depAnchor + b.v * DAY : this.time(b.i - 1) + this.legRef(b.i) + b.v * DAY);
    this.status.textContent = b.i === 0
      ? `Moved the departure (${nameOf(this.stops[0].id)}) to ${dayStr(this.time(0))}; later dates moved with it.`
      : `Set leg ${b.i} (${nameOf(this.stops[b.i - 1].id)} → ${nameOf(this.stops[b.i].id)}) to ${Math.round((this.time(b.i) - this.time(b.i - 1)) / DAY)} days: stop ${b.i + 1} on ${dayStr(this.time(b.i))}.`;
    this.renderStops();
    this.request(true);
  }

  // -- Worker ---------------------------------------------------------------------

  /**
   * A worker job for the current settings. Leg sliders are flight times: the scan sweeps each leg's flight time over
   * its slider's range (later stops following), and a search bounds each leg's flight time the same way. A resonant
   * leg's flight time is pinned to its current one (the worker derives the return).
   */
  private job(scan: boolean, windowDays: number | null = null) {
    const W = Number(this.win.value);
    const n = this.stops.length;
    const tof: [number, number][] = this.legs.map((l, k) => {
      if (l.resonance) {
        const cur = this.time(k + 1) - this.time(k);
        return [cur, cur];
      }
      const ls = this.legSlider(k + 1);
      return [ls.lo, ls.hi];
    });
    return {
      job: {
        seq: this.stops.map((s) => s.id), times: this.stops.map((_, i) => this.time(i)), windowDays, legs: this.legs.map((l) => ({ ...l })),
        scan: scan ? { halfDays: W, steps: SCAN_STEPS, tof } : undefined,
        tofWindows: windowDays !== null ? tof : undefined,
      },
      // Later stops can move by up to every earlier leg's range.
      span: (2 * W * n + (windowDays ?? 0) + 1) * DAY,
    };
  }

  /** Slider ranges a scan job covers (row 0: departure ± W around the evaluated date; rows i: leg i's range). */
  private rangesFor(): [number, number][] {
    const W = Number(this.win.value);
    return this.stops.map((_, i) => {
      if (i === 0) return [-W, W];
      const ls = this.legSlider(i);
      return [ls.min, ls.max];
    });
  }

  /** Evaluate the current settings; coalesced so one job runs at a time and the latest settings win. */
  request(scan: boolean, loud = false): void {
    if (this.searching) return;
    // New settings: the last "Use this chain" report is about the old ones.
    if (!this.using) this.useOut.replaceChildren();
    // While a chain is being flown a chain job would cancel its planner job: hold the request until it ends.
    if (this.busy || this.using) {
      this.pending = { scan: scan || !!this.pending?.scan, loud: loud || !!this.pending?.loud };
      return;
    }
    void this.runNow(scan, loud);
  }

  private async runNow(scan: boolean, loud: boolean): Promise<void> {
    this.busy = true;
    const { job, span } = this.job(scan);
    const ranges = this.rangesFor();
    const anchors = this.stops.map((_, i) => this.time(i));
    try {
      const r = await this.host.runChain(job, span, !loud);
      if (r) {
        const moved = this.stops.some((_, i) => this.time(i) !== anchors[i]);
        if (r.scan && !moved) {
          // The departure row is centred on the date evaluated: re-centre its slider there.
          this.scan = r.scan;
          this.scanRanges = ranges;
          this.depAnchor = anchors[0];
          this.renderStops();
        }
        this.last = r;
        if (!moved) this.syncDerived(r);
        this.render(r);
        this.paintTracks();
      }
    } catch (e) {
      this.result.innerHTML = `<div class="pl-fail">${esc((e as Error).message)}</div>`;
    } finally {
      this.busy = false;
      if (!this.using) {
        const p = this.pending;
        this.pending = null;
        if (p && !this.searching) void this.runNow(p.scan, p.loud);
      }
    }
  }

  /** Resonant returns set their stop's date: show the solved one. */
  private syncDerived(r: ChainMsg): void {
    let any = false;
    this.legs.forEach((l, k) => {
      const t = r.result.times[k + 1];
      if (!l.resonance || !Number.isFinite(t) || t === this.time(k + 1)) return;
      this.moveStop(k + 1, t);
      any = true;
    });
    if (any) {
      // Later stops moved with the solved return: evaluate again (the return date does not change).
      this.renderStops();
      this.request(true);
    }
  }

  private async search(): Promise<void> {
    const W = Number(this.win.value);
    const { job, span } = this.job(true, W);
    const ranges = this.rangesFor();
    this.status.textContent = 'Searching dates…';
    this.searching = true;
    this.pending = null;
    try {
      const r = await this.host.runChain(job, span, false);
      if (!r) return;
      this.stops.forEach((s, i) => {
        s.t = r.times[i];
      });
      this.depAnchor = r.times[0];
      this.scan = r.scan ?? null;
      this.scanRanges = ranges;
      this.last = r;
      this.renderStops();
      this.render(r);
      this.status.textContent = `Search: ${r.evaluations.toLocaleString('en-US')} evaluations, ${r.ms.toFixed(0)} ms. Departure slider re-centred on the found date; leg sliders show the found flight times.`;
    } catch (e) {
      this.result.innerHTML = `<div class="pl-fail">${esc((e as Error).message)}</div>`;
    } finally {
      this.searching = false;
    }
  }

  private async useChain(): Promise<void> {
    const r = this.last;
    if (!r || this.using) return;
    this.using = true;
    this.useBtn.disabled = true;
    try {
      await this.host.useChain({ seq: this.stops.map((s) => s.id), times: r.times, result: r.result, sides: r.sides }, this.useOut, { trims: this.useTrims.checked });
    } catch (e) {
      this.useOut.dataset.state = 'failed';
      this.useOut.innerHTML = `<div class="pl-fail">${esc((e as Error).message)}</div>`;
    } finally {
      this.using = false;
      this.useBtn.disabled = false;
      const p = this.pending;
      this.pending = null;
      if (p && !this.busy && !this.searching) void this.runNow(p.scan, p.loud);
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
      const title = `<div class="pl-card-title">Flyby ${k + 1}: ${esc(nameOf(f.body))}, ${dayStr(f.t)}</div>`;
      if (!Number.isFinite(f.vInfInMag) || !Number.isFinite(f.vInfOutMag)) {
        return `<div class="pl-flyby-card" data-body="${esc(f.body)}" data-verdict="none">${title}<div class="pl-fail">No close-up: a leg next to this flyby has no solution (see the leg table).</div></div>`;
      }
      return `<div class="pl-flyby-card" data-body="${esc(f.body)}" data-verdict="${v}">` + title + flybySvg(f, muOf(f.body), nameOf(f.body)) +
        `<div class="pl-verdict" style="color:${VERDICT_COLOR[v]}">${esc(VERDICT_TEXT[v])}</div>` +
        `<dl class="pl-kv"><dt>Closest approach (altitude)</dt><dd>${esc(alt)}</dd>` +
        `<dt>Lowest safe altitude</dt><dd>${esc(fromSurface(f.minRadius - f.radius, f.body))}</dd>` +
        `<dt>Turn needed</dt><dd>${(f.turnAngle * DEG).toFixed(1)}°</dd>` +
        `<dt>Most turn a free flyby gives at the lowest safe altitude</dt><dd>${(maxTurnAt(f) * DEG).toFixed(1)}°</dd>` +
        `<dt>Speed mismatch (v∞ out − in)</dt><dd>${f.mismatch.toFixed(0)} m/s</dd>` +
        `<dt>Periapsis burn (powered flyby)</dt><dd>${f.periapsisDv.toFixed(0)} m/s</dd>` +
        `</dl>` +
        (res.legs[k + 1]?.resonant ? `<div class="hint pl-card-res">Sends the spacecraft on ${esc(res.legs[k + 1].resonant!.ratio === 'half' ? 'a half-period return' : `a ${res.legs[k + 1].resonant!.ratio} resonant orbit`)}: v∞ turned to pump ${(res.legs[k + 1].resonant!.pump * DEG).toFixed(1)}°, crank ${(res.legs[k + 1].resonant!.crank * DEG).toFixed(0)}°.</div>` : '') +
        `</div>`;
    }).join('');
    // Unchanged drawing (a scan or budget re-render of the same dates): keep the nodes, so the page does not
    // swap out what a reader (or a test) is looking at.
    const html = `<div class="pl-map-wrap">${map}</div>${cards ? `<div class="pl-cards">${cards}</div>` : ''}`;
    if (html !== this.visualHtml) {
      this.visual.innerHTML = html;
      this.visualHtml = html;
    }
    this.result.innerHTML = chainTable(seq, r.times, res, r.ms, r.evaluations, cap);
    const sides: ChainSide[] = res.flybys.map((f, i) => ({ body: f.body, next: res.flybys[i + 1]?.body ?? seq[seq.length - 1], theta: r.sides[i] }));
    this.host.setChainSides(sides);
    this.useBox.style.display = res.ok ? '' : 'none';
    if (sides.length) this.result.append(el('div', { className: 'hint', textContent: `Pass sides toward the next body (Refine and Target flyby offer them under Pass): ${sides.map((s) => `${nameOf(s.body)} ${s.theta.toFixed(1)}°`).join(', ')}.` }));
  }
}

function maxTurnAt(f: ChainResult['flybys'][number]): number {
  const mu = muOf(f.body);
  return 2 * Math.asin(1 / (1 + (f.minRadius * f.vInfInMag * f.vInfInMag) / mu));
}

/** The leg table's Transfer cell: angle and type, revolutions and branch, or the resonance's numbers. */
function legKind(l: ChainResult['legs'][number]): string {
  if (l.note) return `<b class="bad">${esc(l.note)}</b>`;
  const res = l.resonant;
  if (res) {
    const what = res.ratio === 'half' ? 'Half-period return (π, far side)' : `${esc(res.ratio)} resonant return (${l.revs} rev${l.revs === 1 ? '' : 's'}, 2π)`;
    return `${what}<br><small>v∞ ${(res.vInf / 1e3).toFixed(2)} km/s held, pump ${(res.pump * DEG).toFixed(1)}°, crank ${(res.crank * DEG).toFixed(0)}°, spacecraft period ${(res.scPeriod / DAY).toFixed(1)} d (body ${(res.bodyPeriod / DAY).toFixed(1)} d); misses the body by ${Math.round(res.returnError / 1e3).toLocaleString('en-US')} km at the return (its real orbit is not a fixed ellipse)</small>`;
  }
  if (!Number.isFinite(l.transferAngle)) return '—';
  const revs = l.revs > 0 ? `${l.revs} rev${l.revs > 1 ? 's' : ''} + ` : '';
  const branch = l.revs > 0 ? `, ${l.branch} branch` : '';
  return `${revs}${(l.transferAngle * DEG).toFixed(0)}° (${l.transferAngle < Math.PI ? 'Type I' : 'Type II'}${l.retrograde ? ', retrograde' : ''}${branch})`;
}

function chainTable(seq: string[], times: number[], r: ChainResult, ms: number, evals: number, cap: number): string {
  const kms = (v: number) => (Number.isFinite(v) ? `${(v / 1e3).toFixed(2)} km/s` : '—');
  const within = r.totalDv <= cap;
  const legRows = r.legs.map((l, i) => `<tr data-leg="${i + 1}"><td>Leg ${i + 1}</td><td>${esc(nameOf(l.from))} → ${esc(nameOf(l.to))}</td><td>${dayStr(l.t0)} → ${dayStr(l.t1)}</td><td>${Math.round((l.t1 - l.t0) / DAY)} d</td><td>${legKind(l)}</td></tr>`).join('');
  const burns = [`<tr><td>Departure burn from a 200 km parking orbit at ${esc(nameOf(seq[0]))}</td><td>${kms(r.departureDv)}</td></tr>`,
    ...r.flybys.map((f) => `<tr><td>Periapsis burn at ${esc(nameOf(f.body))}</td><td>${kms(Math.abs(f.mismatch))}</td></tr>`),
    `<tr><td>Arrival at ${esc(nameOf(seq[seq.length - 1]))} (flyby, no capture)</td><td>${kms(r.arrivalDv)}</td></tr>`,
    `<tr class="pl-total"><td><b>Total</b> (budget ${(cap / 1e3).toFixed(1)} km/s)</td><td><b class="${within ? '' : 'bad'}">${kms(r.totalDv)}</b> ${within ? 'within budget' : 'over budget'}</td></tr>`].join('');
  const rows = r.flybys.map((f) => {
    const flag = f.poweredBelowSurface ? '<b class="bad">below the surface</b>' : f.poweredBelowMin ? '<b class="warnc">below the minimum altitude</b>' : 'ok';
    return `<tr><td>${esc(nameOf(f.body))}<br><small>${dayStr(f.t)}</small></td><td>${(f.vInfInMag / 1e3).toFixed(2)} / ${(f.vInfOutMag / 1e3).toFixed(2)} km/s</td><td>${f.mismatch.toFixed(0)} m/s</td><td>${(f.turnAngle * DEG).toFixed(1)}°</td><td>${Number.isFinite(f.rpPowered) ? esc(fromCenter(f.rpPowered, f.body)) : '—'}<br><small>ballistic ${Number.isFinite(f.rpBallistic) ? esc(fromCenter(f.rpBallistic, f.body)) : '—'}</small></td><td>${flag}</td></tr>`;
  }).join('');
  return `<div class="${r.ok ? 'pl-ok' : 'pl-fail'}">${seq.map(nameOf).map(esc).join(' → ')}: departure C3 ${(r.c3 / 1e6).toFixed(2)} km²/s², arrival v∞ ${kms(r.arrivalVInf)}, Δv estimate ${kms(r.totalDv)}. ${evals > 1 ? `${evals.toLocaleString('en-US')} evaluations, ` : ''}${ms.toFixed(0)} ms.</div>` +
    `<table class="pl-table pl-legs"><tr><th>Leg</th><th>Route</th><th>Dates</th><th>Flight time</th><th>Transfer</th></tr>${legRows}</table>` +
    `<table class="pl-table pl-burns"><tr><th>Burn</th><th>Δv</th></tr>${burns}</table>` +
    (rows ? `<table class="pl-table"><tr><th>Flyby</th><th>v∞ in / out</th><th>Mismatch</th><th>Turn</th><th>Required periapsis</th><th>Check</th></tr>${rows}</table>` : '<div class="hint">No intermediate flybys (a direct leg).</div>') +
    `<div class="hint">Dates: ${times.map(dayStr).join(', ')}. Mismatch: |v∞ out| − |v∞ in|, which a ballistic flyby cannot provide (powered-flyby periapsis burn in the Δv estimate). Required periapsis from the powered-flyby model; minimum altitudes are the top of the atmosphere.</div>`;
}
