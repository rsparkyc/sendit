/**
 * A tour of moons built by hand (moon-editor.ts, #310): the passes that can come next, one under the other with the least that
 * is still to spend first; what is left of a tour when a pass is taken out or chosen again; and in words why a wish was not kept.
 */
import { el, esc } from './dom';
import { bodyColor } from './flyby-view';
import type { MoonAsk, MoonChoice, MoonGoalAsked, MoonNext, MoonRefusal, MoonStop, MoonTour } from './moon-types';
import { likelyOf, nameOf, searchedFor } from './moon-view';
import { EACH, wear } from './planning-layer';
import { fmtDv } from './numfmt';
import { DAY } from './time';
import { fmtDay } from './timefmt';
import { fromSurface } from './units';

/** A tour up to its stop k, how that one is left still open; null: before the first pass (0 is the capture, which goes with it). */
export function cutTour(t: MoonTour, k: number): MoonTour | null {
  if (k < 1) return null;
  if (k >= t.stops.length) return t;
  const c = t.capture;
  const legs = c.tour.legs.slice(0, k - 1);
  const spent = legs.reduce((q, l) => q + Math.abs(l.burn), 0);
  const end = legs.at(-1)?.t1 ?? c.start.at.t;
  const corrections = legs.reduce((q, l) => q + wear(EACH, l.t1 - l.t0), 0);
  const capture = { ...c, corrections, dv: c.start.dv + spent, time: end - c.t, f: 0, fixed: k, tour: { legs, goalDv: 0, dv: spent, time: end - c.start.at.t, last: null } };
  const stops = t.stops.slice(0, k + 1).map((z, i): MoonStop => ({
    ...z, chosen: i > 0, ...(i === k ? { kind: 'pass', altitude: NaN, after: null, pass: null, burns: z.burns.filter((b) => b.kind !== 'goal') } : {}),
  }));
  // (As much more in flight, in proportion, as the whole of it.)
  const { losses } = t;
  const all = searchedFor({ dv: capture.dv, corrections, losses });
  const more = likelyOf(t).map((q) => (q / searchedFor(t)) * all) as [number, number];
  return { stops, corrections, losses, likely: more, dv: capture.dv, days: capture.time / DAY, capture };
}

/** The passes of a tour as wishes: the same moons at about the same times. */
export const wishesOf = (stops: readonly MoonStop[]): MoonChoice[] => stops.slice(1).filter((z) => z.kind !== 'capture' && z.vInf !== null).map((z) => ({ moon: z.body, t: z.t }));
/** Those without pass k: the ones after it, whose times hung on it, only as moons to go to in that order. */
export const without = (stops: readonly MoonStop[], k: number): MoonChoice[] => wishesOf(stops).flatMap((c, i) => (i + 1 === k ? [] : i + 1 < k ? [c] : [{ moon: c.moon }]));

/** Why a wish was not kept. */
export function refusalText(r: MoonRefusal, moon: string): string {
  const name = nameOf(moon);
  switch (r.why) {
    case 'no-moon': return `${name} is too small to be of use.`;
    case 'out-of-reach': return `${name} cannot be met from the pass before: the tour ends there.`;
    case 'time': return `${name} is not met before the longest time is over: the tour ends before it.`;
    case 'date': return `Not then: the nearest pass is on ${r.nearest === undefined ? 'another day' : fmtDay(r.nearest)}.`;
    case 'altitude': return r.highest === undefined ? 'It has to be lower than that.' : `It has to be lower: ${fromSurface(r.highest, moon)} at the most.`;
    case 'resonance': return 'There is no return after that many turns: another was taken.';
  }
}

/** The longest time to go on with when the passes picked leave too little of it, days: as much again as they take, and a half more, to the hundred. */
export const moreTime = (longest: number, picked: number): number => Math.ceil(Math.max(longest + picked, 1.5 * longest) / 100) * 100;

