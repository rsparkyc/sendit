/**
 * In-map maneuver gizmo (issue #5): handles drawn around the selected node.
 *
 *  - Six axis handles in three pairs (prograde / retrograde, normal /
 *    anti-normal, radial out / in; ICRF +x/-x, +y/-y, +z/-z for an inertial
 *    node), each pair in its own colour (palette.ts GIZMO). The "plus" handle
 *    is a filled disc, the "minus" one a ring, and each carries a text label.
 *  - Dragging a handle changes delta-v along its axis at a rate set by how far
 *    the handle is pulled from its rest point (outward adds along the handle's
 *    direction, pulling back past rest reverses): a short pull is fine
 *    control, a long one coarse.
 *  - Dragging the centre grip moves the node along the trajectory (burn time).
 *  - Each drag is one undo step (the host opens a history gesture around it).
 *
 * The handles are DOM elements over the canvas with ~44 px hit areas, driven
 * by Pointer Events only. A pointer that starts on a handle never reaches the
 * canvas, so every other touch keeps its camera behaviour.
 */
import { el } from './dom';
import { GIZMO } from './palette';

export interface GizmoHost {
  /** Delta-v of node i (m/s, in its frame) and whether its frame is inertial; null if there is no such node. */
  node(i: number): { dv: readonly number[]; t: number; inertial: boolean } | null;
  /** A drag starts (open an undo step) or ends (close it). */
  gesture(open: boolean): void;
  /** Set node i's delta-v (one coalesced undo step per drag). */
  setDv(i: number, dv: number[]): void;
  /** Mission time of the trajectory point nearest a client point, or null. */
  timeAt(x: number, y: number): number | null;
  /** Set node i's time; returns the node's index afterwards (nodes stay sorted by time). */
  setTime(i: number, t: number): number;
  /** A tap on the grip that did not move: the map handles it (select, double-tap focus) as a tap at that point. */
  tap(x: number, y: number, pointerType: string): void;
}

type Axis = 0 | 1 | 2;
interface HandleDef {
  axis: Axis;
  sign: 1 | -1;
  /** Screen angle of the handle from the node, degrees (0 = right, 90 = down). */
  angle: number;
  orbital: [string, string];
  inertial: [string, string];
}

/** Rest distance of the handles from the node, px. */
export const GIZMO_RADIUS = 68;
const DEFS: HandleDef[] = [
  { axis: 0, sign: 1, angle: -90, orbital: ['PRO', 'Prograde'], inertial: ['+X', 'ICRF +x'] },
  { axis: 0, sign: -1, angle: 90, orbital: ['RET', 'Retrograde'], inertial: ['−X', 'ICRF −x'] },
  { axis: 1, sign: 1, angle: -30, orbital: ['NRM', 'Normal'], inertial: ['+Y', 'ICRF +y'] },
  { axis: 1, sign: -1, angle: 150, orbital: ['ANT', 'Anti-normal'], inertial: ['−Y', 'ICRF −y'] },
  { axis: 2, sign: 1, angle: 30, orbital: ['OUT', 'Radial out'], inertial: ['+Z', 'ICRF +z'] },
  { axis: 2, sign: -1, angle: 210, orbital: ['IN', 'Radial in'], inertial: ['−Z', 'ICRF −z'] },
];
const AXIS_KEY = ['prograde', 'normal', 'radial'] as const;

/**
 * Delta-v rate (m/s per second) for a handle pulled `d` px along its outward
 * direction: zero inside a small dead zone, then growing with the square of the
 * pull, so 20 px is about 1 m/s per second and 120 px about 60.
 */
export function pullRate(d: number): number {
  const dead = 4;
  const a = Math.abs(d);
  if (a <= dead) return 0;
  const k = (a - dead) / 15;
  return Math.sign(d) * k * k;
}

