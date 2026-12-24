/**
 * The app shell: a status bar on top, the timeline at the bottom, a toolbar on
 * the right, and over the map between them the windows the toolbar opens and
 * closes. The 3D view covers the whole window; `freeRect` is the part between
 * the bars, and the camera centers its focus there.
 *
 * Everything that is not one of the bars lives in a window (addWindow; the DOM
 * side is float-window.ts, the look window.css). A window is opened by its
 * button in the toolbar (addTool), or by openWindow from anywhere in the app
 * that speaks of what is in it. Selecting something on the map opens none.
 *
 * Where a window opens is worked out (float-geom.ts placeRect) until the player
 * moves or resizes it: down its own side of the map, clear of the body in focus
 * (`keepClear`) and of the other windows while there is room. Which windows are
 * open, their order and the places the player gave them are remembered;
 * `tidy` forgets them and goes back to what a first visit shows.
 */
import { el } from './dom';
import { DEFAULT_OPACITY, FLOAT_MIN, GAP, PLACE_VERSION, isBuried, parseArrangement, placeRect, placesFromTabs, roomySize, EDGE, type Arrangement, type Bounds, type FloatState, type MinSize, type Rect } from './float-geom';
import { FloatWindow } from './float-window';
import { Toolbar, type Tool } from './toolbar';

export interface FreeRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface FeatureWindow {
  readonly root: HTMLElement;
  readonly isOpen: boolean;
  /** Open it, or bring it to front, expanded; it takes the keyboard focus. */
  open(): void;
  close(): void;
}

/** A large window is read, not glanced at: less of the map's names shows through it. */
const ROOMY_SQUEEZE = 0.75; // (a window with a height of its own, the planner, is of little use cut to a strip)
export interface FeatureWindowOptions {
  /** Its width, and the most height it takes by itself, px. */
  size: MinSize;
  /** The smallest it may be made. */
  min?: MinSize;
  /** As tall as its content, up to `size.h`; else as large as `size` where the map has room for it. */
  fit?: boolean;
  /** The side of the map it opens on: tools that are worked in on the left (the default), what is read on the right. */
  side?: 'left' | 'right';
  /** Controls of its own in the title bar. */
  tools?: readonly HTMLElement[];
  /** Escape pressed in it (default: leave the field, then close it). */
  escape?(e: KeyboardEvent): void;
  opened?(): void;
  closed?(): void;
}

interface Win {
  key: string;
  win: FloatWindow;
  state: FloatState;
  opts: FeatureWindowOptions;
  /** The player put it where it is. */
  placed: boolean;
  /** When it was opened, as a running number. */
  since: number;
  open(): void;
  close(): void;
}

const STORE_KEY = 'sendit.windows.v1';
/** Saved by the version with tabs and a dock. */
const OLD_KEY = 'sendit.layout.v1';

function read(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null');
  } catch {
    return null;
  }
}

export class Layout {
  readonly topbar = el('header', { className: 'topbar' });
  readonly bottom = el('div', { className: 'bottom' });
  readonly toolbar: Toolbar;
  private readonly floatLayer = el('div', { className: 'floats' });
  private readonly windows = new Map<string, Win>();
  private readonly listeners = new Set<() => void>();
  private readonly overListeners = new Set<() => void>();
  /** What the player left; null: a first visit. */
  private readonly saved: Arrangement | null = parseArrangement(read(STORE_KEY));
  private readonly places: Arrangement = this.saved ?? placesFromTabs(read(OLD_KEY));
  private zTop = Math.max(0, ...Object.values(this.places).map((w) => w.z));
  /** start() has opened the windows: from here on what changes is the player's doing. */
  private started = false;
  private takeFocus = true;
  private count = 0;

  /**
   * `initial`: the windows a first visit shows, in the order they are placed. `keepClear`: what the map must go on
   * showing when a window opens by itself (the body in focus), client px.
   */
  constructor(root: HTMLElement, private readonly initial: readonly string[], private readonly keepClear: () => Rect[] = () => []) {
    this.toolbar = new Toolbar({
      isOpen: (id) => this.isOpen(id),
      isBuried: (id) => this.buried(id),
      open: (id) => this.openWindow(id),
      close: (id) => this.windows.get(id)?.close(),
      tidy: () => this.tidy(),
    });
    root.append(this.topbar, this.bottom, this.floatLayer, this.toolbar.root);
    window.addEventListener('resize', () => {
      this.arrange();
      this.emit();
    });
    // Windows keep off a bar that has grown at once, not when they are next pressed: moving then, they would lose the click.
    const bars = new ResizeObserver(() => {
      for (const w of this.windows.values()) if (this.isOpen(w.key)) w.win.render();
      this.emit();
    });
    for (const bar of [this.topbar, this.bottom, this.toolbar.root]) bars.observe(bar);
  }

