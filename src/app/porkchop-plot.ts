/**
 * A porkchop plot: the canvas with its axes and picture, the dot on it, what a click would do where the pointer is,
 * and the drag of the dot. The planner's Transfer tab has one, the Flyby chain tab one per leg, and they all work alike:
 *  - click: put the dot there; drag the dot, or use the arrow keys on it: move it;
 *  - drag anywhere else: zoom to a box (Escape gives it up, as it does any drag);
 *  - wheel with ⌘ (Ctrl elsewhere) or a pinch: zoom about the pointer. Alone it scrolls the window (planner-ui.ts onWheel);
 *  - drag with ⌘ (Ctrl), Shift or the middle button: move along;
 *  - "Zoom out" takes back a step, "Reset zoom" all of them. They are there only while there is something to take back.
 * All but the first are `PlotAxes`, which the map of orbits (pass-map.ts) has too.
 *
 * What the axes mean, what is drawn and what the dot can be on is the host's (PlotHost). The axes shown (`view`, on
 * their way to `goal`) and the picture are separate: a zoom moves the axes at once, over the picture there is, and the
 * host brings one computed for the new axes when it has it. The picture is painted once and kept (`base`): pointing
 * and dragging draw only the marks over it.
 */
import { el, setText } from './dom';
import { button } from './planner-widgets';
import { boxView, glide, inView, labelSpot, panSpan, fitView, revealView, sameView, wheelFactor, ZoomHistory, zoomSpan, type PlotLimits, type PlotPoint, type PlotView } from './plot-zoom';
import { dateTicks, dayStep, ticksThatFit, viridis, type PlotLine, type PlotPicture } from './porkchop-view';

const MAC = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform);
/** The key that zooms with the wheel and moves with a drag. (For the wheel, either works on every platform.) */
export const PLOT_KEY = MAC ? '⌘' : 'Ctrl';
/** How to use a plot, for the hosts' own help. */
export const PLOT_HELP = `Point at a plot to see what a click there would choose; click to choose it. Drag the dot, or select it and use the arrow keys (Shift for bigger steps), to move it. Drag anywhere else to draw a box and zoom in to it. Scroll with ${PLOT_KEY} held, or pinch, to zoom about the pointer; drag with ${PLOT_KEY} or Shift held (or with the wheel pressed) to move along. Zoom out takes back one step, Reset zoom all of them.`;

export interface PlotAxis {
  title: string;
  /** 'date': `time` gives s TDB for a value of the axis. 'days': the values are days, or `per` of them make one `unit`. */
  kind: 'date' | 'days';
  time?(v: number): number;
  per?: number;
  unit?: string;
}
/** Where a click or a drag puts the dot; not `ok`: nothing can be chosen there. */
export interface Landing extends PlotPoint {
  ok: boolean;
  /** How far it is off the host's steps, on a line of the host's; for `place`. */
  off?: PlotPoint;
}
/** The label by the pointer. */
export interface Preview {
  title: string;
  rows: readonly string[];
  warn?: string;
}
export interface PlotHost {
  /** Name of the plot, and what a screen reader says it is. */
  name: string;
  label: string;
  /** Name of the dot for a screen reader. */
  dotLabel: string;
  x: PlotAxis;
  y: PlotAxis;
  /** The plotting area is a square as wide as the plot allows; otherwise the plot fills the box the page gives it. */
  square?: boolean;
  /** Said in the middle while there are no axes yet. */
  empty?: string;
  /** How far the axes may go. */
  limits(): PlotLimits;
  /** What the dot would land on for a point of the plot, or null for nothing; `from`: where a drag took it from. */
  snap(p: PlotPoint, from: PlotPoint | null): Landing | null;
  /** What is at a point `snap` gave. */
  preview(p: Landing): Preview | null;
  /** A click, or a drag of the dot, begins; then `place` for every place it goes to; then it ends, or is given up. */
  begin(): void;
  place(p: Landing): void;
  end(canceled: boolean): void;
  /** An arrow key moves the dot a step along an axis (`big`: Shift; `repeat`: the key is held). */
  key(dx: number, dy: number, big: boolean, repeat: boolean): void;
  /** `goal` or the steps back changed; `rest`: the axes have come to rest. */
  moved(rest: boolean): void;
  /** Extra line through the dot, from edge to edge. */
  guide?(dot: PlotPoint, v: PlotView): readonly [PlotPoint, PlotPoint];
}
/** The dot, and what a screen reader says of it. */
export interface PlotDot extends PlotPoint {
  aria: { min: number; max: number; now: number; text: string };
}
interface PlotState {
  picture: PlotPicture | null;
  dot: PlotDot | null;
  /** A cross: the cheapest place on the plot. */
  mark: PlotPoint | null;
}

const DARK = '#05070b';
const GREEN = '#7dffb0';
const FONT = '11px system-ui, sans-serif';
/** A press this close to the dot takes hold of it, px. */
const GRAB = 11;
/** A press on the dot moves it only past this, px: a click leaves it, also where no cell of the plot is at its place. */
const LIFT = 2;
const ARROWS: Record<string, readonly [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] };

