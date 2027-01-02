/**
 * The Flyby chain tab's drawings, kept up to date on every animation frame while a dot is dragged: the top-down map
 * pinned over the tab, and the close-up of each flyby, shown in the rows of both legs that meet there. They are given
 * the chain as the page works it out (chain-editor.ts frame); the pictures themselves are flyby-view.ts's. The page is
 * only touched where something changed.
 */
import { button, el, esc, note, valueRowHtml } from './dom';
import { NOT_ONE_ARC } from './flight-chain';
import { chainExtent, chainScene, chainSvg, flybySvg, maxTurn, motionOf, passExtent, passFrame, solved, verdict, VERDICT_COLOR, VERDICT_TEXT, type ChainPicture, type SceneMemo } from './flyby-view';
import { keptFold } from './folds';
import { fmtFlybyChange, fmtFlybyDv } from './numfmt';
import { foldNote } from './planner-widgets';
import type { ChainResult, FlybyReport } from './planning-layer';
import { resizedView, sameView, type PlotLimits, type PlotView } from './plot-zoom';
import { PlotAxes } from './porkchop-plot';
import { fmtDay } from './timefmt';
import { fromSurface } from './units';

const DEG = 180 / Math.PI;
/** A flyby farther out than this does not turn at all: its distance says nothing, m. */
export const FAR = 1e11;

/** How the drawings write a date, from where a pass is called very far out, m, and what is flown past and around what (system-view.ts). */
export interface PassWords { date(t: number): string; far(id: string): number; noun: string; system: { center: { name: string } } }
const WORDS: PassWords = { date: fmtDay, far: () => FAR, noun: 'planet', system: { center: { name: 'Sun' } } };

/** Sets an element's HTML when it is not that already. */
export function writer(e: HTMLElement): (html: string) => void {
  let was = '';
  return (html) => {
    if (html !== was) e.innerHTML = was = html;
  };
}

/** Same for an element that holds one drawing: the <svg> itself stays, and only what is in it is replaced. */
export function drawer(e: HTMLElement): (svg: string) => void {
  let was = '', tag = '';
  return (svg) => {
    if (svg === was) return;
    was = svg;
    const at = svg.indexOf('>') + 1;
    const root = e.firstElementChild;
    if (!root) e.innerHTML = svg;
    else {
      if (svg.slice(0, at) !== tag) for (const [, name, value] of svg.slice(0, at).matchAll(/([\w-]+)="([^"]*)"/g)) if (name !== 'xmlns') root.setAttribute(name, value);
      root.innerHTML = svg.slice(at, svg.lastIndexOf('<'));
    }
    tag = svg.slice(0, at);
  };
}

/** How many times closer than the whole map it can be zoomed: from Pluto's orbit to the Earth's. */
const CLOSEST = 60;

/**
 * The top-down map of the whole chain, as big as the page lets it be. Its buttons are over the top right corner of the picture, which an orbit
 * leaves empty; enlarged they have a line of their own with the tabs, as the Tisserand Graph's (planner.css).
 */
export class ChainMap {
  private readonly pic = el('div', { className: 'pl-map-pic' });
  private readonly note = note('hint', '', 'pl-map-note', { role: 'status' });
  readonly root: HTMLElement;
  private readonly write = drawer(this.pic);
  private readonly memo: SceneMemo = new Map();
  private last: { p: ChainPicture; active: number } | null = null;
  /** Bodies the scale is for, and the scale: it moves in steps, so a drag does not make the map breathe. */
  private scale: { of: string; ext: number } | null = null;
  private size = { w: 0, h: 0 };
  /** The last size it had while it was shown: the axes are for that. */
  private had: { w: number; h: number } | null = null;
  private readonly big: ReturnType<typeof enlarger>;
  private readonly head: HTMLElement;
  /** What the buttons cover of the picture, px: while there is nothing to take back, and zoomed. */
  private covers = { usual: 0, zoomed: 0, h: 0 };
  /** The box being drawn. */
  private readonly box = el('div', { className: 'pl-zoom-box', hidden: true });
  /** Zoomed and moved as the plots are, m in the plane looked down on. */
  readonly axes: PlotAxes;
  /** The bodies the axes are for, and the whole map. */
  private home = '';
  private whole: PlotView = { x: [-1, 1], y: [-1, 1] };

