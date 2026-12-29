/**
 * The flight as planned on the map (issue #351): a quiet line under the flight's own, a mark at each planned pass, and a thin
 * line from there to where the flight is now expected to pass.
 *
 * A PASS IS SEEN FROM ITS BODY. In a frame that goes with the body, each point is placed at its own time, as the flight's line
 * is, so being late does not look like missing. In any other frame the body has moved on between the two passes, by its
 * whole orbital speed; there the planned pass is put beside the body as it is at the expected pass.
 */
import * as THREE from 'three';
import { computeFrame, newFrameState, toFrame, type FrameSpec } from './frames';
import { MAP } from './palette';
import { anchorSegments, type AnchoredSegment, type FrameContext, type FramePath, type SlicedJob } from './paths';
import type { PassPair } from './profile-view';
import type { SceneLayer } from './scene';
import { smoothTrajectoryJob } from './smooth-path';
import type { AppState } from './store';
import { SAMPLE_STRIDE, trajectoryFrom } from './trajectory';
import { REPLAY_SAMPLE_STRIDE } from './mission-layer';

/** Longest a frame spends on the line, ms. */
const SLICE_MS = 6;
/** Points added to it, at most, so that it is as smooth as the flight's own line (smooth-path.ts) at its start, its passes and its end. */
const SMOOTH_POINTS = 5000;

export interface PassMark { i: number; at: Float64Array; now: Float64Array | null }

/** Where a pass's closest points are in a frame, the planned one and the one expected (header); null without the bodies' places. */
export function placePass(ctx: FrameContext, frame: FrameSpec, body: number, p: PassPair): Omit<PassMark, 'i'> | null {
  const pos = new Float64Array(3 * ctx.count), vel = new Float64Array(3 * ctx.count), fs = newFrameState();
  const put = (at: readonly number[], t: number): Float64Array | null => {
    if (!ctx.evaluate(t, pos, vel)) return null;
    computeFrame(frame, { count: ctx.count, pos, vel, gm: ctx.gm, t, orient: ctx.orient, pole: ctx.pole, sunward: ctx.sunward }, fs);
    const x = new Float64Array([0, 1, 2].map((k) => pos[3 * body + k] + at[k])), q = new Float64Array(3);
    toFrame(fs, x, 0, q, 0);
    return q;
  };
  const withBody = 'center' in frame && frame.center === body;
  const at = put(p.planned.at, withBody || !p.now ? p.planned.t : p.now.t);
  return at && { at, now: p.now && put(p.now.at, p.now.t) };
}

export class ProfileMap implements SceneLayer {
  readonly group = new THREE.Group();
  marks: PassMark[] = [];
  private readonly line = new THREE.LineBasicMaterial({ color: MAP.profile, transparent: true, opacity: 0.5, depthWrite: false });
  private readonly tie = new THREE.LineBasicMaterial({ color: MAP.profile, transparent: true, opacity: 0.28, depthWrite: false });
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

  constructor(private readonly unit: number) {
    this.group.renderOrder = -2; // under every line of the flight
  }

  setResolution(): void {}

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
      const x = planned.samples, n = x.length / REPLAY_SAMPLE_STRIDE, seven = new Float64Array(n * SAMPLE_STRIDE);
      for (let i = 0; i < n; i++) seven.set(x.subarray(i * REPLAY_SAMPLE_STRIDE, i * REPLAY_SAMPLE_STRIDE + SAMPLE_STRIDE), i * SAMPLE_STRIDE);
      const from = x[0], to = x[(n - 1) * REPLAY_SAMPLE_STRIDE], seeds = [from, ...pairs.map((p) => p.planned.t), to];
      this.job = n > 1 ? { job: smoothTrajectoryJob(ctx, frame, trajectoryFrom(seven), { seeds, budget: SMOOTH_POINTS }), from, to } : null;
    }
    const markKey = [...key, pairs];
    if (!same(this.markKey, markKey) || (this.lacksMark && this.coverage !== coverage)) {
      this.markKey = markKey;
      this.marks = pairs.flatMap((p, i) => { const m = placePass(ctx, frame, bodyIndex(p.planned.body), p); return m ? [{ i, ...m }] : []; });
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