let hatchTile: HTMLCanvasElement | null = null;
/** Diagonal hatching over a dark veil. */
function hatch(): HTMLCanvasElement {
  if (hatchTile) return hatchTile;
  const t = el('canvas', { width: 7, height: 7 });
  const c = t.getContext('2d')!;
  c.fillStyle = 'rgba(5,7,11,0.62)';
  c.fillRect(0, 0, 7, 7);
  c.strokeStyle = 'rgba(190,205,230,0.42)';
  c.beginPath();
  for (const o of [-7, 0, 7]) {
    c.moveTo(o - 1, 8);
    c.lineTo(o + 8, -1);
  }
  c.stroke();
  return (hatchTile = t);
}

function sized(cv: HTMLCanvasElement, w: number, h: number, dpr: number): CanvasRenderingContext2D {
  const W = Math.round(w * dpr);
  const H = Math.round(h * dpr);
  if (cv.width !== W || cv.height !== H) {
    cv.width = W;
    cv.height = H;
  }
  const c = cv.getContext('2d')!;
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.clearRect(0, 0, w, h);
  return c;
}

/** The pointer has to move this far for a press to become a drag, px. */
const DRAG = 5;
const HINT_MS = 1100;

/** A rectangle, px from the top left of what the pointer is on. */
export interface PlotRect { x: number; y: number; w: number; h: number }

export interface Gesture {
  kind: 'press' | 'box' | 'pan' | 'held';
  id: number;
  /** Where it began and where the pointer is, px. */
  from: PlotPoint;
  to: PlotPoint;
  /** The axes when it began. */
  view: PlotView;
  /** It has changed something. */
  live: boolean;
}

export interface AxesHost {
  /** Its buttons are signs, not words: they are in a row with others. */
  signs?: boolean;
  /** Where the plotting area is. */
  area(): PlotRect;
  /** How far the axes may go. */
  limits(): PlotLimits;
  /** The axes that show a box drawn on it, where both have one scale (a map). */
  shape?(v: PlotView): PlotView;
  /** A press here takes hold of something of the plot's own, which then gets the drag. */
  grabs?(p: PlotPoint): boolean;
  /** It was dragged on, and let go (`canceled`: given up). */
  dragged?(g: Gesture): void;
  dropped?(g: Gesture, canceled: boolean): void;
  /** A press that did not become a drag was let go here. */
  click?(p: PlotPoint): void;
  /** `goal` or the steps back changed; `rest`: the axes have come to rest. */
  moved?(rest: boolean): void;
  draw(): void;
}

let watchingKey = false;
/** Have the plots' pointer say that a drag would move them while the key for it is held. */
function watchKey(): void {
  if (watchingKey) return;
  watchingKey = true;
  const set = (on: boolean) => document.documentElement.classList.toggle('plot-pan', on);
  const on = (e: KeyboardEvent) => set(e.shiftKey || (MAC ? e.metaKey : e.ctrlKey));
  window.addEventListener('keydown', on, true);
  window.addEventListener('keyup', on, true);
  window.addEventListener('blur', () => set(false));
}

/** The axes of a plot and every gesture that changes them. What they mean, what a click does and what else can be taken hold of is the plot's own. */
export class PlotAxes {
  /** The axes now, on their way to `goal`; null before there are any. */
  view: PlotView | null = null;
  goal: PlotView | null = null;
  /** The axes stay as they are for now (a new plot is being computed). */
  frozen = false;
  /** Where the mouse is over the plot. */
  pointer: PlotPoint | null = null;
  gesture: Gesture | null = null;
  /** For the plot to put over its picture, or the buttons beside it: these, and how to zoom, said for a moment. */
  readonly buttons: HTMLElement;
  readonly hintBox = el('div', { className: 'pl-hint', textContent: `${PLOT_KEY} + scroll to zoom` });
  private readonly outBtn = button('Zoom out', () => this.back(false), 'small');
  private readonly resetBtn = button('Reset zoom', () => this.back(true), 'small');
  private readonly history = new ZoomHistory();
  private frame = 0;
  private frameAt = 0;
  private hintTimer: ReturnType<typeof setTimeout> | undefined;

  /** `root`: the plot, over which the wheel zooms; `on`: what takes the pointer. */
  constructor(readonly root: HTMLElement, private readonly on: HTMLElement, private readonly host: AxesHost) {
    if (host.signs) for (const [b, sign] of [[this.outBtn, '−'], [this.resetBtn, '↺']] as const) {
      b.title = b.ariaLabel = b.textContent!;
      b.textContent = sign;
      b.classList.add('icon');
    }
    this.buttons = el('div', { className: 'pl-plot-zoom' }, this.outBtn, this.resetBtn);
    this.syncButtons();
    watchKey();
    on.addEventListener('pointerdown', (e) => this.down(e));
    // (A pressed wheel would start the browser's own scrolling, and a press on what is taken hold of would take its focus away again.)
    on.addEventListener('mousedown', (e) => { if (e.button === 1 || this.gesture?.kind === 'held') e.preventDefault(); });
    on.addEventListener('pointermove', (e) => this.move(e));
    on.addEventListener('pointerup', (e) => { if (e.pointerId === this.gesture?.id) this.release(e); });
    on.addEventListener('pointercancel', (e) => {
      if (e.pointerId === this.gesture?.id) this.cancel();
      this.point(null);
    });
    on.addEventListener('pointerleave', () => { if (!this.gesture) this.point(null); });
  }

  /** Zoomed or moved from its own axes. */
  get zoomed(): boolean {
    return this.history.home !== null;
  }

  /** The plot's own axes: what Reset zoom goes back to. */
  get home(): PlotView | null {
    return this.history.home ?? this.goal;
  }