/** What goes with everything found: the arrival as the flight has it, without the wishes of one search. */
export function plainAsk(a: MoonAsk, goal: MoonGoalAsked, longest: number): MoonAsk {
  const { stops: _s, only: _o, ...rest } = a;
  void [_s, _o];
  return { ...rest, goal, longest };
}

const days = (d: number) => (d < 10 ? d.toFixed(1) : Math.round(d).toLocaleString('en-US'));

export class OptionList {
  readonly root = el('div', { className: 'pl-next', role: 'list' });
  private shown: readonly MoonNext[] = [];
  private rows: HTMLButtonElement[] = [];

  constructor(private readonly aim: (i: number) => void, private readonly pick: (i: number) => void) {}

  /** `aimed`: the one whose picture shows. */
  show(options: readonly MoonNext[], aimed: number, busy: boolean, first: boolean): void {
    if (options !== this.shown || this.root.dataset.first !== String(first)) {
      this.shown = options;
      this.root.dataset.first = String(first);
      this.rows = options.map((o, i) => {
        const b = el('button', { type: 'button', className: `pl-next-row${o.deadEnd ? ' dead' : ''}`, title: `${nameOf(o.body)} on ${fmtDay(o.t)}${o.deadEnd ? ': no pass can follow this one' : ''}`,
          innerHTML: `<span class="pl-next-moon" style="background:${bodyColor(o.body)}"></span><span>${esc(nameOf(o.body))}</span><span>${fmtDay(o.t)}</span><span>${days(o.days)} d${o.resonance ? ` <small>${o.resonance.m}:${o.resonance.n}</small>` : ''}</span><span>${Math.round(o.altitude / 1e3).toLocaleString('en-US')}</span><span>${o.dv >= 0.05 ? o.dv.toFixed(1) : '·'}</span><span>${o.deadEnd ? 'dead end' : o.rest === null ? 'goal too far' : Math.round(o.dv + o.rest).toLocaleString('en-US')}</span>` });
        b.onpointerenter = b.onfocus = () => this.aim(i);
        b.onclick = () => this.pick(i);
        return b;
      });
      this.root.replaceChildren(
        el('div', { className: 'pl-next-row head', innerHTML: `<span></span><span>Next</span><span>Date</span><span>After</span><span title="How high ${first ? 'the capture is made' : 'the pass before has to be'} for it">${first ? 'Capture' : 'Pass before'}, km</span><span>Burn, m/s</span><span title="From here to the goal at the least, with the time and the passes at what they count for">Still to spend, m/s</span>` }),
        ...this.rows.map((b) => el('div', { role: 'listitem' }, b)));
      this.root.scrollTop = 0;
    }
    this.rows.forEach((b, i) => { b.classList.toggle('aimed', i === aimed); b.disabled = busy; });
  }

  /** Have row i in view (pointed at on the map). Not while the enlarged map hides the list: what holds both would scroll, and the map move under the pointer. */
  reveal(i: number): void {
    if (this.root.checkVisibility({ visibilityProperty: true })) this.rows[i]?.scrollIntoView({ block: 'nearest' });
  }
}

/** What an option is, in a line or two under its picture. */
export function optionText(o: MoonNext, size: (a: { periapsis: number; apoapsis: number }) => string): string[] {
  const last = o.tour.stops.at(-2);
  const lines = [`Next: ${nameOf(o.body)} on ${fmtDay(o.t)}, v∞ ${(o.vInf / 1e3).toFixed(2)} km/s`];
  if (last?.pass) lines.push(`${nameOf(last.body)} is then passed at ${fromSurface(o.altitude, last.body)}, ${last.pass.side === 'ahead' ? 'ahead of it' : 'behind it'}`);
  else if (last) lines.push(`Capture at ${fromSurface(o.altitude, last.body)}, ${fmtDv(o.dv)}`);
  lines.push(o.deadEnd ? 'Dead end: no pass can follow this one' : `It can lead to ${size(o.smallest)}, up to ${size(o.largest)}`);
  return lines;
}
