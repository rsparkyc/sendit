/**
 * The virtual orbit (virtual-orbit.ts, #265) on the map: its line, its craft, and while it is being shaped its handles
 * (virtual-drag.ts), which work as a burn's do: hold one and pull, its value beside it. It holds the one orbit there is
 * and keeps it across reloads.
 *
 * Over the ground of its body an orbit that stays over one place is no line but a marker there, with a thin line down to
 * the ground; that can be dragged along the equator also while the orbit is not being shaped.
 *
 * A drag is worked out once per frame drawn, from where the pointer and the camera are then. So the handle stays under
 * the pointer also while the view is zoomed, and the rest of the app hears of a change no more often than it draws.
 */
import './virtual.css';
import { el, setText } from './dom';
import { fmtAngle } from './numfmt';
import { MAP } from './palette';
import { BODIES, bodyIndex } from './physics';
import { span } from './readouts';
import type { TrackedTarget } from './target';
import { virtualTarget } from './target-now';
import { bodyRadius, changeFrom, fromCenter } from './units';
import { HELD, anchor, dragTo, grab, project, spreadOut, viewOf, type Grab, type Pt, type Role, type Spot, type View } from './virtual-drag';
import { History } from './history';
import { OrbitDrawing, type VirtualFrame } from './virtual-draw';
import { GroundStand } from './virtual-line';
import { ahead, inSlot, isPhasing, keepSet, phasingOf, shipsOf, slotOf, withShips, type NoPhasing, type Phasing, type Room } from './virtual-slots';
import { isSlot, lonText, longitude, overGround, type OverGround } from './over-ground';
import { spinOf } from './virtual-place';
import { MAX_SHIPS, STILL, atTime, firstOrbit, limits, loadOrbit, motionOf, saveOrbit, wrap360, type Drift, type Motion, type Place, type VirtualOrbit } from './virtual-orbit';
import type { V3 } from './orbit-elements';

export type { VirtualFrame } from './virtual-draw';

export interface VirtualHost {
  /** The orbit is another one: a step of a drag, or for good. Or it is shaped now, or not any more. */
  changed(how: 'drag' | 'done'): void;
  /** Draw another frame. */
  redraw(): void;
  /** Whether a point of the frame is hidden behind a body. */
  behind(p: Float64Array): boolean;
  /** What the handles keep off, canvas px: burns, separations, the spacecraft. */
  spots(): Spot[];
  /** The farthest an orbit about body i goes, m. */
  reach(i: number): number;
  /** A readout about the target, in words: what a drag is for. */
  says(id: 'tinc' | 'tphase'): string;
  /** Bring an orbit about body i that goes out to `r` into view. */
  show(i: number, r: number): void;
  /** The part of the map between the bars, client px. */
  free(): { x: number; y: number; w: number; h: number };
  wheel(e: WheelEvent): void;
  menu(x: number, y: number): void;
  /** Changes with every edit of the plan. */
  plan(): unknown;
  /** What an orbit about body i keeps clear of; null: not known yet. */
  room(i: number): Room | null;
  /** Its place over the ground has been clicked, not dragged. */
  clicked(x: number, y: number): void;
}

type HandleId = 'a' | 'b' | 'turn' | 'node' | 'tilt' | 'craft';
const IDS: readonly HandleId[] = ['a', 'b', 'craft', 'turn', 'node', 'tilt'];
/** How much each stays where it belongs when they crowd each other. */
const WEIGHT: Record<HandleId, number> = { a: 6, b: 6, craft: 4, tilt: 2, node: 2, turn: 1 };
const SEPARATION = 30;
const NAME: Record<Role, string> = { pe: 'Periapsis', ap: 'Apoapsis', turn: 'Argument of periapsis', node: 'Ascending node', tilt: 'Inclination', craft: 'Virtual craft' };
const HINT: Record<Role, string> = {
  pe: 'drag it in or out', ap: 'drag it in or out', turn: 'drag to turn the ellipse in its plane', node: 'drag to swing the plane round the pole',
  tilt: 'drag to tilt the plane', craft: 'drag it along the orbit',
};
const ARROWS = (d: string) => `<svg viewBox="0 0 20 20" aria-hidden="true"><path d="${d}"/></svg>`;
const ICON: Partial<Record<Role, string>> = {
  turn: ARROWS('M15.8 7.2A6.5 6.5 0 1 0 16.3 11.6M16.6 3.6L15.9 7.6L11.9 6.9'),
  node: ARROWS('M2.5 8.5C5 13.5 15 13.5 17.5 8.5M2 12.2L2.4 8.3L6.2 9.1M18 12.2L17.6 8.3L13.8 9.1'),
  tilt: ARROWS('M8 2.5C13 5 13 15 8 17.5M11.9 2.6L7.8 2.3L8.8 6.2M11.9 17.4L7.8 17.7L8.8 13.8'),
};