export class ManeuverGizmo {
  readonly root: HTMLElement;
  private readonly handles: { def: HandleDef; el: HTMLElement; label: HTMLElement }[] = [];
  private readonly grip: HTMLElement;
  private node: number | null = null;
  private anchor: { x: number; y: number } | null = null;
  private inertial: boolean | null = null;
  /** The drag in progress. */
  private drag:
    | { kind: 'axis'; h: number; id: number; x0: number; y0: number; pull: number; dv: number[]; last: number; raf: number }
    | { kind: 'time'; id: number; x: number; y: number; x0: number; y0: number; moved: boolean; type: string }
    | null = null;

  constructor(private readonly host: GizmoHost) {
    this.root = el('div', { className: 'gizmo', dataset: { testid: 'gizmo' } });
    this.root.hidden = true;
    DEFS.forEach((def, idx) => {
      const key = AXIS_KEY[def.axis];
      const label = el('span', { className: 'gz-label' });
      const h = el('div', { className: `gz-handle ${def.sign > 0 ? 'plus' : 'minus'}`, dataset: { axis: key, sign: def.sign > 0 ? 'plus' : 'minus', testid: `gizmo-${key}-${def.sign > 0 ? 'plus' : 'minus'}` } }, label);
      h.setAttribute('role', 'slider');
      h.style.setProperty('--gz', GIZMO[key]);
      this.handles.push({ def, el: h, label });
      h.addEventListener('pointerdown', (e) => this.axisDown(e, idx));
      this.root.append(h);
    });
    this.grip = el('div', { className: 'gz-grip', title: 'Drag along the trajectory to move the burn', dataset: { testid: 'gizmo-time' } });
    this.grip.setAttribute('role', 'slider');
    this.grip.setAttribute('aria-label', 'Burn time: drag along the trajectory');
    this.grip.style.setProperty('--gz', GIZMO.time);
    this.grip.addEventListener('pointerdown', (e) => this.timeDown(e));
    this.root.append(this.grip);
    for (const t of [...this.handles.map((h) => h.el), this.grip]) {
      t.addEventListener('pointermove', (e) => this.move(e));
      t.addEventListener('pointerup', (e) => this.up(e));
      t.addEventListener('pointercancel', (e) => this.up(e));
      t.addEventListener('contextmenu', (e) => e.preventDefault());
    }
    this.layout();
  }

  /** Whether a drag is in progress. */
  get active(): boolean {
    return this.drag !== null;
  }

  /**
   * Called every rendered frame: the selected node index and its marker's
   * client position (null when not drawn: kept where it was while a drag or a
   * replay is in flight, hidden otherwise).
   */
  update(node: number | null, at: { x: number; y: number } | null, replayPending: boolean): void {
    if (node !== this.node && !this.drag) this.anchor = null;
    this.node = node;
    const n = node === null ? null : this.host.node(node);
    if (!n) {
      if (this.drag) this.cancelDrag();
      this.hide();
      return;
    }
    if (this.drag?.kind === 'time') at = { x: this.drag.x, y: this.drag.y };
    else if (this.drag && this.anchor) at = this.anchor;
    if (at) this.anchor = at;
    else if (!replayPending && !this.drag) this.anchor = null;
    if (!this.anchor) {
      this.hide();
      return;
    }
    if (this.inertial !== n.inertial) {
      this.inertial = n.inertial;
      for (const h of this.handles) {
        const [short, long] = n.inertial ? h.def.inertial : h.def.orbital;
        h.label.textContent = short;
        h.el.setAttribute('aria-label', `${long}: drag to change delta-v`);
        h.el.title = `${long}: drag away from the node to add delta-v, faster the further you pull`;
      }
    }
    this.root.hidden = false;
    this.root.style.transform = `translate(${this.anchor.x}px, ${this.anchor.y}px)`;
  }

  private hide(): void {
    this.root.hidden = true;
  }

  private layout(): void {
    for (const h of this.handles) {
      const a = (h.def.angle * Math.PI) / 180;
      h.el.style.left = `${GIZMO_RADIUS * Math.cos(a)}px`;
      h.el.style.top = `${GIZMO_RADIUS * Math.sin(a)}px`;
      h.el.style.transform = '';
    }
  }

  private capture(e: PointerEvent): void {
    try {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    } catch {
      /* synthetic pointers may not be capturable */
    }
  }

