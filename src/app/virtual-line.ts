/**
 * The virtual orbit on the map (#265): thick dashes, so that it is taken neither for the flight (solid lines) nor for a
 * body's orbit (thin ones). Where its craft's path is not the ellipse of this instant (virtual-trace.ts), the path has the
 * dashes and the ellipse stays as a thin faint ring. Hidden behind bodies as every line is; while it is being shaped, what
 * is behind or inside one of the line its handles are on shows faintly, and so do lines through its apsides and its nodes.
 */
import * as THREE from 'three';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import type { V3 } from './orbit-elements';

/** About one dash and gap, px. */
const DASH_PX = 15;
/** Of which the dash. */
const DASH = 0.6;
/** Longest straight piece, as an angle. */
const PIECE = (1.5 * Math.PI) / 180;

/** How many dashes go round an orbit `length` px long on the screen: a power of two, so that they hold still while it is dragged or zoomed a little. */
export const dashCount = (length: number): number => 2 ** Math.max(6, Math.min(11, Math.round(Math.log2(Math.max(1, length) / DASH_PX))));

/** The dashes of a closed curve given by an angle, as pairs of points. */
export function dashes(at: (angle: number) => V3, count: number): V3[] {
  const out: V3[] = [];
  const on = ((2 * Math.PI) / count) * DASH, pieces = Math.max(1, Math.ceil(on / PIECE));
  for (let i = 0; i < count; i++) {
    const from = (2 * Math.PI * i) / count;
    let a = at(from);
    for (let k = 1; k <= pieces; k++) {
      const b = at(from + (on * k) / pieces);
      out.push(a, b);
      a = b;
    }
  }
  return out;
}

/** A closed curve given by an angle, whole, as pairs of points. */
export function whole(at: (angle: number) => V3): V3[] {
  const n = Math.ceil((2 * Math.PI) / PIECE), p = Array.from({ length: n }, (_, k) => at((2 * Math.PI * k) / n));
  return p.flatMap((a, k) => [a, p[(k + 1) % n]]);
}

/** Line pieces in the plotting frame, m, drawn relative to a point of theirs near the camera (scene.ts: float32 is enough there). */
class Pieces {
  readonly line: LineSegments2;
  private anchor: V3 = [0, 0, 0];
  constructor(readonly material: LineMaterial) {
    this.line = new LineSegments2(new LineSegmentsGeometry(), material);
    this.line.frustumCulled = false;
    this.line.visible = false;
  }
  set(points: readonly V3[], anchor: V3, unit: number): void {
    this.anchor = anchor;
    const v = new Float32Array(3 * points.length);
    points.forEach((p, i) => { for (let k = 0; k < 3; k++) v[3 * i + k] = (p[k] - anchor[k]) / unit; });
    this.line.geometry.dispose();
    const g = new LineSegmentsGeometry();
    g.setPositions(v);
    this.line.geometry = g;
    this.line.visible = points.length > 0;
  }
  place(cam: ArrayLike<number>, unit: number): void {
    this.line.position.set((this.anchor[0] - cam[0]) / unit, (this.anchor[1] - cam[1]) / unit, (this.anchor[2] - cam[2]) / unit);
  }
}

const PARTS = 6;
/** What a path that leads on fades to. */
const FADED = 0.15;

/** What to draw, each as pairs of points in the frame, m. */
export interface VirtualDrawing {
  /** The ellipse of this instant, in dashes or, next to the path, as the thin ring. */
  ellipse: readonly V3[];
  thin: boolean;
  /** The path, part by part (none: the ellipse is the path); `fades`: it leads on, past what is shown. */
  path: readonly (readonly V3[])[];
  fades: boolean;
  /** Empty while it is not being shaped. */
  guides: readonly V3[];
  anchor: V3;
}