interface Held {
  id: HandleId;
  pointer: number;
  /** Where the pointer is, and has moved the handle to since the grab (a tenth as far with Shift). */
  x: number; y: number;
  by: Pt;
  moved: boolean;
  fine: boolean;
  /** Set at the first move. */
  grab: Grab | null;
  /** The handle's own place at the grab, and how far beside it it was drawn (it had made room for another). */
  at: Pt;
  beside: Pt;
  before: { orbit: VirtualOrbit; swapped: boolean };
}

/** A ship's place, or the phasing orbit's carrier, or where the two orbits touch, on the map, canvas px. */
export interface Mark {
  kind: 'slot' | 'carrier' | 'drop';
  /** The slot; 0: none. */
  slot: number;
  /** It is the target. */
  aimed: boolean;
  x: number;
  y: number;
  behind: boolean;
  /** The place it stays over, degrees east; null: it does not, or it is not seen from the ground. */
  over: number | null;
}

type Step = { orbit: VirtualOrbit; swapped: boolean };

/** What has the keys before the orbit does: a modal, a popover, the end of the flight (flight-end.ts) or a separation (timeline.ts) being dragged. */
const BUSY = 'dialog[open], [popover]:popover-open, .tl-end.dragging, .tick.sep.dragging';

export class VirtualOrbitMap {
  private motion: Motion | null = null;
  private aims: { of: Motion; phasing: Phasing | null; target: TrackedTarget } | null = null;
  private ways: { of: Motion; in: Phasing | NoPhasing; out: Phasing | NoPhasing } | null = null;
  editing = false;
  /** Handle a is the apoapsis and b the periapsis: the ellipse has gone through a circle. A handle that is held stays itself. */
  private swapped = false;
  private showing = false;
  private held: Held | null = null;
  private hover: HandleId | null = null;
  private readonly history = new History<Step>();
  private planThen: unknown = null;
  private readonly own = new OrbitDrawing();
  private readonly other = new OrbitDrawing();
  /** Its line, and its phasing orbit's. */
  readonly lines = [this.own.line, this.other.line];
  /** From its craft down to the ground, where it stays over one place. */
  readonly stand = new GroundStand(MAP.virtual, 1000);
  /** Tests: what the line is drawn as, and how often it has been made anew and how long that took last, ms. */
  get shape(): string { return this.own.shape; }
  get drawn(): { count: number; ms: number } { return this.own.drawn; }
  readonly root = el('div', { className: 'vo', hidden: true });
  readonly bar = el('div', { className: 'vo-bar', hidden: true, role: 'status' });
  /** On top of the windows: what is being dragged is what matters. */
  readonly value = el('div', { className: 'vo-value', hidden: true });
  private readonly parts: Record<HandleId, { at: HTMLElement; lead: HTMLElement; icon: HTMLElement; role: Role | null }>;
  private shown = new Map<HandleId, { own: Pt; at: Pt }>();
  private seen: Mark[] = [];
  private last: VirtualFrame | null = null;

