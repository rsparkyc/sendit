/**
 * In-map maneuver gizmo (issue #5): handles drawn around the selected node.
 *
 *  - Six axis handles in three pairs (prograde / retrograde, normal /
 *    anti-normal, radial out / in; ICRF +x/-x, +y/-y, +z/-z for an inertial
 *    node), each pair in its own color (palette.ts GIZMO). In an orbital
 *    frame each handle shows a navball-style marker (drawn here, original
 *    SVG): prograde a circle with three ticks, retrograde a circle with an X
 *    (yellow-green), normal / anti-normal triangles (magenta), radial out /
 *    in a circle with outward / inward ticks (cyan). A node relative to the ground (ground.ts) has the same six, along its
 *    velocity over the turning surface. In the inertial frame the
 *    handles carry text labels (+X .. -Z): a filled disc for plus, a ring for minus.
 *  - Dragging a handle changes delta-v along its axis at a rate set by how far
 *    the handle is pulled from its rest point (outward adds along the handle's
 *    direction, pulling back past rest reverses): a short pull is fine
 *    control, a long one coarse.
 *  - Dragging the center grip moves the node along the flight without its burn (burn time; burn-way.ts).
 *  - Each drag is one undo step (the host opens a history gesture around it).
 *
 * Handles sit along the burn's real axes (issue #75): main.ts projects the
 * node's three axes (the frame its delta-v is applied in) with the live camera
 * every frame and passes them to update(); layoutHandles() turns them into
 * handle spots. An axis seen end-on keeps a minimum length, its two ends get a
 * depth cue (the end toward the camera is bright and on top, the far end dim
 * and small), and handles are pushed apart so no two hit areas overlap.
 *
 * The handles are DOM elements over the canvas with ~44 px hit areas, driven
 * by Pointer Events only. A pointer that starts on a handle never reaches the
 * canvas, so every other touch keeps its camera behavior.
 */
import { el } from './dom';
import { GIZMO } from './palette';
import type { Slide } from './path-drag';

export interface GizmoHost {
  /** A right click on it: for the marker underneath. */
  menu(x: number, y: number): void;
  /**
   * Delta-v of node i (m/s, in its frame) and whether its frame is inertial; `ground`: it is given relative to a turning
   * surface (ground.ts). Null if there is no such node.
   */
  node(i: number): { dv: readonly number[]; t: number; inertial: boolean; ground?: boolean; precision?: number; /** Speed over the ground after the burn, for a node relative to it. */ groundSpeed?: string; /** While its time is dragged: when it ignites and where. */ sliding?: string } | null;
  /** A drag starts (open an undo step) or ends (close it). */
  gesture(open: boolean): void;
  /** Set node i's delta-v (one coalesced undo step per drag). */
  setDv(i: number, dv: number[]): void;
  /**
   * Mission time of the trajectory point nearest a client point, or null. With `drag` (the node's current time and
   * the previous pointer position), only the stretch of path near that time is searched, so a drag slides the node
   * continuously and never jumps to another revolution drawn nearby. `at` is that point's client position (null when
   * there is none): during a drag the gizmo is drawn there, on the line, wherever the pointer wanders, also behind a body.
   * `slide`: what this drag has done so far (path-drag.ts), the host's to change.
   */
  timeAt(x: number, y: number, drag?: { t: number; px: number; py: number; slide: Slide }): { t: number; at: { x: number; y: number } | null } | null;
  /**
   * Client position at mission time t of the way the node slides along (the point timeAt would pick), or null when it is
   * not drawn there. During a time drag the grip is redrawn there every frame, as the camera may move. `hidden`: it is
   * behind a body there, and the gizmo is dimmed.
   */
  pathAt?(t: number): { x: number; y: number; hidden?: boolean } | null;
  /** Set node i's time; returns the node's index afterwards (nodes stay sorted by time). */
  setTime(i: number, t: number): number;
  /** An axis drag of node i starts (null: it ends). The node's place on the trajectory does not change while only its delta-v does. */
  pin?(i: number | null): void;
  /** A tap on the grip that did not move: the map handles it (select, double-tap focus) as a tap at that point. `at`: its pointerup's Event.timeStamp. */
  tap(x: number, y: number, pointerType: string, at: number): void;
  /** Camera distance now (m): a time drag notices a zoom by it. */
  distance?(): number;
  /** The wheel turned during a drag, over anything but the map: zoom as the map does. */
  wheel?(e: WheelEvent): void;
}