  get gliding(): boolean {
    return this.view !== this.goal;
  }

  /** A box is being drawn, or the axes are being moved: nothing is pointed at. */
  get busy(): boolean {
    return this.gesture?.kind === 'box' || this.gesture?.kind === 'pan';
  }

  /** The plot's own axes are these, and it shows them (null: none yet). */
  setHome(v: PlotView | null): void {
    this.history.clear();
    if (!v || !this.goal || !sameView(v, this.goal)) {
      this.stop();
      this.view = this.goal = v;
    }
    this.syncButtons();
    this.schedule();
  }

  /** The picture has another size: what is shown, and every step back, in axes for that (`to`). */
  refit(to: (v: PlotView) => PlotView): void {
    if (!this.view || !this.goal) return;
    this.cancel();
    const { view, goal } = this;
    this.goal = to(goal);
    this.view = view === goal ? this.goal : to(view);
    this.history.refit(to);
    this.syncButtons();
  }

  /** Move the axes, if they have to, so that a place is well inside them. It is no step of its own to go back. */
  reveal(p: PlotPoint, direct = false): void {
    if (!this.goal || this.frozen) return;
    const to = revealView(this.goal, p, this.host.limits());
    if (to !== this.goal) this.show(to, direct);
  }

  /** Move the axes, or show more, if they have to, so that all these places are inside them. Nor is this a step to go back. */
  fit(points: readonly PlotPoint[]): void {
    if (!this.goal || this.frozen) return;
    const to = fitView(this.goal, points, this.host.limits());
    if (to === this.goal) return;
    const { home } = this.history;
    // (All there is: it is not zoomed any more.)
    if (home && sameView(to, home)) this.back(true);
    else this.show(to);
  }

  /** The wheel scrolled on over the plot: say for a moment how to zoom it. */
  hint(): void {
    this.hintBox.classList.add('on');
    clearTimeout(this.hintTimer);
    this.hintTimer = setTimeout(() => this.hintBox.classList.remove('on'), HINT_MS);
  }

  /** Give up the drag under way, putting back what it changed. False when there is none. */
  cancel(): boolean {
    const g = this.gesture;
    if (!g) return false;
    this.stop();
    if (g.kind === 'held') this.host.dropped?.(g, true);
    if (g.kind === 'pan' && g.live) {
      this.history.forget();
      this.show(g.view, true);
    }
    this.host.draw();
    return true;
  }

  /** Zoom by a turn of the wheel over the plot. */
  wheel(e: WheelEvent): void {
    const k = wheelFactor(e);
    if (!this.view || !this.goal || this.frozen || this.gesture || k === 1) return;
    this.pointer = this.place(e);
    // What is under the pointer on screen stays there (from the axes' ends, when it is beside the plot).
    const g = this.host.area();
    const u = Math.max(0, Math.min(1, (this.pointer.x - g.x) / g.w));
    const v = Math.max(0, Math.min(1, (g.y + g.h - this.pointer.y) / g.h));
    const L = this.host.limits();
    const [a, b] = [this.view, this.goal];
    const to = {
      x: zoomSpan(b.x, a.x[0] + u * (a.x[1] - a.x[0]), k, L.x, u),
      y: zoomSpan(b.y, a.y[0] + v * (a.y[1] - a.y[0]), k, L.y, v),
    };
    if (sameView(to, b)) return;
    this.history.leave(b, 'wheel');
    this.show(to);
  }

  /** The box being drawn, within the plotting area; null: none is. */
  get box(): PlotRect | null {
    const g = this.gesture;
    if (g?.kind !== 'box') return null;
    return this.boxOf(g);
  }

