/**
 * The Flyby chain tab's numbers: what the departure and arrival take, and a table each of the legs, the burns and the
 * flybys. In a wide window they are beside the pinned map, always in view, so they are filled from the same chain on
 * the same frame as the map (chain-editor.ts drawings), and nothing in them moves while a dot is dragged: the columns
 * have room for the usual numbers, and only what changed is written.
 */
import { el, esc } from './dom';
import { writer } from './chain-views';
import { keptFold } from './folds';
import { flybyDv, fmtDv, fmtFlybyChange, fmtFlybyDv } from './numfmt';
import { BODY_DATA } from './physics';
import { parkingAltitude, turnSide, type ChainResult } from './planning-layer';
import { systemView, type SystemView } from './system-view';
import { DAY } from './time';
import { fromCenter } from './units';

const DEG = 180 / Math.PI;
const kms = (v: number) => (Number.isFinite(v) ? `${(v / 1e3).toFixed(2)} km/s` : '—');

/** A table's opening: its columns' names, and how wide each is with its gap, in characters, if there is room. */
const head = (cols: readonly (readonly [string, number])[]) =>
  `<colgroup>${cols.map(([, ch]) => `<col style="width:${ch}ch">`).join('')}</colgroup><tr>${cols.map(([name]) => `<th>${name}</th>`).join('')}</tr>`;
const LEGS = head([['Leg', 7], ['Route', 19], ['Dates', 25], ['Flight time', 13], ['Transfer', 16]]);
// (Its longest texts with the gap of 10 px, about 1.6 characters: a column that grows moves the table during a drag.)
const BURNS = [['Burn', 32], ['Δv', 12], ['v∞', 21]] as const;
const DIRECT = head(BURNS);
const CHAIN = head([...BURNS, ['v∞ change', 11]]);
/** The flybys' columns; `center`: what the chain goes around, by name. */
const flybyHead = (center: string) => {
  const speed = `Speed vs ${center}`;
  return head([['Flyby', 12], ['Turn', 8], ['Periapsis', 15], ['Ballistic', 15], ['Side', 8], [esc(speed), Math.max(speed.length, 11) + 2], ['Check', 14]]);
};

const notes = ({ noun, about, system }: SystemView) => [
  'Departure is from a circular parking orbit at 200 km altitude, or at the lowest safe altitude where that is higher. The arrival is a flyby and costs nothing, unless the last stop is set to capture: then it is the burn at the periapsis of the orbit chosen there.',
  `v∞: the speed relative to the ${noun}, far from it: leaving at the departure, in → out at a flyby, arriving at the last stop.`,
  `v∞ change: v∞ out − v∞ in, the speed the flyby must add (+) or take away (−), which it cannot do without a burn. Periapsis burn: the burn at the closest approach that makes this change, and what the flyby costs. It is never the larger of the two: deep in the ${noun}'s gravity the same burn changes v∞ by more (the Oberth effect).`,
  'Total: the burns listed. The plots, the search and the budget use it. A flyby that is too low is counted with the burn it would take at the minimum altitude.',
  'Turn: how far the flyby must bend the path.',
  'Periapsis: the closest approach required, from the powered-flyby model. Ballistic: the one that gives the same turn without a burn. Too low: below the lowest safe altitude, which is clear of the ground and of any atmosphere.',
  `Speed vs ${system.center.name}: how much faster (+) or slower (−) the ship leaves the flyby than it came, relative to ${about}. A flyby can change this a lot while v∞ stays the same. With a periapsis burn, the burn's effect is included.`,
  'Pass sides toward the next body are under Side; Refine, and “Aim for a flyby…” in the Burns window, offer them under Pass.',
  'A resonant return misses the body by a little: its real orbit is not a fixed ellipse.',
];

/** v∞ before and after a flyby. */
const inOut = (a: number, b: number) => (Number.isFinite(a) || Number.isFinite(b) ? `${speed(a)} → ${speed(b)} km/s` : '—');

