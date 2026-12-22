/**
 * Pointer input on the 3D map, for mouse, pen and touch alike (Pointer Events):
 *
 *  - one-finger / left-button drag orbits the camera, with modest inertia
 *    after a fling (none under prefers-reduced-motion);
 *  - two-finger pinch zooms; two-finger drag tilts (vertical) and turns
 *    (horizontal) — the camera orbits a focus, so there is nothing to pan;
 *  - a right-button drag orbits too; a right click that did not move (or a Mac's Ctrl+click or two-finger click) reports
 *    `menu`, and the browser's own menu never opens on the map;
 *  - wheel and trackpad pinch (wheel + ctrlKey) zoom;
 *  - a tap or click that did not move reports `tap`; the second of two quick
 *    taps at the same spot reports `doubleTap` instead (never a second `tap`).
 *    A press that moved beyond the slop is a camera drag and reports nothing.
 *    Taps are timed by their events' timestamps (when the input happened), not
 *    by when the handlers ran: the first tap of a double tap can start work
 *    (selecting a node rebuilds its editor and redraws the map) that delays the
 *    handling of the second, which must not turn a double tap into two taps.
 *
 * The canvas has `touch-action: none`, so the browser neither scrolls nor
 * zooms the page while a finger is on the map; pinch-zoom of the page stays
 * available everywhere else (the viewport is not locked).
 */

import { isDoubleTap } from './pick';

export interface MapInputHandlers {
  rotate(dAz: number, dEl: number): void;
  zoom(factor: number): void;
  fling(vAz: number, vEl: number): void;
  stop(): void;
  tap(x: number, y: number, pointerType: string): void;
  doubleTap(x: number, y: number, pointerType: string): void;
  /** A right click that did not move. */
  menu(x: number, y: number, pointerType: string): void;
  /** Any interaction (redraw needed). */
  changed(): void;
}

const ROT = 0.005; // rad per px
const TAP_SLOP = { mouse: 4, pen: 8, touch: 12 } as Record<string, number>;

interface Pt {
  x: number;
  y: number;
  type: string;
}

export class MapInput {
  private readonly pts = new Map<number, Pt>();
  private drag: { x0: number; y0: number; t0: number; moved: boolean; type: string; menu: boolean } | null = null;
  private pinch: { dist: number; mx: number; my: number } | null = null;
  private samples: { t: number; dAz: number; dEl: number }[] = [];
  private lastTap: { t: number; x: number; y: number } | null = null;

