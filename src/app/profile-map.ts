/**
 * The flight as planned on the map (issue #351): a quiet line under the flight's own, a mark at each planned pass, and a thin
 * line from there to where the flight is now expected to pass.
 *
 * A PASS IS SEEN FROM ITS BODY. In a frame that goes with the body, each point is placed at its own time, as the flight's line
 * is, so being late does not look like missing. In the frame of what the body goes around too: there the body has moved on between
 * the two passes, and that is what is to be seen, with a shadow of it at either (body-shadows.ts). In a frame further out it has
 * moved with everything around it; there the planned pass is put beside the body as it is at the expected pass.
 *
 * THE PLANNED SHIP is what shows being late: where the flight as planned is at the time cursor, in the frame at that same time, with
 * a line from it to the ship. With the cursor at a planned pass it is at the body, and the ship still short of it.
 */
import * as THREE from 'three';
import { computeFrame, newFrameState, toFrame, type FrameSpec, type FrameState } from './frames';
import { parentFrame } from './body-shadows';
import { MAP } from './palette';
import { anchorSegments, type AnchoredSegment, type FrameContext, type FramePath, type SlicedJob } from './paths';
import type { PassPair } from './profile-view';
import type { SceneLayer } from './scene';
import { smoothTrajectoryJob } from './smooth-path';
import type { AppState } from './store';
import { SAMPLE_STRIDE, endTime, startTime, stateAt, trajectoryFrom, type Trajectory } from './trajectory';
import { REPLAY_SAMPLE_STRIDE } from './mission-layer';

/** Longest a frame spends on the line, ms. */
const SLICE_MS = 6;
/** Points added to it, at most, so that it is as smooth as the flight's own line (smooth-path.ts) at its start, its passes and its end. */
const SMOOTH_POINTS = 5000;

export interface PassMark { i: number; at: Float64Array; now: Float64Array | null }

/** Where a pass's closest points are in a frame, the planned one and the one expected (header); null without the bodies' places. */
export function placePass(ctx: FrameContext, frame: FrameSpec, body: number, p: PassPair, parents: readonly (number | null)[]): Omit<PassMark, 'i'> | null {
  const pos = new Float64Array(3 * ctx.count), vel = new Float64Array(3 * ctx.count), fs = newFrameState();
  const put = (at: readonly number[], t: number): Float64Array | null => {
    if (!ctx.evaluate(t, pos, vel)) return null;
    computeFrame(frame, { count: ctx.count, pos, vel, gm: ctx.gm, t, orient: ctx.orient, pole: ctx.pole, sunward: ctx.sunward }, fs);
    const x = new Float64Array([0, 1, 2].map((k) => pos[3 * body + k] + at[k])), q = new Float64Array(3);
    toFrame(fs, x, 0, q, 0);
    return q;
  };
  const ownTime = ('center' in frame && frame.center === body) || parentFrame(frame, body, parents);
  const at = put(p.planned.at, ownTime || !p.now ? p.planned.t : p.now.t);
  return at && { at, now: p.now && put(p.now.at, p.now.t) };
}

/** A flight's samples as `stateAt` reads them (a cubic with the velocities: right also close to a body). */
export function plannedTrajectory(samples: Float64Array): Trajectory {
  const n = samples.length / REPLAY_SAMPLE_STRIDE, seven = new Float64Array(n * SAMPLE_STRIDE);
  for (let i = 0; i < n; i++) seven.set(samples.subarray(i * REPLAY_SAMPLE_STRIDE, i * REPLAY_SAMPLE_STRIDE + SAMPLE_STRIDE), i * SAMPLE_STRIDE);
  return trajectoryFrom(seven);
}

export class ProfileMap implements SceneLayer {
  readonly group = new THREE.Group();
  marks: PassMark[] = [];
  private readonly line = new THREE.LineBasicMaterial({ color: MAP.profile, transparent: true, opacity: 0.5, depthWrite: false });
  private readonly tie = new THREE.LineBasicMaterial({ color: MAP.profile, transparent: true, opacity: 0.28, depthWrite: false });
  private readonly gapLine = new THREE.LineBasicMaterial({ color: MAP.profile, transparent: true, opacity: 0.6, depthWrite: false });
  private readonly gap = new Gap(this.group, this.gapLine);
  private flight: { of: NonNullable<AppState['planned']>; path: Trajectory } | null = null;
  /** The planned ship's state (ICRF) and its place in the frame, as last asked for (shipAt). */
  readonly ship = { state: new Float64Array(6), at: new Float64Array(3) };
  private path: Pieces = new Pieces(this.group, this.line);
  private ties: Pieces = new Pieces(this.group, this.tie);
  private key: readonly unknown[] = [];
  private markKey: readonly unknown[] = [];
  private job: { job: SlicedJob<FramePath>; from: number; to: number } | null = null;
  /** Ephemeris was missing for part of the line, or for a mark: again when more has come. */
  private lacks = false;
  private lacksMark = false;
  private coverage = -1;
  /** Time spent on it, ms, and points in the line (window.sendit). */
  readonly stats = { ms: 0, points: 0, frames: 0 };

  /** `parents`: what each body goes around, by number. */
  constructor(private readonly unit: number, private readonly parents: () => readonly (number | null)[]) {
    this.group.renderOrder = -2; // under every line of the flight
  }

  setResolution(): void {}

  private flown(planned: NonNullable<AppState['planned']>): Trajectory {
    if (this.flight?.of !== planned) this.flight = { of: planned, path: plannedTrajectory(planned.samples) };
    return this.flight.path;
  }