  /** Where an event is, px from the top left of what takes the pointer. */
  place(e: MouseEvent): PlotPoint {
    const r = this.on.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  /** Draw on the next frame. */
  schedule(): void {
    this.frame ||= requestAnimationFrame((now) => {
      this.frame = 0;
      const [a, b] = [this.view, this.goal];
      const gliding = a !== b && !!a && !!b;
      if (gliding) {
        // (At least half a frame, so that the first one after a turn of the wheel already moves. As long as the frame took, however long
        // that is: where frames are slow it is there after one or two of them, not after seconds.)
        const dt = Math.max(8, now - this.frameAt);
        this.frameAt = now;
        const x = glide(a.x, b.x, dt), y = glide(a.y, b.y, dt);
        this.view = x === b.x && y === b.y ? b : { x, y };
      }
      this.host.draw();
      if (this.gliding) this.schedule();
      else if (gliding) this.host.moved?.(true);
    });
  }

  // -- Gestures -----------------------------------------------------------------------

  private down(e: PointerEvent): void {
    if (this.gesture || !this.view) return;
    const main = e.button === 0;
    const pan = e.button === 1 || (main && (e.shiftKey || (MAC ? e.metaKey : e.ctrlKey)));
    // (Ctrl and a click is the context menu on a Mac.)
    if ((!main && !pan) || (pan && this.frozen) || (MAC && main && !pan && e.ctrlKey)) return;
    const p = this.place(e);
    const held = !pan && !!this.host.grabs?.(p);
    this.gesture = { kind: pan ? 'pan' : held ? 'held' : 'press', id: e.pointerId, from: p, to: p, view: this.view, live: false };
    this.on.setPointerCapture(e.pointerId);
    this.root.classList.toggle('grabbing', pan || held);
    if (e.pointerType !== 'touch') this.pointer = p;
    this.host.draw();
  }

  private move(e: PointerEvent): void {
    const p = this.place(e);
    const g = this.gesture;
    if (!g) {
      if (e.pointerType !== 'touch') this.point(p);
      return;
    }
    if (e.pointerId !== g.id) return;
    if (e.pointerType !== 'touch') this.pointer = p;
    g.to = p;
    if (g.kind === 'press' && Math.hypot(p.x - g.from.x, p.y - g.from.y) > DRAG) g.kind = 'box';
    if (g.kind === 'pan') this.pan(g);
    else if (g.kind === 'held') this.host.dragged?.(g);
    this.schedule();
  }

  private pan(g: Gesture): void {
    const { w, h } = this.host.area();
    const L = this.host.limits();
    const { x, y } = g.view;
    const to = { x: panSpan(x, ((g.from.x - g.to.x) / w) * (x[1] - x[0]), L.x), y: panSpan(y, ((g.to.y - g.from.y) / h) * (y[1] - y[0]), L.y) };
    if (sameView(to, this.goal!)) return;
    if (!g.live) this.history.leave(g.view, 'pan');
    g.live = true;
    this.show(to, true);
  }

  private release(e: PointerEvent): void {
    const g = this.gesture!;
    g.to = this.place(e);
    if (g.kind === 'held') this.host.dragged?.(g);
    this.stop();
    if (g.kind === 'held') this.host.dropped?.(g, false);
    if (g.kind === 'box') this.zoomBox(g);
    if (g.kind === 'press') this.host.click?.(g.to);
    this.host.draw();
  }

  private stop(): void {
    const g = this.gesture;
    this.gesture = null;
    this.root.classList.remove('grabbing');
    if (g && this.on.hasPointerCapture(g.id)) this.on.releasePointerCapture(g.id);
  }

  private boxOf(g: Gesture): PlotRect {
    const { x: l, y: t, w, h } = this.host.area();
    const X = [g.from.x, g.to.x].map((v) => Math.max(l, Math.min(l + w, v))).sort((a, b) => a - b);
    const Y = [g.from.y, g.to.y].map((v) => Math.max(t, Math.min(t + h, v))).sort((a, b) => a - b);
    return { x: X[0], y: Y[0], w: X[1] - X[0], h: Y[1] - Y[0] };
  }

  private zoomBox(g: Gesture): void {
    const b = this.boxOf(g);
    if (b.w <= DRAG || b.h <= DRAG || !this.goal || !this.view || this.frozen) return;
    const { x: l, y: t, w, h } = this.host.area();
    const { x: [x0, x1], y: [y0, y1] } = this.view;
    const vx = (x: number) => x0 + ((x - l) / w) * (x1 - x0);
    const vy = (y: number) => y0 + ((t + h - y) / h) * (y1 - y0);
    const box = { x: [vx(b.x), vx(b.x + b.w)], y: [vy(b.y + b.h), vy(b.y)] } as const;
    const to = boxView(this.host.shape?.(box) ?? box, this.goal, this.host.limits());
    if (!to || sameView(to, this.goal)) return;
    this.history.leave(this.goal, 'box');
    this.show(to);
  }

  private back(home: boolean): void {
    const to = this.goal && !this.frozen && !this.gesture && this.history.back(this.goal, home);
    if (to) this.show(to);
  }

  private syncButtons(): void {
    this.resetBtn.hidden = !this.zoomed;
    this.outBtn.hidden = !this.goal || !this.history.canGoBack(this.goal);
  }

  /** Go to other axes: gliding, or at once (under the hand). */
  private show(v: PlotView, direct = false): void {
    if (!this.gliding) this.frameAt = performance.now();
    this.goal = v;
    if (direct) this.view = v;
    this.syncButtons();
    this.host.moved?.(direct);
    this.schedule();
  }

  private point(p: PlotPoint | null): void {
    this.pointer = p;
    this.schedule();
  }
}

export class PorkchopPlot {
  readonly root: HTMLElement;
  readonly canvas: HTMLCanvasElement;
  /** Takes the keyboard focus for the dot the canvas draws. */
  private readonly knob: HTMLElement;
  private readonly tip = el('div', { className: 'pl-tip', hidden: true });
  private readonly noteBox = el('div', { className: 'pl-loading', role: 'status' });
  private readonly pad: { l: number; r: number; t: number; b: number };
  private readonly axes: PlotAxes;
  private state: PlotState = { picture: null, dot: null, mark: null };
  /** Where the dot was when it was taken hold of. */
  private from: PlotPoint | null = null;
  /** Where a click would put the dot. */
  private landing: Landing | null = null;
  /** The landing the label was written for; null: write it again. */
  private told: Landing | null = null;
  /** Axes, picture and labels, painted again only when they or the size change. */
  private readonly base = el('canvas');
  private baseKey: unknown[] = [];
  private readonly heat = el('canvas');
  private readonly mask = el('canvas');
  private readonly veil = el('canvas');
  private painted: PlotPicture | null = null;