  constructor(private readonly host: VirtualHost) {
    document.documentElement.style.setProperty('--vo', MAP.virtual);
    try { localStorage.removeItem('sendit.trial.virtual-color'); } catch { /* none kept */ } // (from the trial of colors, #265)
    const part = (id: HandleId) => {
      const icon = el('span', { className: 'vo-icon' });
      const at = el('div', { className: 'vo-handle', dataset: { handle: id } }, icon), lead = el('i', { className: 'vo-lead' });
      at.setAttribute('role', 'slider');
      at.addEventListener('pointerdown', (e) => this.down(e, id));
      at.addEventListener('pointermove', (e) => this.move(e));
      for (const t of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) at.addEventListener(t, (e) => { if (this.held?.pointer === e.pointerId) this.drop(true); });
      at.addEventListener('pointerenter', () => { this.hover = id; host.redraw(); });
      at.addEventListener('pointerleave', () => { if (this.hover === id) this.hover = null; host.redraw(); });
      at.addEventListener('contextmenu', (e) => { e.preventDefault(); if (!this.held) host.menu(e.clientX, e.clientY); });
      at.addEventListener('wheel', (e) => { e.stopPropagation(); host.wheel(e); }, { passive: false });
      this.root.append(lead, at);
      return { at, lead, icon, role: null };
    };
    this.parts = { tilt: part('tilt'), node: part('node'), turn: part('turn'), craft: part('craft'), b: part('b'), a: part('a') };
    const done = el('button', { className: 'ui-btn primary', type: 'button', textContent: 'Done' });
    done.onclick = () => this.edit(false);
    this.bar.append(el('span', {}, el('b', { textContent: 'Shaping the virtual orbit' }), el('small', { textContent: 'Drag its handles · Shift for fine control' })), done);
    window.addEventListener('keydown', (e) => this.key(e), true);
    const kept = loadOrbit((id) => bodyIndex(id) >= 0);
    if (kept) this.put(kept);
  }

  get orbit(): VirtualOrbit | null { return this.motion?.orbit ?? null; }
  /** The orbit as it is at t: its bulge-driven drift since its epoch in it, and its craft where it is then. */
  now(t: number): VirtualOrbit | null { return this.motion && atTime(this.motion, t); }
  /** Against its body's ground at t; null: no orbit, or a body that does not turn as far as is known. */
  overGround(t: number): OverGround | null { return this.motion && overGround(this.motion, t, spinOf(bodyIndex(this.motion.orbit.body), t)); }
  /** The place it stays over, degrees east; null: it does not. */
  slot(t: number): number | null { const g = this.overGround(t); return g && isSlot(g) ? g.lonDeg : null; }
  get drift(): Drift { return this.motion?.drift ?? STILL; }
  /** A handle is held and has moved. */
  get dragging(): boolean { return !!this.held?.grab; }
  get period(): number { return this.motion?.period ?? NaN; }
  get moving(): Motion | null { return this.motion; }

  private put(o: VirtualOrbit | null): void {
    this.motion = o && motionOf(o, BODIES[bodyIndex(o.body)]);
  }

  /** The two phasing orbits of the ships on it, or why there is one or none; null: one ship, or the bodies are not known yet. */
  phasings(): { in: Phasing | NoPhasing; out: Phasing | NoPhasing } | null {
    const m = this.motion;
    if (!m || shipsOf(m.orbit) < 2) return null;
    if (this.ways?.of !== m) {
      const room = this.host.room(bodyIndex(m.orbit.body)), from = m.orbit.phase?.from ?? m.orbit.epoch;
      this.ways = room && { of: m, in: phasingOf(m, 'in', from, room), out: phasingOf(m, 'out', from, room) };
    }
    return this.ways;
  }
  /** The one shown; null: none is, or there is no such orbit now. */
  get phasing(): Phasing | null {
    const way = this.orbit?.phase?.way, p = way && this.phasings()?.[way];
    return p && isPhasing(p) ? p : null;
  }
  /** What is compared with: the ship in the targeted slot, or the carrier on the phasing orbit. */
  get target(): TrackedTarget | null {
    const m = this.motion, phasing = m && this.phasing;
    if (!m) return null;
    if (this.aims?.of !== m || this.aims.phasing !== phasing) {
      const { ships = 1, slot = 1, phase } = m.orbit, aimed = !!phase?.aimed && !!phasing;
      this.aims = { of: m, phasing, target: virtualTarget(aimed ? phasing.motion : m, ships > 1 ? { ships, slot, phasing: aimed, dv: phasing?.dv ?? null } : undefined) };
    }
    return this.aims.target;
  }
  get atPhasing(): boolean { return !!this.orbit?.phase?.aimed && !!this.phasing; }