  /** `enlarge`: it is to be as large as the tab, or no longer. */
  constructor(enlarge: (on: boolean) => void) {
    this.root = el('div', { className: 'pl-map' });
    this.big = enlarger(enlarge);
    this.axes = new PlotAxes(this.root, this.pic, {
      signs: true,
      area: () => ({ x: 0, y: 0, ...this.size }),
      limits: () => this.axesLimits(),
      shape: ({ x, y }) => {
        const { w, h } = this.size;
        const k = Math.max((x[1] - x[0]) / w, (y[1] - y[0]) / h) / 2;
        const [cx, cy] = [(x[0] + x[1]) / 2, (y[0] + y[1]) / 2];
        return { x: [cx - k * w, cx + k * w], y: [cy - k * h, cy + k * h] };
      },
      draw: () => this.draw(),
    });
    const { box } = this;
    this.head = el('div', { className: 'pl-where-head pl-map-head' }, this.axes.buttons, el('div', { className: 'pl-plot-zoom' }, this.big.btn));
    this.root.append(this.head, el('div', { className: 'pl-map-plot' }, this.pic, box, this.note, this.axes.hintBox));
    new ResizeObserver(([e]) => this.sized(Math.round(e.contentRect.width), Math.round(e.contentRect.height))).observe(this.pic);
  }

  /** Another size: zoomed, it shows the same place as closely (resizedView), and so do the steps back. */
  private sized(w: number, h: number): void {
    this.size = { w, h };
    // (0: another view is shown.)
    if (w === 0 || h === 0) return;
    this.big.sign(w < 320);
    const { head, big: { btn }, had, whole } = this;
    const over = !this.big.on;
    this.covers = { usual: over ? btn.offsetWidth + 8 : 0, zoomed: over ? head.offsetWidth - this.axes.buttons.offsetLeft + 4 : 0, h: over ? head.offsetHeight : 0 };
    this.had = this.size;
    if (had && this.scale && (had.w !== w || had.h !== h)) {
      this.whole = this.wholeAt(this.scale.ext);
      const limits = this.axesLimits();
      this.axes.refit((v) => (sameView(v, whole) ? this.whole : resizedView(v, had, this.size, limits)));
    }
    this.draw();
  }

  private wholeAt(ext: number): PlotView {
    const { w, h } = this.size;
    const k = ext / Math.min(w, h);
    return { x: [-k * w, k * w], y: [-k * h, k * h] };
  }

  private axesLimits(): PlotLimits {
    const axis = ([lo, hi]: PlotView['x']) => ({ lo, hi, min: (hi - lo) / CLOSEST, max: hi - lo });
    return { x: axis(this.whole.x), y: axis(this.whole.y) };
  }

  /** The chain at the dates shown; null: not known (`why`), and what is drawn is an earlier one. */
  update(p: ChainPicture | null, active: number, why: string): void {
    this.root.classList.toggle('waiting', !p);
    if (this.note.textContent !== (p ? '' : why)) this.note.textContent = p ? '' : why;
    if (!p) return;
    this.last = { p, active };
    this.draw();
  }

  private draw(): void {
    const { w, h } = this.size;
    if (!this.last || w === 0 || h === 0) return;
    const { p, active } = this.last;
    const scene = chainScene(p, this.memo);
    const of = p.seq.join();
    const ext = chainExtent(scene, this.scale?.of === of && active >= 0 ? this.scale.ext : null);
    this.scale = { of, ext };
    this.whole = this.wholeAt(ext);
    // (Zoomed it stays where it is while dates change.)
    if (!this.axes.zoomed || of !== this.home) {
      this.home = of;
      const { goal } = this.axes;
      if (!goal || !sameView(goal, this.whole) || this.axes.zoomed) this.axes.setHome(this.whole);
    }
    const { view, box, zoomed } = this.axes;
    const corner = { w: zoomed ? this.covers.zoomed : this.covers.usual, h: this.covers.h };
    this.write(chainSvg(p, { w, h, ext, active, corner, ...(view && !sameView(view, this.whole) ? { view } : {}) }, scene));
    this.box.hidden = !box;
    if (box) Object.assign(this.box.style, { left: `${box.x}px`, top: `${box.y}px`, width: `${box.w}px`, height: `${box.h}px` });
  }
}