  constructor(private readonly host: PlotHost) {
    this.pad = { l: host.y.kind === 'date' ? 82 : 60, r: 10, t: 8, b: 36 };
    this.canvas = el('canvas', { className: 'pl-canvas', title: '', ariaLabel: host.label });
    this.canvas.setAttribute('role', 'img');
    this.knob = el('div', { className: 'pl-dot', tabIndex: 0, role: 'slider', ariaLabel: host.dotLabel, hidden: true });
    this.root = el('div', { className: `pl-plot${host.square ? ' square' : ''}`, dataset: { plot: host.name } },
      this.canvas, this.knob, this.noteBox);
    const { l, r, t, b } = this.pad;
    if (host.square) this.root.style.padding = `${t}px ${r}px ${b}px ${l}px`;
    for (const [k, v] of Object.entries(this.pad)) this.root.style.setProperty(`--pad-${k}`, `${v}px`);
    this.axes = new PlotAxes(this.root, this.canvas, {
      area: () => {
        const { w, h } = this.geom();
        return { x: l, y: t, w, h };
      },
      limits: () => host.limits(),
      grabs: (p) => this.grab(p),
      dragged: (g) => this.dragDot(g),
      dropped: (g, canceled) => { if (g.live) host.end(canceled); },
      click: (p) => this.click(p),
      moved: (rest) => host.moved(rest),
      draw: () => this.draw(),
    });
    this.root.append(this.axes.buttons, this.axes.hintBox, this.tip);
    new ResizeObserver(() => this.draw()).observe(this.root);
    this.knob.addEventListener('keydown', (e) => {
      const a = ARROWS[e.key];
      if (!a || e.ctrlKey || e.metaKey || e.altKey) return;
      e.preventDefault();
      if (!this.axes.gesture) host.key(a[0], a[1], e.shiftKey, e.repeat);
    });
  }

  // -- For the host -----------------------------------------------------------------

  /** The axes now, on their way to `goal`; null before there are any (PlotAxes). */
  get view(): PlotView | null {
    return this.axes.view;
  }

  get goal(): PlotView | null {
    return this.axes.goal;
  }

  get zoomed(): boolean {
    return this.axes.zoomed;
  }

  get home(): PlotView | null {
    return this.axes.home;
  }

  get gliding(): boolean {
    return this.axes.gliding;
  }

  /** The axes stay as they are for now (a new plot is being computed). */
  get frozen(): boolean {
    return this.axes.frozen;
  }

  set frozen(on: boolean) {
    this.axes.frozen = on;
  }

  /** The plot's own axes are these, and it shows them (null: none yet). */
  setHome(v: PlotView | null): void {
    this.axes.setHome(v);
  }

  /** What to draw from now on; drawn at once. */
  update(s: Partial<PlotState>): void {
    Object.assign(this.state, s);
    this.told = null;
    this.draw();
  }

  /** Move the axes, if they have to, so that a place is well inside them. */
  reveal(p: PlotPoint, direct = false): void {
    this.axes.reveal(p, direct);
  }

  /** Quiet progress over the plot, which stays as it is meanwhile ('' for none). */
  note(text: string): void {
    setText(this.noteBox, text);
  }

  hint(): void {
    this.axes.hint();
  }

  /** Give up the drag under way, putting back what it changed. False when there is none. */
  cancel(): boolean {
    return this.axes.cancel();
  }

  wheel(e: WheelEvent): void {
    this.axes.wheel(e);
  }

  // -- The dot -------------------------------------------------------------------------

  private grab(p: PlotPoint): boolean {
    if (!this.onDot(p)) return false;
    this.from = this.state.dot;
    // The arrow keys carry on from where the pointer leaves the dot.
    this.knob.focus({ preventScroll: true });
    return true;
  }

  private dragDot(g: Gesture): void {
    if (!g.live && Math.hypot(g.to.x - g.from.x, g.to.y - g.from.y) <= LIFT) return;
    // From where the dot was taken, not from the pointer: a straight drag leaves the other axis exactly as it was.
    const { vx, vy } = this.geom();
    const { x, y } = this.view!;
    const from = this.from!;
    const clamp = (v: number, [lo, hi]: readonly [number, number]) => Math.max(lo, Math.min(hi, v));
    const p = this.host.snap({ x: clamp(from.x + vx(g.to.x) - vx(g.from.x), x), y: clamp(from.y + vy(g.to.y) - vy(g.from.y), y) }, from);
    const dot = this.state.dot;
    if (!p?.ok || (dot && p.x === dot.x && p.y === dot.y)) return;
    if (!g.live) this.host.begin();
    g.live = true;
    this.host.place(p);
  }

  private click(at: PlotPoint): void {
    const p = this.landAt(at);
    if (!p?.ok) return;
    this.host.begin();
    this.host.place(p);
    this.host.end(false);
    this.knob.focus({ preventScroll: true });
  }

  // -- What a click would do ----------------------------------------------------------

  private onDot(p: PlotPoint): boolean {
    const d = this.state.dot;
    if (!d || !this.view || !inView(this.view, d)) return false;
    const { px, py } = this.geom();
    return Math.hypot(p.x - px(d.x), p.y - py(d.y)) <= GRAB;
  }

  /** What a click at a place on the canvas would put the dot on: the dot itself where it would take hold of it. */
  private landAt(p: PlotPoint): Landing | null {
    if (!this.view) return null;
    const { vx, vy } = this.geom();
    if (this.onDot(p)) return { x: this.state.dot!.x, y: this.state.dot!.y, ok: true };
    const v = { x: vx(p.x), y: vy(p.y) };
    return inView(this.view, v) ? this.host.snap(v, null) : null;
  }