  /** The set changed as a whole: another number, another slot, the phasing orbit. A step to take back, as a change of the shape is. */
  private change(to: (o: VirtualOrbit) => VirtualOrbit, key: string | null = null): void {
    if (!this.motion) return;
    this.drop(false);
    const was = { orbit: this.motion.orbit, swapped: this.swapped }, o = to(was.orbit);
    if (JSON.stringify(o) === JSON.stringify(was.orbit)) return;
    this.put(o);
    this.step(was, key);
    this.finish();
  }
  setShips(n: number, key: string | null = null): void { this.change((o) => withShips(o, Math.max(1, Math.min(MAX_SHIPS, Math.round(n)))), key); }
  /** Compare with the ship in slot k. */
  aim(k: number): void { this.change((o) => { const q = inSlot(o, k); return q.phase ? { ...q, phase: { ...q.phase, aimed: false } } : q; }); }
  /** Compare with the carrier on the phasing orbit. */
  aimPhasing(): void { this.change((o) => (o.phase ? { ...o, phase: { ...o.phase, aimed: true } } : o)); }
  /** Show a phasing orbit whose first ship is dropped at t or soon after; null: none. */
  setPhasing(way: 'in' | 'out' | null, t: number): void {
    this.change(({ phase, ...o }) => (way && o.ships ? { ...o, phase: { way, from: t, aimed: phase?.aimed ?? false } } : o));
  }

  private finish(): void {
    saveOrbit(this.orbit);
    this.host.changed('done');
  }

  /** Remember how it was, for Ctrl+Z while it is being shaped. The same `key` again soon after, or in one gesture: the same step (history.ts). */
  private step(was: Step, key: string | null = null): void {
    this.history.record(was, key, performance.now());
    this.planThen = this.host.plan();
  }

  /** Put another orbit in its place, a preset: as any change of it, one to take back while it is being shaped (`key`: with others of a run). */
  load(o: VirtualOrbit, key: string | null = null): void {
    this.drop(false);
    const m = this.motion;
    if (o.body === m?.orbit.body) o = keepSet(o, m.orbit, o.epoch);
    if (m) this.step({ orbit: m.orbit, swapped: this.swapped }, key);
    this.swapped = false;
    this.put(o);
    this.finish();
    if (this.editing && !this.inView()) this.lookAt();
  }

  /** A control of its numbers is held down, or dragged: one step to take back. */
  gesture(open: boolean): void {
    if (open) this.history.beginGesture(performance.now());
    else this.history.endGesture();
  }

  create(p: Place): void {
    this.history.clear();
    this.swapped = false;
    this.put(firstOrbit(p));
    this.finish();
  }

  /** Another orbit, by a number: `change` is given this one, its craft where it is at t. `key`: a step, with others of a run one to take back. */
  set(t: number, change: (o: VirtualOrbit) => VirtualOrbit, key: string | null = null): void {
    if (!this.motion) return;
    this.drop(false);
    const was = { orbit: this.motion.orbit, swapped: this.swapped };
    const now = atTime(this.motion, t);
    this.put(keepSet(change(now), now, t)); // (a phasing orbit starts anew with it)
    this.step(was, key);
    this.finish();
  }

  remove(): void {
    this.drop(false);
    this.editing = false;
    this.put(null);
    this.finish();
  }

  /** Start or finish shaping it. */
  edit(on: boolean): void {
    if (on === this.editing || (on && !this.motion)) return;
    this.drop(true);
    this.editing = on;
    this.hover = null;
    this.history.clear();
    // Handles nobody sees are no use: go to the orbit, unless it is in view already.
    if (on && !this.inView()) this.lookAt();
    this.host.changed('done');
  }

  lookAt(): void {
    const o = this.orbit;
    if (o) this.host.show(bodyIndex(o.body), o.ra);
  }

