/** One orbit's line on the map (#265), made anew only when what is seen of it has changed. The virtual orbit has one, and its phasing orbit. */
import type { FrameSpec } from './frames';
import type { V3 } from './orbit-elements';
import { MAP } from './palette';
import { bodyIndex } from './physics';
import type { View } from './virtual-drag';
import { VirtualLine, dashCount, dashes, whole } from './virtual-line';
import type { Motion } from './virtual-orbit';
import { measure, shapeOf, traceDashes, type Tracer } from './virtual-trace';

/** What is drawn: the time, the camera and the bodies, all in the frame; the frame's axes are the rows of `axes`. */
export interface VirtualFrame {
  t: number;
  camera: ArrayLike<number>;
  look: ArrayLike<number>;
  axes: ArrayLike<number>;
  bodies: Float64Array;
  lens: { f: number; cx: number; cy: number };
  /** The canvas's place, client px. */
  canvas: { left: number; top: number };
  /** The frame, and how places in it are found at other times (virtual-trace.ts). */
  spec: FrameSpec;
  tracer(body: number): Tracer;
  /** Goes up as more of the ephemeris arrives. */
  coverage: number;
}

export class OrbitDrawing {
  readonly line = new VirtualLine(MAP.virtual, 1000);
  private lineOf = '';
  private lineAt = [NaN, NaN, NaN];
  private lineMotion: Motion | null = null;
  /** Tests: what is drawn, and how often the line has been made anew and how long that took last, ms. */
  shape = '';
  readonly drawn = { count: 0, ms: 0 };

  /** The path as it goes in this frame, and the ellipse of this instant, which its handles are on: one line where they are the same. */
  /** `of`: the orbit as it was made, the same one until it is changed; `m`: as it is now. */
  draw(of: Motion, m: Motion, v: View, body: ArrayLike<number>, f: VirtualFrame, inFrame: (p: V3) => V3, how: { still: boolean; editing: boolean; quiet: boolean }): void {
    const { still, editing } = how;
    this.line.quiet(how.quiet);
    // The point nearest the camera: the line is as fine as it has to be there, and as exact.
    let near = 0, least = Infinity;
    for (let k = 0; k < 64; k++) {
      const p = m.pointE((k * Math.PI) / 32), d = Math.hypot(p[0] - v.cam[0], p[1] - v.cam[1], p[2] - v.cam[2]);
      if (d < least) { least = d; near = k; }
    }
    const count = dashCount((2 * Math.PI * m.a * v.f) / least);
    // Its drift and its craft's way since: once they show (a third and half a px), or every frame would make the line anew.
    const px = (Math.PI / 180) * ((m.orbit.ra * v.f) / least), L = this.lineAt, o = m.orbit;
    const turned = Math.max(...[o.raanDeg - L[0], o.argPeDeg - L[1]].map((d) => Math.abs(((d + 540) % 360) - 180))) * px > 0.33;
    const fast = Math.sqrt(m.of.gm * (2 / o.rp - 1 / m.a)), gone = this.shape !== 'ring' && (Math.abs(f.t - L[2]) * fast * v.f) / least > 0.5;
    const key = `${near} ${count} ${editing} ${still} ${JSON.stringify(f.spec)} ${f.coverage} ${body[0]} ${body[1]} ${body[2]} ${Array.from(f.axes).join()}`;
    if (key !== this.lineOf || of !== this.lineMotion || turned || gone) {
      const began = performance.now();
      this.lineOf = key;
      this.lineMotion = of;
      this.lineAt = [o.raanDeg, o.argPeDeg, f.t];
      const tr = f.tracer(bodyIndex(o.body)), s = shapeOf(m, f.t, tr), way = s.kind === 'ring' || still ? null : measure(m, f.t, s, tr, f.camera);
      this.shape = still ? 'slot' : s.kind;
      const w = (-o.argPeDeg * Math.PI) / 180;
      const guides = editing ? [m.point(0), m.point(Math.PI), m.point(w), m.point(w + Math.PI)] : [];
      const thin = still || s.kind === 'path', at = (x: number) => inFrame(m.pointE(x));
      this.line.set({
        ellipse: thin ? whole(at) : dashes(at, count), thin, guides: guides.map(inFrame), fades: !s.closed,
        path: way ? traceDashes(m, f.t, s, tr, dashCount((way.rev * v.f) / Math.max(way.least, 0.01 * o.rp)), VirtualLine.parts) : [],
        anchor: way && s.kind === 'path' && way.least < least ? way.near : inFrame(m.pointE((near * Math.PI) / 32)),
      });
      this.drawn.count++;
      this.drawn.ms = performance.now() - began;
    }
    this.line.group.visible = true;
  }
}