  /** The label by the pointer. */
  private syncTip(): void {
    const kind = this.axes.gesture?.kind;
    const p = kind && kind !== 'press' ? null : this.axes.pointer;
    const to = (this.landing = p && this.landAt(p));
    this.root.classList.toggle('on-dot', !kind && !!p && this.onDot(p));
    this.tip.hidden = !to;
    if (!p || !to) return;
    if (!this.told || this.told.x !== to.x || this.told.y !== to.y || this.told.ok !== to.ok) {
      const t = this.host.preview(to);
      this.told = t && to;
      if (!t) {
        this.landing = null;
        this.tip.hidden = true;
        return;
      }
      this.tip.replaceChildren(el('b', { textContent: t.title }), ...t.rows.map((r) => el('div', { textContent: r })), t.warn ? el('div', { className: 'warnc', textContent: t.warn }) : '');
    }
    const g = this.geom();
    const { l, t } = this.pad;
    const [w, h] = [this.tip.offsetWidth, this.tip.offsetHeight];
    // Within what is in view of the plot, where the window has scrolled part of it away.
    const box = this.canvas.getBoundingClientRect();
    // (The planner's part under the map scrolls, or, with the map enlarged, both together.)
    const panes = ['.pl-scroll', '.pl-chain-main'].flatMap((q) => this.root.closest(q)?.getBoundingClientRect() ?? []);
    const top = Math.max(t, ...panes.map((p) => p.top - box.top)) + 2, bottom = Math.min(t + g.h, ...panes.map((p) => p.bottom - box.top)) - 2;
    const dot = this.state.dot;
    const avoid = [...(to.ok ? [to] : []), ...(dot && inView(this.view!, dot) ? [dot] : [])].map((q) => ({ x: g.px(q.x), y: g.py(q.y) }));
    const s = labelSpot(p, avoid, { w, h }, { l: l + 2, t: top, r: l + g.w - 2, b: Math.max(bottom, top + h) });
    this.tip.style.translate = `${Math.round(s.x)}px ${Math.round(s.y)}px`;
  }

  // -- Drawing --------------------------------------------------------------------------

  /** CSS px of the canvas <-> values of the axes, and the size of the plotting area. */
  geom() {
    const W = this.canvas.clientWidth;
    const H = this.canvas.clientHeight;
    const { l, r, t, b } = this.pad;
    const w = Math.max(1, W - l - r);
    const h = Math.max(1, H - t - b);
    const { x: [x0, x1], y: [y0, y1] } = this.view!;
    return {
      W, H, w, h,
      px: (v: number) => l + ((v - x0) / (x1 - x0)) * w,
      py: (v: number) => t + h - ((v - y0) / (y1 - y0)) * h,
      vx: (x: number) => x0 + ((x - l) / w) * (x1 - x0),
      vy: (y: number) => y0 + ((t + h - y) / h) * (y1 - y0),
    };
  }

  draw(): void {
    const W = this.canvas.clientWidth;
    const H = this.canvas.clientHeight;
    if (W < 120 || H < 80) return; // hidden, or not laid out yet
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const c = sized(this.canvas, W, H, dpr);
    const { l, t } = this.pad;
    if (!this.view) {
      this.knob.hidden = this.tip.hidden = true;
      const [w, h] = [W - l - this.pad.r, H - t - this.pad.b];
      c.fillStyle = 'rgba(0,0,0,0.35)';
      c.fillRect(l, t, w, h);
      c.font = FONT;
      c.fillStyle = '#a2a6ad';
      c.textAlign = 'center';
      c.fillText(this.host.empty ?? '', l + w / 2, t + h / 2);
      return;
    }
    this.syncTip();
    const g = this.geom();
    this.paintBase(dpr);
    c.drawImage(this.base, 0, 0, W, H);
    const { dot, mark } = this.state;
    c.save();
    c.beginPath();
    c.rect(l, t, g.w, g.h);
    c.clip();
    if (dot) this.lines(c, dot);
    if (mark) this.cross(c, g.px(mark.x), g.py(mark.y));
    c.restore();
    const to = this.landing;
    if (to?.ok) this.ghost(c, g.px(to.x), g.py(to.y));
    this.placeDot(c, dot);
    const b = this.axes.box;
    if (b) {
      c.fillStyle = 'rgba(255,255,255,0.14)';
      c.fillRect(b.x, b.y, b.w, b.h);
      c.lineWidth = 3;
      c.strokeStyle = DARK;
      c.strokeRect(b.x, b.y, b.w, b.h);
      c.lineWidth = 1.5;
      c.strokeStyle = '#fff';
      c.strokeRect(b.x, b.y, b.w, b.h);
    }
  }

  /** The host's line through the dot, and the dot's place on both axes. */
  private lines(c: CanvasRenderingContext2D, dot: PlotDot): void {
    const g = this.geom();
    const { l, t } = this.pad;
    const guide = this.host.guide?.(dot, this.view!);
    if (guide) {
      c.setLineDash([5, 5]);
      c.lineWidth = 1.5;
      c.strokeStyle = 'rgba(255,255,255,0.85)';
      c.beginPath();
      c.moveTo(g.px(guide[0].x), g.py(guide[0].y));
      c.lineTo(g.px(guide[1].x), g.py(guide[1].y));
      c.stroke();
      c.setLineDash([]);
    }
    const x = g.px(dot.x), y = g.py(dot.y);
    c.lineWidth = 1;
    c.strokeStyle = 'rgba(255,255,255,0.45)';
    c.beginPath();
    c.moveTo(x, t);
    c.lineTo(x, t + g.h);
    c.moveTo(l, y);
    c.lineTo(l + g.w, y);
    c.stroke();
  }