type Axis = 0 | 1 | 2;
interface HandleDef {
  axis: Axis;
  sign: 1 | -1;
  /** Fallback screen angle, degrees (0 = right, 90 = down): used while the axes are unknown, and blended in as an axis turns end-on. */
  angle: number;
  orbital: [string, string];
  inertial: [string, string];
}

/** Rest distance of the handles from the node, px, for an axis lying flat on the screen. */
export const GIZMO_RADIUS = 76;
/** Shortest distance of a handle from the node (an axis seen end-on), px: clear of the 44 px grip. */
export const GIZMO_MIN_RADIUS = 50;
/** Least distance between two handle centers, px: 44 px round hit areas never overlap. */
export const GIZMO_SEPARATION = 48;
const DEFS: HandleDef[] = [
  { axis: 0, sign: 1, angle: -90, orbital: ['PRO', 'Prograde'], inertial: ['+X', 'ICRF +x'] },
  { axis: 0, sign: -1, angle: 90, orbital: ['RET', 'Retrograde'], inertial: ['−X', 'ICRF −x'] },
  { axis: 1, sign: 1, angle: -30, orbital: ['NRM', 'Normal'], inertial: ['+Y', 'ICRF +y'] },
  { axis: 1, sign: -1, angle: 150, orbital: ['ANT', 'Anti-normal'], inertial: ['−Y', 'ICRF −y'] },
  { axis: 2, sign: 1, angle: 30, orbital: ['OUT', 'Radial out'], inertial: ['+Z', 'ICRF +z'] },
  { axis: 2, sign: -1, angle: 210, orbital: ['IN', 'Radial in'], inertial: ['−Z', 'ICRF −z'] },
];
const AXIS_KEY = ['prograde', 'normal', 'radial'] as const;

const SVG_NS = 'http://www.w3.org/2000/svg';
/**
 * Navball-style markers, in a 24 x 24 box drawn in currentColor, handle order (prograde, retrograde, normal,
 * anti-normal, radial out, radial in). Original drawings that follow the familiar conventions.
 */
const ICONS: string[] = [
  // Prograde: a ring with a center dot and three ticks (up, left, right).
  '<circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.3" class="f"/><path d="M12 7V2.5M7 12H2.5M17 12h4.5"/>',
  // Retrograde: a ring crossed by an X, three ticks (down-left, down-right, up).
  '<circle cx="12" cy="12" r="5.5"/><path d="M8.1 8.1l7.8 7.8M15.9 8.1l-7.8 7.8M12 6.5V2.5M8.1 15.9l-3.2 3.2M15.9 15.9l3.2 3.2"/>',
  // Normal: a triangle, point up, with a center dot.
  '<path d="M12 4L20 18H4Z"/><circle cx="12" cy="13.3" r="1.3" class="f"/>',
  // Anti-normal: a triangle, point down, with ticks out of its corners.
  '<path d="M12 18L5.5 7h13Z"/><path d="M12 18v3.5M5.5 7L2.5 4.5M18.5 7l3-2.5"/>',
  // Radial out: a ring with a center dot and four ticks pointing out.
  '<circle cx="12" cy="12" r="4.5"/><circle cx="12" cy="12" r="1.3" class="f"/><path d="M15.2 8.8l3.5-3.5M8.8 8.8L5.3 5.3M8.8 15.2l-3.5 3.5M15.2 15.2l3.5 3.5"/>',
  // Radial in: a wide ring with four ticks pointing in toward the center.
  '<circle cx="12" cy="12" r="8"/><path d="M17.7 6.3l-3 3M6.3 6.3l3 3M6.3 17.7l3-3M17.7 17.7l-3 3"/>',
];

