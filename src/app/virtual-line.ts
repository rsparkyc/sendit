/**
 * The virtual orbit on the map (#265): a thick dashed ellipse, so that it is taken neither for the flight (solid lines)
 * nor for a body's orbit (thin ones). Hidden behind bodies as every line is; while it is being shaped, what is behind or
 * inside one shows faintly, and so do lines through its apsides and its nodes.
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

export class VirtualLine {
  readonly group = new THREE.Group();
  private readonly orbit: Pieces;
  /** The same through everything. */
  private readonly ghost: Pieces;
  private readonly guides: Pieces;
  constructor(color: string, private readonly unit: number) {
    const mat = (linewidth: number, opacity: number, depthTest = true) => new LineMaterial({ depthTest, color: new THREE.Color(color), linewidth, opacity, worldUnits: false, transparent: true, depthWrite: false });
    this.orbit = new Pieces(mat(2.2, 0.9));
    this.ghost = new Pieces(mat(1.5, 0.35, false));
    this.guides = new Pieces(mat(1, 0.3, false));
    this.ghost.line.renderOrder = this.guides.line.renderOrder = 5; // (after the bodies)
    this.group.add(this.guides.line, this.ghost.line, this.orbit.line);
    this.group.visible = false;
  }
  paint(color: string): void {
    for (const p of [this.orbit, this.ghost, this.guides]) p.material.color.set(color);
  }
  setResolution(w: number, h: number): void {
    for (const p of [this.orbit, this.ghost, this.guides]) p.material.resolution.set(w, h);
  }
  set(orbit: readonly V3[], guides: readonly V3[], anchor: V3): void {
    this.group.visible = true;
    this.orbit.set(orbit, anchor, this.unit);
    this.ghost.set(guides.length ? orbit : [], anchor, this.unit);
    this.guides.set(guides, anchor, this.unit);
  }
  hide(): void { this.group.visible = false; }
  place(cam: ArrayLike<number>): void {
    for (const p of [this.orbit, this.ghost, this.guides]) p.place(cam, this.unit);
  }
}