  private cross(c: CanvasRenderingContext2D, x: number, y: number): void {
    for (const [color, width] of [[DARK, 5], [GREEN, 2]] as const) {
      c.strokeStyle = color;
      c.lineWidth = width;
      c.beginPath();
      c.moveTo(x - 5, y - 5);
      c.lineTo(x + 5, y + 5);
      c.moveTo(x + 5, y - 5);
      c.lineTo(x - 5, y + 5);
      c.stroke();
    }
  }

  private ghost(c: CanvasRenderingContext2D, x: number, y: number): void {
    c.beginPath();
    c.arc(x, y, 6.5, 0, 2 * Math.PI);
    c.fillStyle = 'rgba(255,255,255,0.25)';
    c.fill();
    for (const [color, width] of [[DARK, 4], ['#fff', 1.5]] as const) {
      c.strokeStyle = color;
      c.lineWidth = width;
      c.stroke();
    }
  }

  /** The dot, drawn, and the knob with the focus over it. */
  private placeDot(c: CanvasRenderingContext2D, dot: PlotDot | null): void {
    this.knob.hidden = !dot;
    if (!dot) {
      delete this.canvas.dataset.dot;
      return;
    }
    const g = this.geom();
    const { l, t } = this.pad;
    const x = g.px(dot.x), y = g.py(dot.y);
    // Where the dot is, CSS px: browser tests take hold of it there.
    this.canvas.dataset.dot = `${x.toFixed(1)},${y.toFixed(1)}`;
    const shown = inView(this.view!, dot);
    // Zoomed away from, the knob waits unseen at the plot's edge: farther out it would give the window more to scroll.
    this.knob.style.opacity = shown ? '' : '0';
    this.knob.style.translate = `${Math.max(l, Math.min(l + g.w, x)).toFixed(1)}px ${Math.max(t, Math.min(t + g.h, y)).toFixed(1)}px`;
    for (const [k, v] of Object.entries(dot.aria)) {
      const name = k === 'text' ? 'aria-valuetext' : `aria-value${k}`;
      if (this.knob.getAttribute(name) !== String(v)) this.knob.setAttribute(name, String(v));
    }
    if (!shown) return;
    c.beginPath();
    c.arc(x, y, 8, 0, 2 * Math.PI);
    c.fillStyle = '#fff';
    c.fill();
    c.lineWidth = 3;
    c.strokeStyle = DARK;
    c.stroke();
  }

  private paintBase(dpr: number): void {
    const g = this.geom();
    const pic = this.state.picture;
    const key = [pic, this.view, g.W, g.H, dpr];
    if (key.every((v, i) => v === this.baseKey[i])) return;
    this.baseKey = key;
    const c = sized(this.base, g.W, g.H, dpr);
    const { l, t } = this.pad;
    c.fillStyle = 'rgba(0,0,0,0.35)';
    c.fillRect(l, t, g.w, g.h);
    c.font = FONT;
    if (pic) {
      c.save();
      c.beginPath();
      c.rect(l, t, g.w, g.h);
      c.clip();
      this.paintPicture(c, pic);
      c.restore();
    }
    c.lineWidth = 1;
    c.strokeStyle = 'rgba(140,160,190,0.5)';
    c.strokeRect(l, t, g.w, g.h);
    this.paintAxes(c);
  }