/**
 * Text that changes during a drag, with room for the longest there can be: for each line all the texts it can hold are
 * laid out unseen, in the same place (planner.css .pl-room). So the height stays the same at any width and in any font.
 */
export const roomy = (lines: string[][], html: string, className = '') =>
  `<div class="pl-room${className && ` ${className}`}"><div>${lines.map((texts) => `<div>${texts.map((t) => `<i data-room="${esc(t)}"></i>`).join('')}</div>`).join('')}</div><div>${html}</div></div>`;
/** The longest a flyby's lines get. (All as bold as the verdict.) */
const PASS_ROOM = [
  Object.entries(VERDICT_TEXT).map(([v, t]) => (v === 'powered' ? `${t} of 88,888 m/s` : t)),
  ['Passes at −88,888,888 km radius'],
  ['v∞ 888.88 in, 888.88 km/s out'],
];

/** What a (solved) flyby takes, in words under its picture and as the rows of its numbers fold. `tilt`: how far the body's motion is out of the picture's plane, rad. The table of the burns has the same names and figures (chain-results.ts). */
export function passText(f: FlybyReport, mu: number, far = FAR, tilt = NaN, noun = WORDS.noun): { text: string; numbers: string; note: string } {
  const v = verdict(f);
  const burn = fmtFlybyDv(f.periapsisDv);
  const alt = f.rpPowered >= far ? 'very far out' : Number.isFinite(f.rpPowered) ? fromSurface(f.rpPowered - f.radius, f.body) : '—';
  const passes = f.rpPowered >= far ? 'Passes very far out' : `Passes at ${alt}`;
  const turn = `${(f.turnAngle * DEG).toFixed(1)}°`;
  const most = `${(maxTurn(f.vInfInMag, mu, f.minRadius) * DEG).toFixed(1)}°`;
  const row = (what: string, value: string) => valueRowHtml(what, esc(value));
  return {
    text: roomy(PASS_ROOM, `<div class="pl-verdict" style="color:${VERDICT_COLOR[v]}">${esc(VERDICT_TEXT[v])}${v === 'powered' ? ` of ${burn}` : ''}</div>` +
      `<div>${esc(passes)}</div>` +
      `<div>v∞ ${(f.vInfInMag / 1e3).toFixed(2)} in, ${(f.vInfOutMag / 1e3).toFixed(2)} km/s out</div>`),
    numbers: row('Closest approach (altitude)', alt) +
      row('Lowest safe altitude', fromSurface(f.minRadius - f.radius, f.body)) +
      row('Turn needed', turn) +
      row('Most turn a free flyby gives at the lowest safe altitude', most) +
      row(`Angle between the picture and the ${noun}’s motion`, Number.isFinite(tilt) ? `${(tilt * DEG).toFixed(1)}°` : '—') +
      row('v∞ change (out − in)', fmtFlybyChange(f.mismatch)) +
      // (flyby.ts flybyBurn. The label is the same for every flyby: one that grew would move the rows under it.)
      row('Periapsis burn that makes it (at the lowest safe altitude if it is too low)', burn),
    note: `turn ${turn}\nmax ${most}`,
  };
}

/** One place the close-up of a flyby is shown: the row of the leg that ends or starts there. */
interface PassCard {
  root: HTMLElement;
  write: ((html: string) => void)[];
  fold: HTMLDetailsElement;
}

/** The close-up of one flyby (stop `stop`, 1-based) with what it takes, for the legs before and after it. */
export class PassView {
  private readonly cards: PassCard[] = [];
  private ext: number | null = null;
  private was = '';

  constructor(private readonly stop: number, private readonly body: string, private readonly name: string, private readonly mu: number, private readonly words = WORDS) {}

  /** The card for the leg that ends ('to') or starts ('from') at this flyby. */
  card(end: 'to' | 'from'): HTMLElement {
    const [title, pic, text] = ['pl-card-title', 'pl-pass-pic', `pl-pass-text${end === 'from' ? ' pl-leg-at' : ''}`].map((className) => el('div', { className }));
    const numbers = el('div', { className: 'pl-pass-numbers' });
    const fold = keptFold(`chain-pass-${this.stop}-${end}`, 'Numbers', false, numbers);
    const root = el('div', { className: 'pl-flyby-card', dataset: { body: this.body, stop: String(this.stop), end, verdict: 'none' } }, title, pic, text, fold);
    const head = writer(title);
    this.cards.push({ root, fold, write: [(day) => head(`${end === 'to' ? 'To' : 'From'} ${this.stop}. ${esc(this.name)}${day}`), drawer(pic), writer(text), writer(numbers)] });
    return root;
  }