  private axisDown(e: PointerEvent, h: number): void {
    if (this.drag || this.node === null || (e.pointerType === 'mouse' && e.button !== 0)) return;
    const n = this.host.node(this.node);
    if (!n) return;
    e.preventDefault();
    e.stopPropagation();
    this.capture(e);
    this.host.gesture(true);
    this.drag = { kind: 'axis', h, id: e.pointerId, x0: e.clientX, y0: e.clientY, pull: 0, dv: [...n.dv], last: performance.now(), raf: 0 };
    this.handles[h].el.classList.add('dragging');
    this.root.classList.add('editing');
    const step = (): void => {
      const d = this.drag;
      if (!d || d.kind !== 'axis' || this.node === null) return;
      const now = performance.now();
      // Cap the step so a stalled frame does not jump the value.
      const dt = Math.min(0.1, (now - d.last) / 1000);
      d.last = now;
      const rate = pullRate(d.pull);
      if (rate !== 0 && dt > 0) {
        const def = this.handles[d.h].def;
        d.dv[def.axis] = Math.round((d.dv[def.axis] + def.sign * rate * dt) * 100) / 100;
        this.host.setDv(this.node, [...d.dv]);
      }
      d.raf = requestAnimationFrame(step);
    };
    this.drag.raf = requestAnimationFrame(step);
  }

  private timeDown(e: PointerEvent): void {
    if (this.drag || this.node === null || !this.anchor || (e.pointerType === 'mouse' && e.button !== 0)) return;
    e.preventDefault();
    e.stopPropagation();
    this.capture(e);
    // The edit (and its undo step) starts once the press moves past the tap slop: a tap or double tap on the grip
    // goes to the map as if the grip were not there (it covers the node marker).
    this.drag = { kind: 'time', id: e.pointerId, x: this.anchor.x, y: this.anchor.y, x0: e.clientX, y0: e.clientY, moved: false, type: e.pointerType };
  }

  private move(e: PointerEvent): void {
    const d = this.drag;
    if (!d || e.pointerId !== d.id) return;
    e.preventDefault();
    if (d.kind === 'axis') {
      const h = this.handles[d.h];
      const a = (h.def.angle * Math.PI) / 180;
      const dx = e.clientX - d.x0;
      const dy = e.clientY - d.y0;
      d.pull = dx * Math.cos(a) + dy * Math.sin(a);
      const shown = Math.max(-GIZMO_RADIUS + 22, Math.min(140, d.pull));
      h.el.style.transform = `translate(${shown * Math.cos(a)}px, ${shown * Math.sin(a)}px)`;
      return;
    }
    if (this.node === null) return;
    if (!d.moved) {
      if (Math.hypot(e.clientX - d.x0, e.clientY - d.y0) <= (d.type === 'mouse' ? 4 : 10)) return;
      d.moved = true;
      this.host.gesture(true);
      this.grip.classList.add('dragging');
      this.root.classList.add('editing');
    }
    d.x = e.clientX;
    d.y = e.clientY;
    this.root.style.transform = `translate(${d.x}px, ${d.y}px)`;
    const t = this.host.timeAt(e.clientX, e.clientY);
    const n = this.host.node(this.node);
    if (t !== null && n && Math.round(t * 10) / 10 !== n.t) this.node = this.host.setTime(this.node, Math.round(t * 10) / 10);
  }

  private up(e: PointerEvent): void {
    const d = this.drag;
    if (!d || e.pointerId !== d.id) return;
    const tap = d.kind === 'time' && !d.moved && e.type === 'pointerup';
    this.cancelDrag();
    if (tap) this.host.tap(e.clientX, e.clientY, e.pointerType);
  }

  private cancelDrag(): void {
    const d = this.drag;
    if (!d) return;
    if (d.kind === 'axis') cancelAnimationFrame(d.raf);
    this.drag = null;
    for (const h of this.handles) h.el.classList.remove('dragging');
    this.grip.classList.remove('dragging');
    this.root.classList.remove('editing');
    this.layout();
    if (d.kind === 'axis' || d.moved) this.host.gesture(false);
  }
}