  /** Where the open windows are, client px, the one in front first. */
  windowRects(): Rect[] {
    return [...this.windows.values()].filter((w) => this.isOpen(w.key)).sort((a, b) => b.state.z - a.state.z).map((w) => w.win.rect());
  }

  /** What covers the map: the open windows and the bars. */
  covered(): Rect[] {
    return [...this.windowRects(), ...[this.topbar, this.bottom, this.toolbar.root].map((b) => b.getBoundingClientRect()).map((r) => ({ x: r.x, y: r.y, w: r.width, h: r.height }))];
  }

  /** A window over another one lets nothing through, unless the player set how much: text on text cannot be read. */
  private shade(): void {
    const open = [...this.windows.values()].filter((w) => this.isOpen(w.key)).map((w) => ({ w, rect: w.win.rect(), z: w.state.z }));
    for (const { w, rect, z } of open) w.win.root.classList.toggle('over', w.state.opacity === DEFAULT_OPACITY && open.some((o) => o.z < z && isBuried(o.rect, o.z, [{ rect, z }])));
  }

  /** Called when the free area of the map changes, or what is over it. */
  onChange(f: () => void): () => void {
    this.listeners.add(f);
    return () => this.listeners.delete(f);
  }

  /** Called whenever what the windows cover changes, also while one is dragged or grows with its content. */
  onCover(f: () => void): void {
    this.overListeners.add(f);
  }

  private emit(): void {
    for (const l of this.listeners) l();
  }

  /** A button in the toolbar for a window (by its key); the window is called what its button is. */
  addTool(t: Tool): void {
    this.windows.get(t.id)?.win.rename(t.label);
    this.toolbar.add(t);
  }

  /** Make a window around `body`; closed until open(), or until start() opens what was open last time. */
  addWindow(key: string, label: string, body: HTMLElement, opts: FeatureWindowOptions): FeatureWindow {
    const was = this.places[key];
    const state: FloatState = was?.place ?? { ...opts.size, x: 0, y: 0, collapsed: false, opacity: DEFAULT_OPACITY, z: was?.z ?? 0, fit: !!opts.fit };
    // (Complete below: the window asks for its place while it is being made.)
    const w = { key, state, opts, placed: !!was?.place, since: 0 } as Win;
    let from: HTMLElement | null = null;
    const isOpen = () => win.root.isConnected;
    const front = () => {
      if (state.z === this.zTop) return;
      state.z = ++this.zTop;
      win.render();
      this.changed();
    };
    const close = () => {
      if (!isOpen()) return;
      const had = win.root.contains(document.activeElement);
      win.root.remove();
      if (had && from?.isConnected) from.focus({ preventScroll: true });
      from = null;
      this.changed();
      opts.closed?.();
    };
    const escape = (e: KeyboardEvent) => {
      e.stopPropagation(); // not also the map's Escape (clear the selection)
      if ((e.target as HTMLElement).matches('input:not([type="range"], [type="checkbox"]), select')) win.root.focus({ preventScroll: true });
      else close();
    };
    const win = new FloatWindow(key, label, state, {
      changed: () => {
        w.placed = true;
        // Where the player puts it, it may grow as tall as the screen.
        if (state.fit) state.h = window.innerHeight;
        win.render();
        this.changed();
      },
      front, close,
      moved: () => {
        this.shade();
        for (const l of this.overListeners) l();
      },
      floor: () => (w.placed ? window.innerHeight - EDGE : this.freeBounds().bottom - GAP),
      escape: opts.escape ?? escape,
    }, opts.min ?? FLOAT_MIN, opts.tools);
    win.body.append(body);
    const open = () => {
      const opening = !isOpen();
      if (opening) {
        w.since = ++this.count;
        from = document.activeElement as HTMLElement | null;
        this.floatLayer.append(win.root);
        opts.opened?.();
      }
      state.collapsed = false;
      state.z = ++this.zTop;
      win.render();
      if (opening) this.put(w);
      if (this.takeFocus) win.root.focus({ preventScroll: true });
      this.changed();
    };
    Object.assign(w, { win, open, close });
    this.windows.set(key, w);
    return { root: win.root, get isOpen() { return isOpen(); }, open, close };
  }

  isOpen(key: string): boolean {
    return !!this.windows.get(key)?.win.root.isConnected;
  }

  /** Open a window, or bring it to front if it is open; `focus`: and give it the keyboard. */
  openWindow(key: string, focus = true): void {
    const open = this.isOpen(key);
    this.takeFocus = focus && this.started;
    const how = this.toolbar.opener(key);
    if (how && !open) how();
    else this.windows.get(key)?.open();
    if (open) this.windows.get(key)?.win.flash();
    this.takeFocus = true;
  }