  constructor(private readonly el: HTMLElement, private readonly h: MapInputHandlers) {
    el.addEventListener('pointerdown', (e) => this.down(e));
    el.addEventListener('pointermove', (e) => this.move(e));
    el.addEventListener('pointerup', (e) => this.up(e));
    el.addEventListener('pointercancel', (e) => this.cancel(e));
    el.addEventListener('lostpointercapture', (e) => this.cancel(e));
    el.addEventListener('wheel', (e) => this.wheel(e), { passive: false });
    // Safari's own pinch gesture events: keep them off the map.
    for (const t of ['gesturestart', 'gesturechange', 'gestureend']) el.addEventListener(t, (e) => e.preventDefault());
    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      if (this.drag) this.drag.menu = true; // on a Mac it comes with the press: Ctrl+click, two-finger click
    });
  }

  private down(e: PointerEvent): void {
    if (e.pointerType === 'mouse' && e.button !== 0 && e.button !== 2) return;
    try {
      this.el.setPointerCapture(e.pointerId);
    } catch {
      /* synthetic pointers may not be capturable */
    }
    this.pts.set(e.pointerId, { x: e.clientX, y: e.clientY, type: e.pointerType });
    this.h.stop();
    this.samples = [];
    if (this.pts.size === 1) {
      this.drag = { x0: e.clientX, y0: e.clientY, t0: e.timeStamp, moved: false, type: e.pointerType, menu: e.button === 2 };
      this.pinch = null;
    } else if (this.pts.size === 2) {
      if (this.drag) this.drag.moved = true; // a second finger is never a tap
      this.pinch = this.pinchState();
    }
  }

  private pinchState(): { dist: number; mx: number; my: number } {
    const [a, b] = [...this.pts.values()];
    return { dist: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
  }

  private move(e: PointerEvent): void {
    const p = this.pts.get(e.pointerId);
    if (!p) return;
    const dx = e.clientX - p.x;
    const dy = e.clientY - p.y;
    p.x = e.clientX;
    p.y = e.clientY;
    if (this.pts.size === 1 && this.drag) {
      if (!this.drag.moved && Math.hypot(e.clientX - this.drag.x0, e.clientY - this.drag.y0) > (TAP_SLOP[this.drag.type] ?? 8)) this.drag.moved = true;
      if (!this.drag.moved) return;
      const dAz = -dx * ROT;
      const dEl = dy * ROT;
      this.h.rotate(dAz, dEl);
      const now = performance.now();
      this.samples.push({ t: now, dAz, dEl });
      while (this.samples.length && now - this.samples[0].t > 80) this.samples.shift();
      this.h.changed();
    } else if (this.pts.size === 2 && this.pinch) {
      const q = this.pinchState();
      this.h.zoom(this.pinch.dist / q.dist);
      // Two-finger drag: vertical tilts, horizontal turns.
      this.h.rotate(-(q.mx - this.pinch.mx) * ROT, (q.my - this.pinch.my) * ROT);
      this.pinch = q;
      this.h.changed();
    }
  }

  private up(e: PointerEvent): void {
    if (!this.pts.has(e.pointerId)) return;
    this.pts.delete(e.pointerId);
    if (this.pts.size === 1) {
      // Pinch ended with one finger still down: continue as a drag from here, never a tap.
      const [rest] = [...this.pts.values()];
      this.drag = { x0: rest.x, y0: rest.y, t0: e.timeStamp, moved: true, type: rest.type, menu: false };
      this.pinch = null;
      return;
    }
    if (this.pts.size > 0) return;
    const d = this.drag;
    this.drag = null;
    this.pinch = null;
    if (!d) return;
    if (!d.moved) {
      if (d.menu) this.h.menu(e.clientX, e.clientY, e.pointerType);
      else if (e.timeStamp - d.t0 < 600) this.tapAt(e.clientX, e.clientY, e.pointerType, e.timeStamp);
      return;
    }
    this.lastTap = null; // a drag between two taps breaks a double tap
    // Fling: mean angular velocity over the last 80 ms of the drag.
    const s = this.samples;
    if (s.length >= 2) {
      const span = (s[s.length - 1].t - s[0].t) / 1000;
      if (span > 0.008 && performance.now() - s[s.length - 1].t < 60) {
        const az = s.slice(1).reduce((a, x) => a + x.dAz, 0) / span;
        const el = s.slice(1).reduce((a, x) => a + x.dEl, 0) / span;
        this.h.fling(az * 0.6, el * 0.6);
      }
    }
    this.samples = [];
    this.h.changed();
  }

  /**
   * A tap at a client point: `tap`, or `doubleTap` if it is the second of two quick taps there. Also used for taps
   * on overlays that stand on the map (the maneuver gizmo's grip), so a double tap across the two still counts.
   * `at` is the timestamp of the event that ended the tap (Event.timeStamp of its pointerup).
   */
  tapAt(x: number, y: number, pointerType: string, at: number): void {
    if (isDoubleTap(this.lastTap, at, x, y)) {
      this.lastTap = null;
      this.h.doubleTap(x, y, pointerType);
    } else {
      this.lastTap = { t: at, x, y };
      this.h.tap(x, y, pointerType);
    }
  }

  private cancel(e: PointerEvent): void {
    if (!this.pts.has(e.pointerId)) return;
    this.pts.delete(e.pointerId);
    if (this.pts.size === 0) {
      this.drag = null;
      this.pinch = null;
    }
  }

  /** Wheel or trackpad pinch: zoom. Also for a wheel turned over a gizmo handle while it is dragged. */
  wheel(e: WheelEvent): void {
    e.preventDefault();
    const dy = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY;
    this.h.zoom(Math.exp(dy * (e.ctrlKey ? 0.01 : 0.0015)));
    this.h.changed();
  }
}

/**
 * Index of the point nearest (x, y) within `radius` px, or -1. `at(i, out)`
 * projects point i to the screen and returns false if it is not visible.
 */
export function nearestOnScreen(count: number, at: (i: number, out: { x: number; y: number }) => boolean, x: number, y: number, radius: number): number {
  let best = radius * radius;
  let bi = -1;
  const p = { x: 0, y: 0 };
  for (let i = 0; i < count; i++) {
    if (!at(i, p)) continue;
    const d2 = (p.x - x) ** 2 + (p.y - y) ** 2;
    if (d2 < best) {
      best = d2;
      bi = i;
    }
  }
  return bi;
}