function icon(idx: number): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'gz-icon');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = ICONS[idx];
  return svg;
}

type V3 = [number, number, number];

/**
 * The node's burn axes in ICRF: rows are the directions its delta-v
 * components act along. Orbital frame (prograde, normal, radial-out) from the
 * spacecraft state relative to the reference body, built exactly as the
 * physics builds the thrust direction (core/src/spacecraft.rs): prograde =
 * v/|v|, normal = r x v / |r x v|, radial-out = prograde x normal. Inertial:
 * ICRF x, y, z. Null when the orbital frame is undefined. Display only.
 */
export function burnAxes(inertial: boolean, sc?: ArrayLike<number>, body?: ArrayLike<number>): [V3, V3, V3] | null {
  if (inertial) return [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  if (!sc || !body) return null;
  const rx = sc[0] - body[0], ry = sc[1] - body[1], rz = sc[2] - body[2];
  const vx = sc[3] - body[3], vy = sc[4] - body[4], vz = sc[5] - body[5];
  const v = Math.hypot(vx, vy, vz);
  const nx = ry * vz - rz * vy, ny = rz * vx - rx * vz, nz = rx * vy - ry * vx;
  const nn = Math.hypot(nx, ny, nz);
  if (!(v > 0) || !(nn > 0)) return null;
  const p: V3 = [vx / v, vy / v, vz / v];
  const n: V3 = [nx / nn, ny / nn, nz / nn];
  const o: V3 = [p[1] * n[2] - p[2] * n[1], p[2] * n[0] - p[0] * n[2], p[0] * n[1] - p[1] * n[0]];
  return [p, n, o];
}

/**
 * One burn axis as the camera sees it: (x, y) the screen direction of the
 * axis's plus end (y down; any length, normalized here), z its component
 * toward the camera (-1..1, unit axis).
 */
export interface ScreenAxis {
  x: number;
  y: number;
  z: number;
}

/** A handle's place: offset from the node (px, y down) and how much its end faces the camera (-1 away .. 1 toward). */
export interface HandleSpot {
  x: number;
  y: number;
  facing: number;
}

/**
 * Handle spots for the three projected axes, in handle order (prograde +, -,
 * normal +, -, radial +, -). Each pair sits at +-r along its axis's on-screen
 * direction, r shrinking from GIZMO_RADIUS (axis flat on screen) to
 * GIZMO_MIN_RADIUS (end-on). As an axis turns end-on its direction blends
 * toward a fixed fallback angle (so it does not spin on tiny camera moves),
 * and pairs that crowd each other are pushed apart (each pair stays
 * symmetric about the node) until all handles are GIZMO_SEPARATION apart.
 * Pure and deterministic.
 */
export function layoutHandles(axes: readonly ScreenAxis[] | null): HandleSpot[] {
  const p: [number, number][] = [];
  const facing: number[] = [];
  for (let a = 0; a < 3; a++) {
    const fa = (DEFS[2 * a].angle * Math.PI) / 180;
    const ax = axes?.[a];
    let dx = Math.cos(fa), dy = Math.sin(fa);
    let flat = 1;
    let z = 0;
    if (ax) {
      z = Math.max(-1, Math.min(1, ax.z));
      flat = Math.sqrt(Math.max(0, 1 - z * z));
      const l = Math.hypot(ax.x, ax.y);
      // Weight of the real direction: 1 once the axis is 12 degrees or more off the line of sight, 0 end-on.
      const w = l > 1e-9 ? Math.min(1, flat / 0.2) : 0;
      if (w > 0) {
        const bx = w * (ax.x / l) + (1 - w) * dx, by = w * (ax.y / l) + (1 - w) * dy;
        const bl = Math.hypot(bx, by);
        if (bl > 1e-9) {
          dx = bx / bl;
          dy = by / bl;
        }
      }
    }
    const r = GIZMO_MIN_RADIUS + (GIZMO_RADIUS - GIZMO_MIN_RADIUS) * flat;
    p.push([dx * r, dy * r]);
    facing.push(z);
  }
  // Push crowded handles apart: the six points are +-p[a]; a push on a minus end moves p[a] the other way.
  for (let it = 0; it < 60; it++) {
    let moved = false;
    for (let i = 0; i < 6; i++) {
      for (let j = i + 1; j < 6; j++) {
        const ai = i >> 1, aj = j >> 1;
        if (ai === aj) continue;
        const si = i & 1 ? -1 : 1, sj = j & 1 ? -1 : 1;
        let ex = si * p[ai][0] - sj * p[aj][0];
        let ey = si * p[ai][1] - sj * p[aj][1];
        let d = Math.hypot(ex, ey);
        if (d >= GIZMO_SEPARATION) continue;
        if (d < 1e-6) {
          // Coincident: split along the perpendicular of the first one.
          const l = Math.hypot(p[ai][0], p[ai][1]) || 1;
          ex = -p[ai][1] / l;
          ey = p[ai][0] / l;
          d = 0;
        } else {
          ex /= d;
          ey /= d;
        }
        const push = (GIZMO_SEPARATION - d) / 2 + 0.01;
        p[ai][0] += si * ex * push;
        p[ai][1] += si * ey * push;
        p[aj][0] -= sj * ex * push;
        p[aj][1] -= sj * ey * push;
        moved = true;
      }
    }
    for (const q of p) {
      const l = Math.hypot(q[0], q[1]);
      if (l < GIZMO_MIN_RADIUS) {
        const k = l > 1e-9 ? GIZMO_MIN_RADIUS / l : 0;
        if (k) {
          q[0] *= k;
          q[1] *= k;
        } else q[0] = GIZMO_MIN_RADIUS;
        moved = true;
      }
    }
    if (!moved) break;
  }
  const out: HandleSpot[] = [];
  for (let a = 0; a < 3; a++) {
    out.push({ x: p[a][0], y: p[a][1], facing: facing[a] });
    out.push({ x: -p[a][0], y: -p[a][1], facing: -facing[a] });
  }
  return out;
}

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
  private readonly prec: HTMLElement;
  /** A faint line per axis through the node, minus end to plus end. */
  private readonly lines: HTMLElement[] = [];
  /** Where the handles are (offsets from the node, px), from the last projected axes. */
  private spots: HandleSpot[] = layoutHandles(null);
  private spotsKey = '';
  private node: number | null = null;
  private anchor: { x: number; y: number } | null = null;
  /** The frame the handles are labeled for. */
  private labeled: string | null = null;
  /** The drag in progress. */
  private drag:
    | { kind: 'axis'; h: number; id: number; x0: number; y0: number; pull: number; dv: number[]; last: number; raf: number }
    | { kind: 'time'; id: number; x: number; y: number; px: number; py: number; x0: number; y0: number; moved: boolean; type: string; ox: number; oy: number; dist: number; zoomed: boolean; slide: Slide }
    | null = null;

  constructor(private readonly host: GizmoHost) {
    this.root = el('div', { className: 'gizmo', dataset: { testid: 'gizmo' } });
    this.root.hidden = true;
    this.root.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      if (!this.drag) host.menu(e.clientX, e.clientY);
    });
    for (let a = 0; a < 3; a++) {
      const line = el('div', { className: 'gz-axis' });
      line.style.setProperty('--gz', GIZMO[AXIS_KEY[a]]);
      this.lines.push(line);
      this.root.append(line);
    }
    DEFS.forEach((def, idx) => {
      const key = AXIS_KEY[def.axis];
      const label = el('span', { className: 'gz-label' });
      const h = el('div', { className: `gz-handle ${def.sign > 0 ? 'plus' : 'minus'}`, dataset: { axis: key, sign: def.sign > 0 ? 'plus' : 'minus', testid: `gizmo-${key}-${def.sign > 0 ? 'plus' : 'minus'}` } }, label);
      h.append(icon(idx));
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
    // The burn's 1σ execution error (issue #165), and the ground speed it leaves (#214), under the grip.
    this.prec = el('div', { className: 'gz-prec', dataset: { testid: 'gizmo-precision' } });
    this.root.append(this.prec);
    for (const t of [...this.handles.map((h) => h.el), this.grip]) {
      t.addEventListener('pointermove', (e) => this.move(e));
      t.addEventListener('pointerup', (e) => this.up(e));
      t.addEventListener('pointercancel', (e) => this.up(e));
      t.addEventListener('lostpointercapture', (e) => this.up(e)); // after a pointerup the drag is already over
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
   * replay is in flight, hidden otherwise), and the node's three burn axes as
   * the camera sees them (null: unknown, the handles keep their last places).
   * The handles hold still during a drag.
   */
  update(node: number | null, at: { x: number; y: number } | null, replayPending: boolean, axes: readonly ScreenAxis[] | null = null): void {
    if (node !== this.node && !this.drag) this.anchor = null;
    this.node = node;
    const n = node === null ? null : this.host.node(node);
    if (!n) {
      if (this.drag) this.cancelDrag();
      this.hide();
      return;
    }
    if (this.drag?.kind === 'time') {
      const d = this.drag;
      if (this.zoomedFrom(d.dist)) d.zoomed = true;
      const p = d.moved || d.zoomed ? this.host.pathAt?.(n.t) : null;
      if (p) {
        this.root.classList.toggle('behind', !!p.hidden);
        d.x = p.x;
        d.y = p.y;
      }
      at = { x: d.x, y: d.y };
    }
    // An axis drag follows the node's marker (the host keeps it pinned to its place on the line); the last place
    // only while the marker is not drawn.
    else if (this.drag && !at && this.anchor) at = this.anchor;
    if (at) this.anchor = at;
    else if (!replayPending && !this.drag) this.anchor = null;
    if (!this.anchor) {
      this.hide();
      return;
    }
    const kind = n.inertial ? 'inertial' : n.ground ? 'ground' : 'orbital';
    if (this.labeled !== kind) {
      this.labeled = kind;
      this.root.classList.toggle('orbital', !n.inertial);
      for (const h of this.handles) {
        const [short, long] = n.inertial ? h.def.inertial : h.def.orbital;
        h.label.textContent = short;
        const name = n.ground ? `${long} over the ground` : long;
        h.el.setAttribute('aria-label', `${name}: drag to change delta-v`);
        h.el.title = `${name}: drag away from the node to add delta-v, faster the further you pull`;
      }
    }
    if (axes && !this.drag) {
      this.spots = layoutHandles(axes);
      this.layout();
    }
    const pt = [n.sliding ?? '', n.precision === undefined ? '' : `±${n.precision < 10 ? n.precision.toPrecision(2) : n.precision.toFixed(0)} m/s 1σ`, n.groundSpeed ? `ground ${n.groundSpeed}` : ''].filter(Boolean).join('\n');
    if (this.prec.textContent !== pt) this.prec.textContent = pt;
    this.prec.hidden = !pt;
    this.root.hidden = false;
    this.root.style.transform = `translate(${this.anchor.x}px, ${this.anchor.y}px)`;
  }

  private hide(): void {
    this.root.hidden = true;
  }

  /** Handle offsets from the node (px) as laid out now, in handle order; for tests. */
  get handleSpots(): readonly HandleSpot[] {
    return this.spots;
  }

  /** What the gizmo covers, as boxes (client px): each handle, and the text under the grip. */
  boxes(): { x: number; y: number; w: number; h: number }[] {
    if (this.root.hidden || !this.anchor) return [];
    const { x, y } = this.anchor;
    const out = this.spots.map((q) => ({ x: x + q.x - 17, y: y + q.y - 17, w: 34, h: 34 }));
    if (!this.prec.hidden) {
      const lines = (this.prec.textContent ?? '').split('\n'), w = 6.7 * Math.max(...lines.map((l) => l.length));
      out.push({ x: x - w / 2, y: y + 24, w, h: 14.3 * lines.length });
    }
    return out;
  }

  private layout(): void {
    const key = this.spots.map((q) => `${q.x.toFixed(1)},${q.y.toFixed(1)},${q.facing.toFixed(2)}`).join(' ');
    if (key === this.spotsKey && !this.drag) {
      for (const h of this.handles) h.el.style.transform = '';
      this.lines.forEach((_, a) => this.drawLine(a, this.spots[2 * a], this.spots[2 * a + 1]));
      return;
    }
    this.spotsKey = key;
    this.handles.forEach((h, i) => {
      const q = this.spots[i];
      h.el.style.left = `${q.x}px`;
      h.el.style.top = `${q.y}px`;
      h.el.style.transform = '';
      // Depth cue: the end toward the camera bright, full size and on top; the far end dim and smaller.
      const f = q.facing;
      h.el.style.setProperty('--gz-op', (0.72 + 0.28 * f).toFixed(2));
      h.el.style.setProperty('--gz-scale', (0.9 + 0.12 * f).toFixed(2));
      h.el.style.zIndex = String(2 + Math.round(f * 2));
      h.el.dataset.facing = f > 0.5 ? 'toward' : f < -0.5 ? 'away' : 'side';
    });
    this.lines.forEach((_, a) => this.drawLine(a, this.spots[2 * a], this.spots[2 * a + 1]));
  }

  /** Axis a's line from one end to the other (offsets from the node, px). */
  private drawLine(a: number, p: { x: number; y: number }, m: { x: number; y: number }): void {
    const line = this.lines[a];
    const cx = (p.x + m.x) / 2, cy = (p.y + m.y) / 2;
    line.style.width = `${Math.hypot(p.x - m.x, p.y - m.y)}px`;
    line.style.transform = `translate(${cx}px, ${cy}px) translate(-50%, -50%) rotate(${Math.atan2(p.y - m.y, p.x - m.x)}rad)`;
  }

  private capture(e: PointerEvent): void {
    try {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    } catch {
      /* synthetic pointers may not be capturable */
    }
  }

  /** The wheel during a drag: the pointer is mostly over the held handle, which would swallow the zoom. */
  private readonly wheel = (e: WheelEvent): void => {
    if (e.target instanceof HTMLCanvasElement) return; // the map's own
    e.stopPropagation();
    this.host.wheel?.(e);
  };

  /** Whether the view was zoomed since the camera distance was `dist` (the last bit of its smoothing does not count). */
  private zoomedFrom(dist: number): boolean {
    return Math.abs((this.host.distance?.() ?? dist) - dist) > 2e-3 * dist;
  }

  private listenWheel(on: boolean): void {
    if (on) window.addEventListener('wheel', this.wheel, { capture: true, passive: false });
    else window.removeEventListener('wheel', this.wheel, { capture: true });
  }

  private axisDown(e: PointerEvent, h: number): void {
    if (this.drag || this.node === null || (e.pointerType === 'mouse' && e.button !== 0)) return;
    const n = this.host.node(this.node);
    if (!n) return;
    e.preventDefault();
    e.stopPropagation();
    this.capture(e);
    this.host.pin?.(this.node);
    this.host.gesture(true);
    this.drag = { kind: 'axis', h, id: e.pointerId, x0: e.clientX, y0: e.clientY, pull: 0, dv: [...n.dv], last: performance.now(), raf: 0 };
    this.listenWheel(true);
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
    this.drag = { kind: 'time', id: e.pointerId, x: this.anchor.x, y: this.anchor.y, px: e.clientX, py: e.clientY, x0: e.clientX, y0: e.clientY, moved: false, type: e.pointerType, ox: 0, oy: 0, dist: this.host.distance?.() ?? 0, zoomed: false, slide: { dir: 0, back: 0 } };
    this.listenWheel(true);
  }

  private move(e: PointerEvent): void {
    const d = this.drag;
    if (!d || e.pointerId !== d.id) return;
    // Let go while another button is held (a pressed scroll wheel): that comes as a move, not as a pointerup.
    if (e.pointerType === 'mouse' && !(e.buttons & 1)) {
      this.up(e);
      return;
    }
    e.preventDefault();
    if (d.kind === 'axis') {
      // The pull is measured along the handle's outward direction on screen (from the node through the handle).
      const h = this.handles[d.h];
      const q = this.spots[d.h];
      const l = Math.hypot(q.x, q.y) || 1;
      const ux = q.x / l, uy = q.y / l;
      const dx = e.clientX - d.x0;
      const dy = e.clientY - d.y0;
      d.pull = dx * ux + dy * uy;
      const shown = Math.max(-l + 22, Math.min(140, d.pull));
      h.el.style.transform = `translate(${shown * ux}px, ${shown * uy}px)`;
      // The handle's axis line stretches (or shrinks) with it, so the handle stays at the end of its line.
      const end = { x: q.x + shown * ux, y: q.y + shown * uy };
      const other = this.spots[d.h ^ 1];
      const a = h.def.axis;
      if (d.h === 2 * a) this.drawLine(a, end, other);
      else this.drawLine(a, other, end);
      return;
    }
    if (this.node === null) return;
    if (!d.moved) {
      if (Math.hypot(e.clientX - d.x0, e.clientY - d.y0) <= (d.type === 'mouse' ? 4 : 10)) return;
      d.moved = true;
      this.host.gesture(true);
      this.grip.classList.add('dragging');
      this.root.classList.add('editing');
      // The burn's middle is a little off the way it slides along, which is that without the burn: the grip goes over to it
      // where it stands in time, and moves from there as the pointer does.
      const n = this.host.node(this.node), p = n && this.host.pathAt?.(n.t);
      if (p) {
        d.ox = p.x - d.x;
        d.oy = p.y - d.y;
        d.x = p.x;
        d.y = p.y;
      }
    }
    // A zoom moved the line away from the pointer: carry on from where the grip is now, as if it were pressed again there.
    if (this.zoomedFrom(d.dist)) {
      d.dist = this.host.distance?.() ?? d.dist;
      d.zoomed = true;
      d.ox = d.x - d.px;
      d.oy = d.y - d.py;
    }
    const n = this.host.node(this.node);
    // Every place the pointer has been at since the last frame: where it turned at a limb tells which way the node goes on (path-drag.ts).
    const seen = n ? e.getCoalescedEvents?.() ?? [] : [];
    let t = n?.t, hit: ReturnType<GizmoHost['timeAt']> = null;
    for (const p of seen.length ? seen : [e]) {
      const prev = { x: d.px + d.ox, y: d.py + d.oy };
      d.px = p.clientX;
      d.py = p.clientY;
      const h = this.host.timeAt(d.px + d.ox, d.py + d.oy, t === undefined ? undefined : { t, px: prev.x, py: prev.y, slide: d.slide });
      if (h) [hit, t] = [h, h.t];
    }
    // The gizmo is drawn at the chosen point on the trajectory, not under the pointer: it slides along the line at
    // once, before the edited plan's replay lands.
    if (hit?.at) {
      d.x = hit.at.x;
      d.y = hit.at.y;
      this.root.style.transform = `translate(${d.x}px, ${d.y}px)`;
    }
    if (hit && n && Math.round(hit.t * 10) / 10 !== n.t) this.node = this.host.setTime(this.node, Math.round(hit.t * 10) / 10);
  }

  private up(e: PointerEvent): void {
    const d = this.drag;
    if (!d || e.pointerId !== d.id) return;
    const tap = d.kind === 'time' && !d.moved && e.type === 'pointerup';
    this.cancelDrag();
    if (tap) this.host.tap(e.clientX, e.clientY, e.pointerType, e.timeStamp);
  }

  private cancelDrag(): void {
    const d = this.drag;
    if (!d) return;
    if (d.kind === 'axis') cancelAnimationFrame(d.raf);
    this.drag = null;
    this.listenWheel(false);
    for (const h of this.handles) h.el.classList.remove('dragging');
    this.grip.classList.remove('dragging');
    this.root.classList.remove('editing', 'behind');
    this.layout();
    if (d.kind === 'axis' || d.moved) this.host.gesture(false);
    if (d.kind === 'axis') this.host.pin?.(null);
  }
}