  /** The camera as seen from the body the orbit is around. */
  private view(m: Motion, f: VirtualFrame): View {
    const i = 3 * bodyIndex(m.orbit.body);
    return viewOf(f.camera, f.look, f.bodies.subarray(i, i + 3), f.axes, f.lens);
  }

  private inView(): boolean {
    const m = this.motion, x = this.last;
    if (!m || !x) return false;
    const f = this.host.free(), { left, top } = x.canvas, v = this.view(m, x);
    const at = [0, 1, 2, 3].map((k) => project(v, m.pointE((k * Math.PI) / 2)));
    if (at.some((p) => !p || p.x + left < f.x || p.x + left > f.x + f.w || p.y + top < f.y || p.y + top > f.y + f.h)) return false;
    const [a, b, c, d] = at as Pt[];
    return Math.max(Math.hypot(a.x - c.x, a.y - c.y), Math.hypot(b.x - d.x, b.y - d.y)) > 240;
  }

  // ---- dragging

  private role(id: HandleId): Role {
    return id === 'a' ? (this.swapped ? 'ap' : 'pe') : id === 'b' ? (this.swapped ? 'pe' : 'ap') : id;
  }

  private down(e: PointerEvent, id: HandleId): void {
    const s = this.shown.get(id);
    if (this.held || !s || !this.motion || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    try {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    } catch { /* a synthetic pointer */ }
    this.held = {
      id, pointer: e.pointerId, x: e.clientX, y: e.clientY, by: { x: 0, y: 0 }, moved: false, fine: e.shiftKey, grab: null,
      at: s.own, beside: { x: s.at.x - s.own.x, y: s.at.y - s.own.y }, before: { orbit: this.motion.orbit, swapped: this.swapped },
    };
    this.host.redraw();
  }

  private move(e: PointerEvent): void {
    const h = this.held;
    if (!h || e.pointerId !== h.pointer) return;
    if (!(e.buttons & 1)) return this.drop(true); // (let go while another button is held)
    const k = e.shiftKey ? 0.1 : 1;
    h.by = { x: h.by.x + k * (e.clientX - h.x), y: h.by.y + k * (e.clientY - h.y) };
    h.x = e.clientX;
    h.y = e.clientY;
    h.fine = e.shiftKey;
    h.moved ||= Math.hypot(h.by.x, h.by.y) > (h.fine ? 0.1 : 1.5);
    this.host.redraw();
  }

  /** Let go: keep what the drag has made, or put back what was there. */
  private drop(keep: boolean): void {
    const h = this.held;
    if (!h) return;
    if (keep && this.last && this.motion) this.follow(this.view(this.motion, this.last), this.last.t); // (a move since the last frame drawn)
    this.held = null;
    if (keep && !h.moved && this.atPhasing) this.aim(slotOf(h.before.orbit));
    else if (keep && !h.moved && !this.editing) this.host.clicked(h.x, h.y);
    if (!keep) {
      this.put(h.before.orbit);
      this.swapped = h.before.swapped;
    } else if (h.grab) this.step(h.before);
    if (h.grab) this.finish();
    this.host.redraw();
  }

  /** Bring the orbit to where the pointer has its handle. */
  private follow(v: View, t: number): void {
    const h = this.held;
    if (!h?.moved || !this.motion) return;
    if (!h.grab) {
      const o = this.motion.orbit, b = BODIES[bodyIndex(o.body)];
      const m = motionOf(atTime(this.motion, t), b);
      h.grab = grab(this.role(h.id), m, t, v, limits(b.refRadius, this.host.reach(b.index)));
      if (!h.grab) return;
      h.at = { ...h.grab.last };
    }
    const d = dragTo(h.grab, v, { x: h.at.x + h.by.x, y: h.at.y + h.by.y }, t, h.fine);
    this.swapped = h.before.swapped !== d.flipped;
    if (!this.editing && !h.fine) d.orbit = this.toTenth(d.orbit, t);
    const o = keepSet(d.orbit, d.orbit, t);
    if (JSON.stringify(o) === JSON.stringify(this.motion.orbit)) return;
    this.put(o);
    this.host.changed('drag');
  }

  /** The same orbit with its craft over a whole tenth of a degree of longitude. */
  private toTenth(o: VirtualOrbit, t: number): VirtualOrbit {
    const i = bodyIndex(o.body), lon = longitude(motionOf(o, BODIES[i]).at(t), spinOf(i, t));
    const by = Math.round(10 * lon) / 10 - lon;
    return { ...o, nuDeg: wrap360(o.nuDeg + (o.incDeg <= 90 ? by : -by)) };
  }

  private key(e: KeyboardEvent): void {
    // (Not being shaped, there are still its place over the ground and its ships to have changed.)
    if (!(this.editing || this.held || (this.showing && (this.history.canUndo || this.history.canRedo))) || (e.target as HTMLElement).closest?.('input, select, textarea') || document.querySelector(BUSY)) return;
    const ctrl = (e.ctrlKey || e.metaKey) && !e.altKey, k = e.key.toLowerCase();
    const back = ctrl && !e.shiftKey && k === 'z', again = ctrl && ((e.shiftKey && k === 'z') || (!e.shiftKey && k === 'y'));
    if (e.key === 'Escape' && (this.held || this.editing)) {
      if (this.held) this.drop(false);
      else this.edit(false);
    } else if (this.orbit && (back ? this.history.canUndo : again && this.history.canRedo) && !this.held && this.host.plan() === this.planThen) {
      // (After an edit of the plan the keys are the plan's again.)
      const now = { orbit: this.orbit, swapped: this.swapped }, was = (back ? this.history.undo(now) : this.history.redo(now))!;
      const elsewhere = was.orbit.body !== now.orbit.body;
      this.put(was.orbit);
      if (elsewhere) this.lookAt();
      this.swapped = was.swapped;
      this.finish();
    } else return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }

  // ---- drawing

  /** Before a frame is drawn. `show`: the orbit is to be seen. */
  frame(f: VirtualFrame, show: boolean): void {
    const was = this.motion;
    this.last = f;
    this.showing = show && !!was;
    this.seen = [];
    this.bar.hidden = !this.editing;
    this.stand.hide();
    if (!show || !was) {
      for (const l of this.lines) l.hide();
      this.shown.clear();
      this.root.hidden = this.value.hidden = true;
      return;
    }
    const i = bodyIndex(was.orbit.body), body = f.bodies.subarray(3 * i, 3 * i + 3);
    const v = this.view(was, f);
    this.follow(v, f.t);
    const m = motionOf(atTime(this.motion!, f.t), was.of), A = f.axes;
    const inFrame = (p: V3): V3 => [0, 1, 2].map((k) => body[k] + A[3 * k] * p[0] + A[3 * k + 1] * p[1] + A[3 * k + 2] * p[2]) as V3;
    const still = f.spec.kind === 'surface' && f.spec.center === i ? this.slot(f.t) : null;
    const p = this.phasing, aside = this.atPhasing, pm = p && motionOf(atTime(p.motion, f.t), was.of);
    this.own.draw(this.motion!, m, v, body, f, inFrame, { still: still !== null, editing: this.editing, quiet: aside });
    if (p && pm) this.other.draw(p.motion, pm, v, body, f, inFrame, { still: false, editing: false, quiet: !aside });
    else this.other.line.hide();
    const craft = m.at(f.t).slice(0, 3) as V3, N = shipsOf(m.orbit), mine = slotOf(m.orbit);
    const mark = (kind: Mark['kind'], slot: number, aimed: boolean, at: V3, over: number | null) => {
      const q = project(v, at);
      if (q) this.seen.push({ kind, slot, aimed, ...q, behind: this.host.behind(Float64Array.from(inFrame(at))), over });
    };
    const turn = still === null ? null : spinOf(i, f.t);
    for (let k = 1; k <= N; k++) {
      // (The one in the targeted slot has its handle there while it is being shaped.)
      if (k === mine && this.editing) continue;
      const at = k === mine ? craft : m.point((ahead(m.orbit, (k - mine) / N).nuDeg * Math.PI) / 180);
      mark('slot', N > 1 ? k : 0, k === mine && !aside, at, turn && longitude(at, turn));
    }
    if (p && pm) {
      mark('carrier', 0, aside, pm.at(f.t).slice(0, 3) as V3, null);
      if (!this.editing) mark('drop', 0, false, m.point(0), null);
    }
    if (still !== null) this.stand.set(inFrame(craft), body, BODIES[i].radius);
    this.root.hidden = !this.editing && still === null;
    this.root.classList.toggle('slot', !this.editing);
    this.root.classList.toggle('aside', aside);
    if (this.root.hidden) {
      this.shown.clear();
      this.value.hidden = true;
      return;
    }
    if (!this.editing) return this.drawHandles(m, v, f, inFrame, ['craft']);
    const free = this.host.free();
    this.bar.style.transform = `translate(${(free.x + free.w / 2).toFixed(0)}px, ${(free.y + 8).toFixed(0)}px) translateX(-50%)`;
    this.drawHandles(m, v, f, inFrame);
  }

  private drawHandles(m: Motion, v: View, f: VirtualFrame, inFrame: (p: V3) => V3, ids = IDS): void {
    const h = this.held;
    const there = ids.flatMap((id) => {
      const place = anchor(this.role(id), m, f.t, v), own = project(v, place);
      return own ? [{ id, own, behind: this.host.behind(Float64Array.from(inFrame(place))) }] : [];
    });
    const from = there.map((x) => (h?.id === x.id ? { x: x.own.x + h.beside.x, y: x.own.y + h.beside.y } : x.own));
    const spots = this.host.spots();
    const at = spreadOut(from, there.map((x) => (h?.id === x.id ? HELD : WEIGHT[x.id])), SEPARATION, spots);
    this.shown = new Map(there.map((x, k) => [x.id, { own: x.own, at: h?.id === x.id ? from[k] : at[k] }]));
    const { left, top } = f.canvas;
    this.root.classList.toggle('dragging', !!h);
    for (const id of IDS) {
      const p = this.parts[id], s = this.shown.get(id), role = this.role(id);
      p.at.hidden = !s;
      p.lead.hidden = true;
      if (!s) continue;
      if (p.role !== role) {
        p.role = role;
        p.at.dataset.role = role;
        p.at.setAttribute('aria-label', `${NAME[role]}: ${HINT[role]}`);
        p.icon.innerHTML = ICON[role] ?? (role === 'craft' ? '' : role === 'pe' ? 'Pe' : 'Ap');
      }
      p.at.style.transform = `translate(${(s.at.x + left).toFixed(1)}px, ${(s.at.y + top).toFixed(1)}px)`;
      p.at.classList.toggle('behind', there.find((x) => x.id === id)!.behind);
      p.at.classList.toggle('held', h?.id === id);
      const dx = s.own.x - s.at.x, dy = s.own.y - s.at.y, l = Math.hypot(dx, dy);
      if (l > 14) {
        p.lead.hidden = false;
        p.lead.style.width = `${l.toFixed(1)}px`;
        p.lead.style.transform = `translate(${(s.at.x + left).toFixed(1)}px, ${(s.at.y + top).toFixed(1)}px) rotate(${Math.atan2(dy, dx).toFixed(4)}rad)`;
      }
    }
    this.drawValue(m, v, f);
  }

  /** The value of the handle held, or the one under the pointer, beside it. */
  private drawValue(m: Motion, v: View, f: VirtualFrame): void {
    const h = this.held, id = h?.id ?? this.hover, s = id && this.shown.get(id);
    this.value.hidden = !s;
    if (!s || !id) return;
    const lines = this.words(this.role(id), m, f.t, h);
    if (this.value.children.length !== lines.length) this.value.replaceChildren(...lines.map((_, k) => el(k ? 'span' : 'b')));
    lines.forEach((x, k) => setText(this.value.children[k] as HTMLElement, x));
    this.value.classList.toggle('low', m.orbit.rp < bodyRadius(m.orbit.body) && ['pe', 'ap'].includes(this.role(id)));
    // On the far side from the body, where the orbit is not, unless there is no room.
    const c = project(v, [0, 0, 0]), w = this.value.offsetWidth, x = s.at.x + f.canvas.left, free = this.host.free();
    let right = !c || s.at.x >= c.x;
    if (right && x + 24 + w > free.x + free.w) right = false;
    else if (!right && x - 24 - w < free.x) right = true;
    this.value.style.transform = `translate(${(right ? x + 24 : x - 24 - w).toFixed(1)}px, ${(s.at.y + f.canvas.top).toFixed(1)}px) translateY(-50%)`;
  }

  private words(role: Role, m: Motion, t: number, h: Held | null): string[] {
    const o = m.orbit, was = h?.grab?.m.orbit;
    /** An angle, and by how much it has changed: the short way round. */
    const angle = (x: number, y: number | undefined) => {
      const d = y === undefined ? 0 : ((x - y + 540) % 360) - 180;
      return `${fmtAngle(x)}${Math.abs(d) < 0.005 ? '' : `\u2002${d < 0 ? '−' : '+'}${fmtAngle(Math.abs(d))}`}`;
    };
    const more = (x: string) => (h ? x : HINT[role]);
    switch (role) {
      case 'pe': case 'ap': {
        const r = role === 'pe' ? o.rp : o.ra, R = bodyRadius(o.body), from = h?.grab?.s0;
        const circle = o.ra - o.rp < 1e-6 * o.ra;
        const out = [`${circle ? 'Circular' : NAME[role]} ${fromCenter(r, o.body)}${from === undefined ? '' : `\u2002${changeFrom(from - R, r - R, o.body)}`}`, more(`Period ${span(m.period)}`)];
        return o.rp < R ? [...out, role === 'pe' || circle ? 'below the surface' : 'the periapsis is below the surface'] : out;
      }
      case 'turn': return [`${NAME.turn} ${angle(o.argPeDeg, was?.argPeDeg)}`, more(o.ra - o.rp < 1e-6 * o.ra ? 'the orbit is a circle: this is where it can be pulled' : `Periapsis ${fromCenter(o.rp, o.body)}`)];
      case 'node': return [`${NAME.node} ${angle(o.raanDeg, was?.raanDeg)}`, more(o.incDeg < 1e-3 || o.incDeg > 180 - 1e-3 ? 'the orbit is in the equator: this is the line it tilts about' : `Relative inclination ${this.host.says('tinc')}`)];
      case 'tilt': return [`${NAME.tilt} ${angle(o.incDeg, was?.incDeg)}`, more(`Relative inclination ${this.host.says('tinc')}`)];
      case 'craft': {
        const slot = this.slot(t), before = h?.grab && longitude(h.grab.m.at(t), spinOf(bodyIndex(o.body), t));
        const name = shipsOf(o) > 1 ? `Slot ${slotOf(o)}` : NAME.craft, phase = this.atPhasing ? '' : this.host.says('tphase');
        if (slot !== null) return [`${shipsOf(o) > 1 ? `${name} over` : 'Over'} ${lonText(slot)}${typeof before === 'number' && Math.abs(slot - before) > 0.05 ? `\u2002from ${lonText(before)}` : ''}`, h ? phase : shipsOf(o) > 1 ? 'drag them all along the equator' : 'drag it along the equator'];
        return [`${name}, true anomaly ${angle(o.nuDeg, was?.nuDeg)}`, more(phase)];
      }
    }
  }

  /** What there is to mark of it on the map: its ships, but for one that has its handle there, and the phasing orbit's carrier. */
  marks(): readonly Mark[] { return this.seen; }
  /** The targeted one of them; null: nowhere in view, or it has its handle there. */
  craft(): Mark | null { return this.seen.find((x) => x.aimed) ?? null; }

  /** Tests: each handle's role and place, client px, and its own place in space. */
  handles(): { id: HandleId; role: Role; x: number; y: number; own: Pt }[] {
    const c = this.last?.canvas ?? { left: 0, top: 0 };
    return this.root.hidden ? [] : [...this.shown].map(([id, s]) => ({ id, role: this.role(id), x: s.at.x + c.left, y: s.at.y + c.top, own: { x: s.own.x + c.left, y: s.own.y + c.top } }));
  }
}