/**
 * The burns with the v∞ at each stop, and what they add up to: `totalDv`, which the plots, the search and the budget
 * (`cap`, m/s) go by too. It is added up from the burns as they are shown, so that rounding does not make the column
 * look wrong. `into`: the orbit captured into at the last stop, in words, or null (on a line of its own: an ellipse is too long beside the name). `from`: the altitude of the orbit it leaves, m. A flyby has two numbers: the burn at its periapsis, which is its cost, and the change of v∞ this makes.
 */
export function burnsTable(r: Pick<ChainResult, 'c3' | 'departureDv' | 'arrivalVInf' | 'arrivalDv' | 'totalDv' | 'flybys'>, names: readonly string[], cap: number, into: string | null = null, from = 200e3): string {
  const over = r.totalDv <= cap ? '' : 'bad';
  const ends = [`Depart ${esc(names[0])} (${Math.round(from / 1e3).toLocaleString('en-US')} km alt)`, `${into ? 'Capture' : 'Arrive'} at ${esc(names[names.length - 1])}${into ? ` <br>(${esc(into)})` : ' (no capture)'}`];
  const [leaves, arrives] = [kms(Math.sqrt(r.c3)), kms(r.arrivalVInf)];
  if (!r.flybys.length) {
    return DIRECT + row(ends[0], fmtDv(r.departureDv), leaves) + row(ends[1], fmtDv(r.arrivalDv), arrives) +
      `<tr class="pl-total"><td><b>Total</b></td><td><b class="${over}">${fmtDv(r.totalDv)}</b></td><td></td></tr>`;
  }
  const sum = r.flybys.reduce((s, f) => s + flybyDv(f.periapsisDv), Math.round(r.departureDv) + Math.round(r.arrivalDv));
  return CHAIN + row(ends[0], fmtDv(r.departureDv), leaves, '') +
    r.flybys.map((f, i) => row(`Periapsis burn at ${esc(names[i + 1])}`, fmtFlybyDv(f.periapsisDv), inOut(f.vInfInMag, f.vInfOutMag), fmtFlybyChange(f.mismatch))).join('') +
    row(ends[1], fmtDv(r.arrivalDv), arrives, '') +
    `<tr class="pl-total"><td><b>Total</b></td><td><b class="${over}">${fmtDv(sum)}</b></td><td></td><td></td></tr>`;
}

/** Speed gained (+) or lost (−) at flyby `i`, relative to what the chain goes around, m/s: from the end of the leg that arrives to the start of the one that leaves. */
export function speedGain(r: Pick<ChainResult, 'legs'>, i: number): number {
  return Math.hypot(...r.legs[i + 1].v1) - Math.hypot(...r.legs[i].v2);
}

/** What each flyby must do, and what it does to the speed about the center. */
export function flybysTable(r: Pick<ChainResult, 'legs' | 'flybys'>, names: readonly string[], view: Pick<SystemView, 'system' | 'far'>): string {
  if (!r.flybys.length) return '<tr><td>No intermediate flybys (a direct leg).</td></tr>';
  return flybyHead(view.system.center.name) + r.flybys.map((f, i) => {
    const flag = f.poweredBelowSurface ? '<b class="bad">below surface</b>' : f.poweredBelowMin ? '<b class="warnc">too low</b>' : 'ok';
    const far = view.far(f.body);
    return row(`${i + 2}. ${esc(names[i + 1])}`, angle(f.turnAngle * DEG), periapsis(f.rpPowered, f.body, far), periapsis(f.rpBallistic, f.body, far),
      angle(turnSide(f.vInfIn, f.vInfOut)), fmtFlybyChange(speedGain(r, i)), flag);
  }).join('');
}

export class ChainResults {
  private readonly error = el('div', { className: 'pl-fail', hidden: true });
  private readonly sum = el('div', { className: 'pl-ok pl-ends', textContent: 'Loading planet positions…' });
  private readonly legs = el('table', { className: 'pl-table pl-legs' });
  private readonly burns = el('table', { className: 'pl-table pl-burns' });
  private readonly flybys = el('table', { className: 'pl-table pl-flybys' });
  readonly root: HTMLElement;
  private readonly write = [this.sum, this.legs, this.burns, this.flybys].map(writer);