  /** Open but not to be seen whole: another window covers part of it, or it is folded to its title bar. */
  private buried(key: string): boolean {
    const w = this.windows.get(key);
    if (!w || !this.isOpen(key)) return false;
    return w.state.collapsed || isBuried(w.win.rect(), w.state.z, this.others(w).map((o) => ({ rect: o.win.rect(), z: o.state.z })));
  }

  private others(w: Win): Win[] {
    return [...this.windows.values()].filter((o) => o !== w && this.isOpen(o.key));
  }

  /** Put a window where the player had it, or work out where it goes. */
  private put(w: Win, others: readonly Win[] = this.others(w)): void {
    if (!w.placed) {
      const { size, min = FLOAT_MIN, side = 'left', fit } = w.opts;
      const free = this.freeBounds();
      w.state.w = size.w;
      w.state.h = size.h;
      w.state.fit = !!fit;
      let want: MinSize = fit ? { w: size.w, h: size.h } : roomySize(free, size, min);
      if (fit) {
        w.win.render();
        // What it holds now; it may grow from there to the bottom of the map.
        want = { w: size.w, h: Math.min(size.h, w.win.height()) };
      }
      const at = placeRect(want, side, free, others.map((o) => o.win.rect()), this.keepClear(), { squeeze: fit ? undefined : ROOMY_SQUEEZE * want.h, stay: this.initial.includes(w.key) });
      Object.assign(w.state, at, fit ? { h: Math.min(size.h, Math.max(at.h, free.bottom - GAP - at.y)) } : {});
      w.win.render(); // (clamp goes by the height on the screen)
    }
    w.win.clamp();
  }

  /** Place every open window the player has not placed, one after the other, as if they opened now. */
  arrange(): void {
    const open = [...this.windows.values()].filter((w) => this.isOpen(w.key));
    const there = open.filter((w) => w.placed);
    for (const w of there) w.win.clamp();
    const rank = (w: Win) => { const i = this.initial.indexOf(w.key); return i < 0 ? this.initial.length : i; };
    for (const w of open.filter((x) => !x.placed).sort((a, b) => rank(a) - rank(b) || a.since - b.since)) {
      this.put(w, there);
      there.push(w);
    }
  }

  /** Every window and tool is there: open what was open last time (on a first visit: the initial ones). */
  start(): void {
    const keys = this.saved ? Object.keys(this.saved).filter((k) => this.saved![k].open && this.windows.has(k)).sort((a, b) => this.saved![a].z - this.saved![b].z) : this.initial;
    for (const k of keys) {
      const { collapsed } = this.windows.get(k)!.state;
      this.openWindow(k);
      this.windows.get(k)!.state.collapsed = collapsed;
      this.windows.get(k)!.win.render();
    }
    this.arrange();
    this.started = true;
    this.toolbar.sync();
    try {
      localStorage.removeItem(OLD_KEY);
    } catch { /* no storage */ }
    if (!this.saved && Object.keys(this.places).length) this.changed(); // (what was kept of the old one)
  }

  /** Back to what a first visit shows: the initial windows, each where it opens by itself. */
  tidy(): void {
    for (const w of this.windows.values()) {
      w.placed = false;
      w.state.opacity = DEFAULT_OPACITY;
      w.state.collapsed = false;
      if (!this.initial.includes(w.key)) w.close();
      w.win.render();
    }
    for (const k of this.initial) if (!this.isOpen(k)) this.openWindow(k, false);
    this.arrange();
    this.changed();
  }

  /** A window opened, closed, moved or came to front. */
  private changed(): void {
    this.shade();
    if (!this.started) return;
    this.emit();
    this.toolbar.sync();
    const out: Arrangement = {};
    for (const w of this.windows.values()) out[w.key] = { open: this.isOpen(w.key), z: w.state.z, ...(w.placed ? { place: { ...w.state, v: PLACE_VERSION } } : {}) };
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(out));
    } catch {
      /* not persistent */
    }
  }

  /** Map area no bar covers, as margins from the window's edges, CSS px. (Windows do not count: the map goes on under them.) */
  freeRect(): FreeRect {
    const W = window.innerWidth;
    const H = window.innerHeight;
    const out: FreeRect = {
      left: 0,
      top: Math.max(0, this.topbar.getBoundingClientRect().bottom),
      right: Math.max(0, W - this.toolbar.root.getBoundingClientRect().left),
      bottom: Math.max(0, H - this.bottom.getBoundingClientRect().top),
    };
    // Never let the bars squeeze the map's center to nothing.
    if (H - out.top - out.bottom < H * 0.3) out.bottom = Math.max(0, H * 0.7 - out.top);
    return out;
  }

  /** The same, as edges in window coordinates. */
  private freeBounds(): Bounds {
    const f = this.freeRect();
    return { left: f.left, top: f.top, right: window.innerWidth - f.right, bottom: window.innerHeight - f.bottom };
  }
}