  /**
   * The flyby in the chain `r` at the dates shown, on day `t`; r null: not known (`why`), and a picture there is of
   * earlier dates.
   */
  update(r: ChainResult | null, t: number, why: string): void {
    const i = this.stop - 2;
    const f = r?.flybys[i] ?? null;
    const day = `<span>,</span> <span>${this.words.date(t)}</span>`;
    for (const c of this.cards) c.root.classList.toggle('waiting', !f);
    if (!f) {
      if (this.was === '') this.show('none', day, flybySvg(null, this.mu, this.body, this.name, null), '', '', '');
      for (const c of this.cards) {
        c.root.dataset.verdict = 'none';
        c.write[0](day);
        c.write[2](`${this.named(day)}${roomy(PASS_ROOM, esc(why))}`);
      }
      this.was = 'waiting';
      return;
    }
    const leg = r!.legs[i + 1];
    const state = [...r!.states[i + 1]];
    const res = leg?.resonant;
    const was = [day, f.vInfIn, f.vInfOut, state, f.rpPowered, res?.ratio, res?.crank, r!.legs[i].note, leg?.note, fromSurface(f.minRadius - f.radius, f.body)].join();
    if (was === this.was) return;
    this.was = was;
    const motion = motionOf(state, this.words.system.center.name);
    const svg = flybySvg(f, this.mu, f.body, this.name, motion, this.ext);
    if (!solved(f)) {
      const note = r!.legs[i].note ?? leg?.note;
      this.show('none', day, svg, roomy(PASS_ROOM, `<div class="bad">${note?.startsWith(NOT_ONE_ARC) ? `A leg next to it is ${esc(note)}` : `No pass: a leg next to it has no solution${note ? ` (${esc(note)})` : ''}`}</div>`), '', '');
      return;
    }
    this.ext = passExtent(f, this.ext).ext;
    const { text, numbers, note } = passText(f, this.mu, this.words.far(f.body), passFrame(f.vInfIn, f.vInfOut, motion)?.tilt, this.words.noun);
    const orbit = res && (res.ratio === 'half' ? 'a half-period return' : `a ${res.ratio} resonant orbit`);
    const sent = (pump: string, crank: string) => `Sends the spacecraft on ${orbit}: v∞ turned to pump ${pump}°, crank ${crank}°.`;
    const sends = res ? roomy([[sent('888.8', '−888')]], esc(sent((res.pump * DEG).toFixed(1), (res.crank * DEG).toFixed(0))), 'hint pl-card-res') : '';
    this.show(verdict(f), day, svg, text, numbers + sends, note);
  }

  /** Whose text it is: shown where that is not right by the picture (planner.css .pl-passes.two). */
  private named(day: string): string {
    return `<div class="pl-pass-name">${this.stop}. ${esc(this.name)}${day}</div>`;
  }

  private show(v: string, day: string, svg: string, text: string, numbers: string, note: string): void {
    for (const c of this.cards) {
      c.root.dataset.verdict = v;
      [day, svg, this.named(day) + text, numbers].forEach((html, k) => c.write[k](html));
      foldNote(c.fold, note);
    }
  }
}

/** The button that gives a map all the room above the footer, and takes it back: `set` is told which. `sign`: where a word is too long for it, it is a sign. */
export function enlarger(set: (on: boolean) => void): { readonly btn: HTMLButtonElement; readonly on: boolean; set(on: boolean): void; sign(on: boolean): void } {
  let big = false, sign = false;
  const btn = button('', () => to(!big), 'small tight');
  const show = () => {
    btn.ariaLabel = big ? 'Smaller' : 'Enlarge';
    btn.textContent = sign ? '⤢' : btn.ariaLabel;
    btn.title = big ? 'Make the map smaller again' : 'Enlarge the map';
  };
  const to = (on: boolean) => {
    if (on === big) return;
    big = on;
    show();
    set(on);
  };
  show();
  return {
    btn,
    get on() { return big; },
    set: to,
    sign(on) {
      if (on === sign) return;
      sign = on;
      show();
    },
  };
}