  constructor(private readonly view: SystemView = systemView()) {
    const body = el('div', { className: 'pl-result-body' }, this.sum, this.legs, this.burns, this.flybys,
      keptFold('chain-notes', 'What these numbers mean', false, ...notes(view).map((textContent) => el('div', { className: 'hint', textContent }))));
    this.root = el('div', { className: 'pl-result pl-chain-result', role: 'region', ariaLabel: 'The chain in numbers' }, this.error, body);
  }

  /** The chain `r` through the bodies `names`, against a budget (m/s), with a capture `into` an orbit. Null: not known for these dates, and the numbers there are earlier ones. */
  update(r: ChainResult | null, names: readonly string[], cap: number, into: string | null = null): void {
    this.root.classList.toggle('waiting', !r);
    if (!r) return;
    this.sum.classList.toggle('pl-ok', r.ok);
    this.sum.classList.toggle('pl-fail', !r.ok);
    [
      `${r.ok ? '' : 'No transfer for these dates. '}Departure C3 ${Number.isFinite(r.c3) ? `${(r.c3 / 1e6).toFixed(2)} km²/s²` : '—'}, arrival v∞ ${kms(r.arrivalVInf)}`,
      LEGS + r.legs.map((l, i) => `<tr data-leg="${i + 1}"><td>Leg ${i + 1}</td><td>${esc(names[i])} → ${esc(names[i + 1])}</td><td>${this.view.date(l.t0)} → ${this.view.date(l.t1)}</td><td>${this.view.short(l.t1 - l.t0)}</td><td>${legKind(l)}</td></tr>${returnNumbers(l)}`).join(''),
      burnsTable(r, names, cap, into, parkingAltitude(BODY_DATA.find((b) => b.id === r.legs[0].from)!)),
      flybysTable(r, names, this.view),
    ].forEach((html, k) => this.write[k](html));
  }

  /** Why the planner could not work the chain out; '' once it did. */
  fail(why: string): void {
    this.error.textContent = why;
    this.error.hidden = why === '';
  }
}

const row = (...cells: string[]) => `<tr>${cells.map((c) => `<td>${c}</td>`).join('')}</tr>`;
const speed = (v: number) => (Number.isFinite(v) ? (v / 1e3).toFixed(2) : '—');
const angle = (deg: number) => (Number.isFinite(deg) ? `${deg.toFixed(1)}°` : '—');
const periapsis = (r: number, body: string, far: number) => (!Number.isFinite(r) ? '—' : r >= far ? 'very far out' : esc(fromCenter(r, body)));

/** The leg table's Transfer cell: angle and type, revolutions and branch, or the resonance's numbers. */
function legKind(l: ChainResult['legs'][number]): string {
  if (l.note) return `<b class="bad">${esc(l.note)}</b>`;
  const res = l.resonant;
  if (res) {
    const what = res.ratio === 'half' ? 'Half-period return (π, far side)' : `${esc(res.ratio)} resonant return (${l.revs} rev${l.revs === 1 ? '' : 's'}, 2π)`;
    return what;
  }
  if (!Number.isFinite(l.transferAngle)) return '—';
  const revs = l.revs > 0 ? `${l.revs} rev${l.revs > 1 ? 's' : ''} + ` : '';
  const branch = l.revs > 0 ? `, ${l.branch} branch` : '';
  return `${revs}${(l.transferAngle * DEG).toFixed(0)}° (${l.transferAngle < Math.PI ? 'Type I' : 'Type II'}${l.retrograde ? ', retrograde' : ''}${branch})`;
}

/** What a resonant return holds and misses by, in a row of its own: too long for a column. */
function returnNumbers(l: ChainResult['legs'][number]): string {
  const res = l.resonant;
  return l.note || !res ? '' : `<tr class="pl-return"><td colspan="5"><small>v∞ ${(res.vInf / 1e3).toFixed(2)} km/s held, pump ${(res.pump * DEG).toFixed(1)}°, crank ${(res.crank * DEG).toFixed(0)}°, spacecraft period ${(res.scPeriod / DAY).toFixed(1)} d (body ${(res.bodyPeriod / DAY).toFixed(1)} d); misses the body by ${Math.round(res.returnError / 1e3).toLocaleString('en-US')} km at the return</small></td></tr>`;
}