  /** Heatmap and hatching at grid resolution, scaled when they are painted. */
  private rasterize(p: PlotPicture): void {
    if (this.painted === p) return;
    this.painted = p;
    const { nx, ny, value, lo, span } = p;
    const layer = (cv: HTMLCanvasElement) => {
      cv.width = nx;
      cv.height = ny;
      const c = cv.getContext('2d')!;
      return { c, im: c.createImageData(nx, ny) };
    };
    const h = layer(this.heat);
    const m = layer(this.mask);
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const q = j * nx + i;
        const v = value[q];
        if (!Number.isFinite(v)) continue;
        const o = 4 * ((ny - 1 - j) * nx + i);
        const u = (v - lo) / span;
        h.im.data.set(viridis(u), o);
        h.im.data[o + 3] = p.fade && u > 1 ? 150 : 255;
        m.im.data[o + 3] = p.veiled?.[q] ? 255 : 0;
      }
    }
    h.c.putImageData(h.im, 0, 0);
    m.c.putImageData(m.im, 0, 0);
  }

  private paintPicture(c: CanvasRenderingContext2D, p: PlotPicture): void {
    this.rasterize(p);
    const g = this.geom();
    const { nx, ny } = p;
    /** Where the first cell's center is, and the size of a cell. */
    const x0 = g.px(p.x0);
    const y0 = g.py(p.y0);
    const cw = g.px(p.x0 + p.sx) - x0;
    const ch = y0 - g.py(p.y0 + p.sy);
    // The picture reaches half a cell past the outermost cells' centers.
    const box = [x0 - cw / 2, y0 - (ny - 0.5) * ch, nx * cw, ny * ch] as const;
    c.imageSmoothingEnabled = !!p.smooth;
    c.imageSmoothingQuality = 'high';
    c.drawImage(this.heat, ...box);
    c.imageSmoothingEnabled = true;
    if (p.veiled) {
      const v = sized(this.veil, g.W, g.H, 1);
      v.globalCompositeOperation = 'source-over';
      v.fillStyle = v.createPattern(hatch(), 'repeat')!;
      v.fillRect(0, 0, g.W, g.H);
      v.globalCompositeOperation = 'destination-in';
      v.drawImage(this.mask, ...box);
      c.drawImage(this.veil, 0, 0, g.W, g.H);
    }
    const X = (i: number) => x0 + i * cw;
    const Y = (j: number) => y0 - j * ch;
    for (const { seg, strokes, dash } of p.lines) {
      c.setLineDash(dash ? [...dash] : []);
      c.beginPath();
      for (let q = 0; q < seg.length; q += 4) {
        c.moveTo(X(seg[q]), Y(seg[q + 1]));
        c.lineTo(X(seg[q + 2]), Y(seg[q + 3]));
      }
      for (const [color, width] of strokes) {
        c.strokeStyle = color;
        c.lineWidth = width;
        c.stroke();
      }
    }
    c.setLineDash([]);
    this.paintLabels(c, p.lines, X, Y);
  }

  /** The lines' names, at the middle of what is in view of each. One that would land on another is left out. */
  private paintLabels(c: CanvasRenderingContext2D, lines: readonly PlotLine[], X: (i: number) => number, Y: (j: number) => number): void {
    const { w, h } = this.geom();
    const { l, t } = this.pad;
    const middle = (seg: readonly number[]): PlotPoint | null => {
      const seen: PlotPoint[] = [];
      for (let s = 0; s < seg.length; s += 4) {
        const x = X(seg[s]), y = Y(seg[s + 1]);
        if (x >= l && x <= l + w && y >= t && y <= t + h) seen.push({ x, y });
      }
      return seen[Math.floor(seen.length / 2)] ?? null;
    };
    /** Boxes of the names drawn so far: of a text from x along the line y, with a gap around it. */
    const taken: { l: number; r: number; y: number }[] = [];
    const box = (text: string, x: number, y: number) => ({ l: x - 2, r: x + c.measureText(text).width + 2, y });
    for (const { seg, sides, strokes } of lines) {
      const m = sides && middle(seg);
      if (!m) continue;
      // (Near the right edge they go left of the line's middle.)
      const x = Math.min(m.x + 6, l + w - 56);
      c.font = '600 12px system-ui, sans-serif';
      c.strokeStyle = 'rgba(0,0,0,0.75)';
      c.lineWidth = 3;
      c.lineJoin = 'round';
      c.fillStyle = strokes[0][0];
      sides.forEach((text, i) => {
        c.strokeText(text, x, m.y + [-6, 16][i]);
        c.fillText(text, x, m.y + [-6, 16][i]);
        taken.push(box(text, x, m.y + [-6, 16][i]));
      });
    }
    c.font = FONT;
    c.fillStyle = 'rgba(255,255,255,0.85)';
    for (const { seg, label } of lines) {
      const m = label && middle(seg);
      if (!m) continue;
      const b = box(label, m.x + 2, m.y - 2);
      if (taken.some((q) => q.l < b.r && b.l < q.r && Math.abs(q.y - b.y) < 14)) continue;
      taken.push(b);
      c.fillText(label, m.x + 2, m.y - 2);
    }
  }

  private paintAxes(c: CanvasRenderingContext2D): void {
    const g = this.geom();
    const { l, t } = this.pad;
    const { x, y } = this.host;
    const v = this.view!;
    const [bottom, middle] = [t + g.h, t + g.h / 2];
    /** Labels of an axis with where they go, px. */
    const ticks = (a: PlotAxis, [lo, hi]: readonly [number, number], at: (v: number) => number, fit: boolean): { at: number; label: string }[] => {
      if (a.kind === 'days') {
        const per = a.per ?? 1;
        const step = dayStep((hi - lo) / per);
        return Array.from({ length: Math.floor(hi / per / step) - Math.ceil(lo / per / step) + 1 }, (_, i) => (Math.ceil(lo / per / step) + i) * step).map((d) => ({ at: at(d * per), label: `${d} ${a.unit ?? 'd'}` }));
      }
      const time = a.time ?? ((s: number) => s);
      const [t0, t1] = [time(lo), time(hi)];
      const place = (s: number) => at(lo + ((s - t0) / (t1 - t0)) * (hi - lo));
      const all = dateTicks(t0, t1);
      return (fit ? ticksThatFit(all, place, (s) => c.measureText(s).width, 0, g.W) : all).map((k) => ({ at: place(k.t), label: k.label }));
    };
    c.fillStyle = '#c3ccd8';
    c.strokeStyle = 'rgba(255,255,255,0.25)';
    c.lineWidth = 1;
    c.beginPath();
    c.textAlign = 'center';
    for (const k of ticks(x, v.x, g.px, true)) {
      c.moveTo(k.at, bottom);
      c.lineTo(k.at, bottom + 4);
      c.fillText(k.label, k.at, bottom + 16);
    }
    c.fillText(x.title, l + g.w / 2, g.H - 5);
    c.textAlign = 'right';
    for (const k of ticks(y, v.y, g.py, false)) {
      c.moveTo(l - 4, k.at);
      c.lineTo(l, k.at);
      c.fillText(k.label, l - 7, Math.max(t + 8, Math.min(bottom, k.at + 4)));
    }
    c.stroke();
    c.save();
    c.translate(12, middle);
    c.rotate(-Math.PI / 2);
    c.textAlign = 'center';
    c.fillText(y.title, 0, 0);
    c.restore();
  }
}