export class VirtualLine {
  static readonly parts = PARTS;
  readonly group = new THREE.Group();
  private readonly orbit: Pieces;
  private readonly ring: Pieces;
  private readonly path: Pieces[];
  /** The ellipse through everything. */
  private readonly ghost: Pieces;
  private readonly guides: Pieces;
  private readonly all: Pieces[];
  private weight = 1;
  constructor(color: string, private readonly unit: number) {
    const mat = (linewidth: number, opacity: number, depthTest = true) => new LineMaterial({ depthTest, color: new THREE.Color(color), linewidth, opacity, worldUnits: false, transparent: true, depthWrite: false });
    this.orbit = new Pieces(mat(2.2, 0.9));
    this.ring = new Pieces(mat(1.3, 0.35));
    this.path = Array.from({ length: PARTS }, () => new Pieces(mat(2.4, 0.9)));
    this.ghost = new Pieces(mat(1.5, 0.35, false));
    this.guides = new Pieces(mat(1, 0.3, false));
    this.ghost.line.renderOrder = this.guides.line.renderOrder = 5; // (after the bodies)
    this.all = [this.guides, this.ghost, this.ring, this.orbit, ...this.path];
    this.group.add(...this.all.map((p) => p.line));
    this.group.visible = false;
  }
  setResolution(w: number, h: number): void {
    for (const p of this.all) p.material.resolution.set(w, h);
  }
  set(d: VirtualDrawing): void {
    const shaping = d.guides.length > 0, put = (p: Pieces, x: readonly V3[]) => { if (x.length || p.line.visible) p.set(x, d.anchor, this.unit); };
    put(this.orbit, d.thin ? [] : d.ellipse);
    put(this.ring, d.thin ? d.ellipse : []);
    this.ring.material.opacity = shaping ? 0.6 : 0.35;
    put(this.ghost, shaping ? d.ellipse : []);
    put(this.guides, d.guides);
    this.path.forEach((p, k) => {
      put(p, d.path[k] ?? []);
      const first = this.weight * (d.thin ? 0.9 : 0.6); // (a trail beside the dashes of the ellipse)
      p.material.opacity = d.fades ? first + ((FADED - first) * k) / (PARTS - 1) : first;
    });
    this.group.visible = true;
  }
  /** Not the target: thinner and fainter, next to the one that is. */
  quiet(on: boolean): void {
    this.orbit.material.linewidth = on ? 1.3 : 2.2;
    this.orbit.material.opacity = on ? 0.55 : 0.9;
    for (const p of this.path) p.material.linewidth = on ? 1.4 : 2.4;
    this.weight = on ? 0.6 : 1;
  }
  hide(): void { this.group.visible = false; }
  place(cam: ArrayLike<number>): void {
    for (const p of this.all) p.place(cam, this.unit);
  }
}

/** From something that stands still over the ground, or nearly, a thin line down to the place under it, and a dot there. */
export class GroundStand {
  readonly group = new THREE.Group();
  private readonly line: Pieces;
  private readonly foot: Pieces;
  constructor(color: THREE.ColorRepresentation, private readonly unit: number) {
    const mat = (linewidth: number, opacity: number) => new LineMaterial({ color: new THREE.Color(color), linewidth, opacity, worldUnits: false, transparent: true, depthWrite: false });
    this.line = new Pieces(mat(1.3, 0.7));
    this.foot = new Pieces(mat(6, 1)); // (a line of no length is its round ends)
    this.group.add(this.line.line, this.foot.line);
    this.group.visible = false;
  }
  setResolution(w: number, h: number): void {
    for (const p of [this.line, this.foot]) p.material.resolution.set(w, h);
  }
  /** `at` and the body's center in the frame, m, and the body's radius. */
  set(at: ArrayLike<number>, center: ArrayLike<number>, radius: number): void {
    const d = [0, 1, 2].map((k) => at[k] - center[k]), r = Math.hypot(d[0], d[1], d[2]);
    const out = (h: number): V3 => [0, 1, 2].map((k) => center[k] + (d[k] / r) * h) as V3;
    const foot = out(1.003 * radius);
    this.line.set([[at[0], at[1], at[2]], foot], foot, this.unit);
    this.foot.set([foot, out(1.0031 * radius)], foot, this.unit);
    this.group.visible = true;
  }
  hide(): void { this.group.visible = false; }
  place(cam: ArrayLike<number>): void {
    for (const p of [this.line, this.foot]) p.place(cam, this.unit);
  }
}