  /** Place the planned ship at t in the frame `fs` (which is at t too); false when the planned flight has not begun, or is over. Before every render: `line`. */
  shipAt(planned: AppState['planned'], t: number, fs: FrameState): boolean {
    if (!planned || !stateAt(this.flown(planned), t, this.ship.state)) return false;
    toFrame(fs, this.ship.state, 0, this.ship.at, 0);
    return true;
  }

  /** The line from the planned ship to the one flying, at `to` in the frame; null: none. */
  lineTo(to: ArrayLike<number> | null): void { this.gap.set(this.ship.at, to); }

  /** Still at work: it wants another frame. */
  get pending(): boolean { return this.job !== null; }

  /** Before every frame drawn. `coverage`: counts the ephemeris that has come. `planned` null: nothing to show. */
  update(ctx: FrameContext, frame: FrameSpec, planned: AppState['planned'], pairs: readonly PassPair[], coverage: number, bodyIndex: (id: string) => number): void {
    if (!planned) {
      if (this.key.length) this.clear();
      return;
    }
    const a = performance.now();
    const same = (x: readonly unknown[], y: readonly unknown[]) => x.length === y.length && x.every((v, i) => v === y[i]);
    const key = [planned, frame];
    if (!same(this.key, key) || (this.lacks && !this.job && this.coverage !== coverage)) {
      // (Another frame: the old line would lie across it. Else it stays until the new one is there.)
      if (this.key[1] !== frame || this.key[0] !== planned) this.path.set([]);
      this.key = key;
      this.lacks = false;
      const path = this.flown(planned), from = startTime(path), to = endTime(path), seeds = [from, ...pairs.map((p) => p.planned.t), to];
      this.job = path.n > 1 ? { job: smoothTrajectoryJob(ctx, frame, path, { seeds, budget: SMOOTH_POINTS }), from, to } : null;
    }
    const markKey = [...key, pairs];
    if (!same(this.markKey, markKey) || (this.lacksMark && this.coverage !== coverage)) {
      this.markKey = markKey;
      this.marks = pairs.flatMap((p, i) => { const m = placePass(ctx, frame, bodyIndex(p.planned.body), p, this.parents()); return m ? [{ i, ...m }] : []; });
      this.lacksMark = this.marks.length < pairs.length || this.marks.some((m) => pairs[m.i].now && !m.now);
      this.ties.set(this.marks.flatMap((m) => (m.now && !pairs[m.i].off?.onPlan ? anchorSegments(Float64Array.of(...m.at, ...m.now), this.unit) : [])));
    }
    this.coverage = coverage;
    const path = this.job?.job.step(performance.now() + SLICE_MS);
    if (path) {
      // (By time, not by count: a path may have more points than the flight has samples.)
      const { from, to } = this.job!, n = path.times.length;
      this.lacks = !n || path.times[0] > from || path.times[n - 1] < to;
      this.job = null;
      this.stats.points = path.times.length;
      this.path.set(anchorSegments(path.points, this.unit));
    }
    this.stats.ms += performance.now() - a;
    this.stats.frames++;
  }

  private clear(): void {
    this.key = this.markKey = [];
    this.job = null;
    this.marks = [];
    this.path.set([]);
    this.ties.set([]);
  }

  place(cam: Float64Array): void {
    this.path.place(cam, this.unit);
    this.ties.place(cam, this.unit);
    this.gap.place(cam, this.unit);
  }
}

/** One straight line whose ends move with every frame: written relative to the camera, so it is as sharp at either end. */
class Gap {
  private readonly ends = new Float64Array(6);
  private readonly at = new THREE.BufferAttribute(new Float32Array(6), 3).setUsage(THREE.DynamicDrawUsage);
  private readonly line: THREE.Line;
  constructor(group: THREE.Group, material: THREE.LineBasicMaterial) {
    this.line = new THREE.Line(new THREE.BufferGeometry().setAttribute('position', this.at), material);
    this.line.frustumCulled = this.line.visible = false;
    this.line.renderOrder = -1;
    group.add(this.line);
  }
  set(from: ArrayLike<number>, to: ArrayLike<number> | null): void {
    this.line.visible = to !== null;
    if (to) for (let k = 0; k < 3; k++) { this.ends[k] = from[k]; this.ends[3 + k] = to[k]; }
  }
  place(cam: Float64Array, unit: number): void {
    if (!this.line.visible) return;
    for (let k = 0; k < 6; k++) this.at.array[k] = (this.ends[k] - cam[k % 3]) / unit;
    this.at.needsUpdate = true;
  }
}

/** Lines drawn relative to a point of theirs near the camera (scene.ts: float32 is enough there). */
class Pieces {
  private all: { line: THREE.Line; anchor: Float64Array }[] = [];
  constructor(private readonly group: THREE.Group, private readonly material: THREE.LineBasicMaterial) {}
  set(segs: readonly AnchoredSegment[]): void {
    for (const s of this.all) {
      s.line.geometry.dispose();
      this.group.remove(s.line);
    }
    this.all = segs.map((s) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(s.verts, 3));
      const line = new THREE.Line(g, this.material);
      line.frustumCulled = false;
      line.renderOrder = -2;
      this.group.add(line);
      return { line, anchor: s.anchor };
    });
  }
  place(cam: Float64Array, unit: number): void {
    for (const { line, anchor } of this.all) line.position.set((anchor[0] - cam[0]) / unit, (anchor[1] - cam[1]) / unit, (anchor[2] - cam[2]) / unit);
  }
}
