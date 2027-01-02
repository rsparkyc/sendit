/**
 * three.js rendering. Everything is positioned in frame coordinates (float64,
 * meters) on the CPU and handed to three.js relative to the camera, which sits
 * at the scene origin (floating origin): the float32 values the GPU sees are
 * small wherever precision matters, so there is no jitter in low orbit or at
 * 30 AU. Render units are kilometers.
 *
 * Depth: a logarithmic depth buffer (three.js `logarithmicDepthBuffer`, which
 * writes gl_FragDepth = log2(1 + w) / log2(1 + far)) covers near = 1 m to
 * far = 1e12 km with roughly constant relative precision; with 24-bit depth that
 * is about 2^-24 * ln(1e15) ≈ 2e-6 relative depth resolution at every range,
 * i.e. a few cm at 10,000 km. The scene is a few dozen draw calls, so losing
 * early-z (the cost of writing gl_FragDepth) is irrelevant.
 *
 * Labels and markers are DOM elements positioned each frame (see labels.ts).
 */
import type { PathSplit } from './ahead';
import * as THREE from 'three';
import { Sky, SKY_BG } from './sky';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { CONE_FILL_FALLOFF, CONE_FILL_PEAK, longEnough, type AnchoredSegment, type Bound, type ConeMesh } from './paths';
import { BodyVisuals } from './body-visuals';
import { fillLayers, fillPlan, type FillPlan } from './fill-cost';
import { GLOW_DIM, GLOW_FAINT, glowSpan, glowUniform, mayShine, patchGlow, type GlowSpan, type GlowUniform } from './orbit-glow';
import { MAP } from './palette';
import type { PickView } from './path-pick';
import { SunFx } from './sun-fx';

export const UNIT = 1000; // meters per render unit

export interface SceneLayer {
  readonly group: THREE.Object3D;
  /** Before every render, with the camera's place. */
  place(cam: Float64Array): void;
  /** The canvas, CSS px. */
  setResolution(w: number, h: number): void;
}

export interface BodyVisual {
  readonly radius: number; // m
  readonly color: string;
  readonly emissive: boolean;
}

/**
 * Lines are not culled, but three.js still asks where each one's middle is, to sort them: the middle as it would work that out, without the
 * second pass over the vertices for a radius that nobody asks for.
 */
function sortSphere(v: Float32Array): THREE.Sphere {
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
  for (let i = 0; i < v.length; i += 3) {
    const x = v[i], y = v[i + 1], z = v[i + 2];
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
    if (z < z0) z0 = z;
    if (z > z1) z1 = z;
  }
  return new THREE.Sphere(new THREE.Vector3((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2), Infinity);
}

class AnchoredLine {
  readonly group = new THREE.Group();
  private segs: { of: AnchoredSegment; anchor: Float64Array; line: THREE.Line; over: THREE.Line | null; lit: GlowSpan | null; first: number; count: number }[] = [];
  /** The vertices drawn as last set (setRange); null: the segments have changed since. */
  private range: [number, number] | null = null;
  /** The same lines a second time, in the material `over` (the faint revolutions' glow); drawn while visible. */
  readonly overGroup = new THREE.Group();
  constructor(readonly material: THREE.LineBasicMaterial, private readonly over?: THREE.LineBasicMaterial) {
    this.overGroup.visible = false;
  }

  /** (A segment that was there already keeps its geometry on the GPU.) */
  set(segments: AnchoredSegment[]): void {
    this.range = null;
    // Years of low orbit before a dragged burn are hundreds of segments that stay in their places.
    let same = 0;
    while (same < segments.length && this.segs[same]?.of === segments[same]) same++;
    const rest = this.segs.splice(same);
    const had = new Map(rest.map((s) => [s.of, s]));
    for (let i = same; i < segments.length; i++) had.delete(segments[i]);
    const kept = new Map(rest.filter((s) => !had.has(s.of)).map((s) => [s.of, s]));
    for (const s of had.values()) this.drop(s.line);
    let first = same ? this.segs[same - 1].first + this.segs[same - 1].count - 1 : 0; // segments share an endpoint, but for `apart` ones
    for (let i = same; i < segments.length; i++) {
      const s = segments[i];
      const count = s.verts.length / 3;
      if (s.apart) first++;
      const old = kept.get(s);
      if (old) {
        this.segs.push({ of: s, anchor: s.anchor, line: old.line, over: old.over, lit: old.lit, first, count });
        first += count - 1;
        continue;
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(s.verts, 3));
      if (s.glow) g.setAttribute('glow', new THREE.BufferAttribute(s.glow, 3));
      g.boundingSphere = sortSphere(s.verts);
      const line = new THREE.Line(g, this.material);
      line.frustumCulled = false; // bounding spheres would be computed in anchor space; cheap to skip
      const over = this.over ? new THREE.Line(g, this.over) : null;
      if (over) over.frustumCulled = false;
      this.segs.push({ of: s, anchor: s.anchor, line, over, lit: over && s.glow ? glowSpan(s.glow) : null, first, count });
      first += count - 1;
    }
    this.show(this.segs);
  }

  /** Have just these lines in the group: a line that is not drawn costs time in every frame too, and years of low orbit are hundreds of them in each of five groups. */
  private show(segs: { line: THREE.Line; over: THREE.Line | null }[]): void {
    this.group.children = segs.map((s) => s.line);
    for (const l of this.group.children) l.parent = this.group;
    if (!this.over) return;
    this.overGroup.children = segs.map((s) => s.over!);
    for (const l of this.overGroup.children) l.parent = this.overGroup;
  }

  /** Draw only vertices [from, to] of the whole polyline (global vertex indices, inclusive). */
  setRange(from: number, to: number): void {
    if (this.range && this.range[0] === from && this.range[1] === to) return;
    this.range = [from, to];
    const shown: typeof this.segs = [];
    for (const s of this.segs) {
      const a = Math.max(from, s.first) - s.first;
      const b = Math.min(to, s.first + s.count - 1) - s.first;
      if (!(b > a)) continue;
      s.line.geometry.setDrawRange(a, b - a + 1);
      shown.push(s);
    }
    this.show(shown);
  }

  /** Of the second set, draw only what the glow can be on: a few of the hundreds of pieces that years of low orbit are. */
  shine(u: GlowUniform): void {
    if (this.overGroup.visible) for (const s of this.segs) if (s.over) s.over.visible = !!s.lit && mayShine(s.lit, u.value);
  }

  clear(): void {
    for (const s of this.segs) this.drop(s.line);
    this.overGroup.children = [];
    this.segs = [];
    this.range = null;
  }

  private drop(line: THREE.Line): void {
    line.geometry.dispose();
    this.group.remove(line);
  }

  place(cam: Float64Array): void {
    for (const s of this.segs) {
      s.line.position.set((s.anchor[0] - cam[0]) / UNIT, (s.anchor[1] - cam[1]) / UNIT, (s.anchor[2] - cam[2]) / UNIT);
      s.over?.position.copy(s.line.position);
    }
  }
}

/**
 * Burn arcs: screen-space thick lines (three.js Line2, width in CSS px), so a
 * powered arc reads as different from a coast by width, not only by color.
 * Depth-tested like the trajectory, so the far side hides behind a planet.
 */
/**
 * The error band's filled envelope (issue #179): strips from the centre flight out to each sample flight and each
 * slice's cross-section (paths.ts coneFill), carrying a gradient coordinate t per vertex (0 on the centre flight,
 * 1 on the samples). The fragment shader turns the interpolated t into a brightness,
 * CONE_FILL_PEAK * exp(-CONE_FILL_FALLOFF * t^2), so the fade is computed per pixel; the fills are max-blended,
 * so overlaps don't add up and a pixel takes its brightest (innermost) fill. Nothing is drawn past the outermost
 * sample lines, so the bound stays a hard edge. Drawn over a dark sky only.
 */
class ConeFills {
  readonly group = new THREE.Group();
  segs: { anchor: Float64Array; mesh: THREE.Mesh<THREE.BufferGeometry> }[] = [];
  private readonly materials = new Map<number, THREE.ShaderMaterial>();
  private material(hex: number): THREE.ShaderMaterial {
    let m = this.materials.get(hex);
    if (!m) {
      m = new THREE.ShaderMaterial({
        uniforms: { color: { value: new THREE.Color(hex) }, peak: { value: CONE_FILL_PEAK }, falloff: { value: CONE_FILL_FALLOFF } },
        vertexShader: `attribute float t;
varying float vT;
void main() {
  vT = t;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`,
        fragmentShader: `uniform vec3 color;
uniform float peak;
uniform float falloff;
varying float vT;
void main() {
  float t = clamp(vT, 0.0, 1.0);
  gl_FragColor = vec4(color * (peak * exp(-falloff * t * t)), 1.0);
}`,
        side: THREE.DoubleSide, depthWrite: false, transparent: true, blending: THREE.CustomBlending, blendEquation: THREE.MaxEquation,
      });
      this.materials.set(hex, m);
    }
    return m;
  }
  set(meshes: (ConeMesh & { hex: number })[]): void {
    this.clear();
    for (const s of meshes) {
      if (s.index.length < 3) continue;
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(s.verts, 3));
      g.setAttribute('t', new THREE.BufferAttribute(s.t, 1));
      g.setIndex(new THREE.BufferAttribute(s.index, 1));
      const mesh = new THREE.Mesh(g, this.material(s.hex));
      mesh.frustumCulled = false;
      this.group.add(mesh);
      this.segs.push({ anchor: s.anchor, mesh });
    }
  }
  clear(): void {
    for (const s of this.segs) {
      s.mesh.geometry.dispose();
      this.group.remove(s.mesh);
    }
    this.segs = [];
  }
  place(cam: Float64Array): void {
    for (const s of this.segs) s.mesh.position.set((s.anchor[0] - cam[0]) / UNIT, (s.anchor[1] - cam[1]) / UNIT, (s.anchor[2] - cam[2]) / UNIT);
  }
}

/** The camera layer of the pieces that go into the coarse picture. */
const COARSE_LAYER = 1;
/** The fills are under every line at their level, whichever way they are drawn (else a line's brightness would jump between the two). */
const FILL_ORDER = -0.5;

/**
 * The band's fills where they lie many layers deep over the map (fill-cost.ts): drawn first into a smaller picture, which is
 * then stretched over the map. It is a smooth gradient, and most of its edges have one of the band's lines on them. What hides
 * the fill (the planets) does so in full sharpness: the picture has no depth, and is behind everything that has. A frame that
 * only moves the glow uses the picture again.
 */
class CoarseFill {
  /** Drawn in the scene in the fills' place. */
  readonly mesh: THREE.Mesh;
  /** Layers over the map as last estimated, and the picture's size as a share of the map's (0: not used). For window.sendit. */
  layers = 0;
  scale = 0;
  private was: FillPlan | null = null;
  private readonly target = new THREE.WebGLRenderTarget(1, 1, { depthBuffer: false });
  private readonly m = new THREE.Matrix4();
  private readonly clear = new THREE.Color();

  constructor(private readonly fills: readonly ConeFills[]) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    this.mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
      uniforms: { picture: { value: this.target.texture } },
      vertexShader: `varying vec2 vUv;
void main() {
  vUv = 0.5 * position.xy + 0.5;
  gl_Position = vec4(position.xy, 0.9999999, 1.0);
}`,
      fragmentShader: `uniform sampler2D picture;
varying vec2 vUv;
void main() { gl_FragColor = vec4(texture2D(picture, vUv).rgb, 1.0); }`,
      depthWrite: false, transparent: true, blending: THREE.CustomBlending, blendEquation: THREE.MaxEquation,
    }));
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.mesh.renderOrder = FILL_ORDER;
  }

  /** With the camera and the fills in place: choose how each piece is drawn, and draw the picture. `w`, `h`: the map in CSS px. */
  update(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera, w: number, h: number): void {
    const meshes = this.fills.flatMap((f) => (f.group.visible ? f.segs.map((s) => s.mesh) : []));
    const layers = meshes.map((x) => {
      const p = x.position;
      this.m.makeTranslation(p.x, p.y, p.z).premultiply(camera.matrixWorldInverse).premultiply(camera.projectionMatrix);
      return fillLayers(x.geometry.getAttribute('position').array, x.geometry.index!.array, this.m.elements);
    });
    const same = this.was?.coarse.length === meshes.length ? this.was : null;
    const { coarse, scale } = (this.was = fillPlan(layers, w, h, renderer.getPixelRatio(), same));
    meshes.forEach((x, i) => x.layers.set(coarse[i] ? COARSE_LAYER : 0));
    this.layers = layers.reduce((a, b) => a + b, 0);
    this.scale = scale;
    this.mesh.visible = scale > 0;
    if (!scale) return;
    const tw = Math.max(1, Math.floor(w * scale)), th = Math.max(1, Math.floor(h * scale));
    if (this.target.width !== tw || this.target.height !== th) this.target.setSize(tw, th);
    this.clear.copy(renderer.getClearColor(this.clear));
    const alpha = renderer.getClearAlpha();
    renderer.setRenderTarget(this.target);
    renderer.setClearColor(0x000000, 1);
    camera.layers.set(COARSE_LAYER);
    renderer.render(scene, camera);
    camera.layers.set(0);
    renderer.setRenderTarget(null);
    renderer.setClearColor(this.clear, alpha);
  }
}

class ThickAnchoredLine {
  readonly group = new THREE.Group();
  private segs: { anchor: Float64Array; line: Line2; bound?: Bound; hex: number; arc: number }[] = [];
  /** One material per color (each stage flies in its own color, palette.ts) and opacity (percent). */
  private readonly materials = new Map<string, LineMaterial>();
  private readonly res = new THREE.Vector2(1, 1);
  constructor(private readonly make: (hex: number) => LineMaterial) {}
  private material(hex: number, opacity = 1): LineMaterial {
    const pct = Math.round(opacity * 100);
    const key = `${hex} ${pct}`;
    let m = this.materials.get(key);
    if (!m) {
      m = this.make(hex);
      m.opacity *= pct / 100;
      m.resolution.copy(this.res);
      this.materials.set(key, m);
    }
    return m;
  }
  setResolution(w: number, h: number): void {
    this.res.set(w, h);
    for (const m of this.materials.values()) m.resolution.set(w, h);
  }
  /** `bound`: the extent of the whole line a segment belongs to (see hideShort). */
  set(segments: (AnchoredSegment & { hex: number; bound?: Bound; arc: number })[]): void {
    this.clear();
    for (const s of segments) {
      const g = new LineGeometry();
      g.setPositions(s.verts);
      const line = new Line2(g, this.material(s.hex));
      line.frustumCulled = false;
      this.group.add(line);
      this.segs.push({ anchor: s.anchor, line, bound: s.bound, hex: s.hex, arc: s.arc });
    }
  }
  clear(): void {
    for (const s of this.segs) {
      s.line.geometry.dispose();
      this.group.remove(s.line);
    }
    this.segs = [];
  }
  place(cam: Float64Array): void {
    for (const s of this.segs) s.line.position.set((s.anchor[0] - cam[0]) / UNIT, (s.anchor[1] - cam[1]) / UNIT, (s.anchor[2] - cam[2]) / UNIT);
  }
  setOpacity(of: (arc: number) => number): void {
    for (const s of this.segs) s.line.material = this.material(s.hex, of(s.arc));
  }
  /** Hide the lines shorter than `minPx` on screen: round caps would make each a dot (paths.ts longEnough). */
  hideShort(cam: Float64Array, pxPerRadian: number, minPx: number): void {
    for (const s of this.segs) s.line.visible = !s.bound || longEnough(s.bound, cam, pxPerRadian, minPx);
  }
}

/** Burn arc width, CSS px. */
const BURN_ARC_PX = 4.5;

/**
 * A reference plane disc (equator or an orbital plane): translucent, fading rim, depth-tested but
 * not depth-writing. Drawn procedurally in the fragment shader from the distance to the center (no
 * texture, so it is smooth at any size or zoom): solid core, raised-cosine fade to zero at the rim,
 * faint rings every quarter radius anti-aliased with screen-space derivatives (about one device
 * pixel wide at any zoom), and a little ordered noise so the alpha gradient does not band on a
 * dark background. Uses the logarithmic depth chunks so it still intersects the globe correctly.
 */
class PlaneDisc {
  readonly mesh: THREE.Mesh;
  readonly material: THREE.ShaderMaterial;
  constructor(color: number) {
    this.material = new THREE.ShaderMaterial({
      uniforms: { uColor: { value: new THREE.Color(color) }, uOpacity: { value: 0.25 } },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      vertexShader: /* glsl */ `
        #include <common>
        #include <logdepthbuf_pars_vertex>
        varying vec2 vLocal;
        void main() {
          vLocal = position.xy;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          #include <logdepthbuf_vertex>
        }`,
      fragmentShader: /* glsl */ `
        #include <common>
        #include <logdepthbuf_pars_fragment>
        uniform vec3 uColor;
        uniform float uOpacity;
        varying vec2 vLocal;
        void main() {
          #include <logdepthbuf_fragment>
          float r = length(vLocal);
          if (r >= 1.0) discard;
          float fade = r < 0.55 ? 1.0 : 0.5 + 0.5 * cos(PI * (r - 0.55) / 0.45);
          // Rings at r = 0.25, 0.5, 0.75: distance to the nearest ring in pixels via fwidth.
          float q = r * 4.0;
          float w = max(fwidth(q), 1e-6);
          float d = abs(q - floor(q + 0.5)) / w;
          float ring = (q > 0.5 && q < 3.5) ? (1.0 - smoothstep(0.5, 1.5, d)) * 0.5 : 0.0;
          float a = min(1.0, fade * (0.55 + ring)) * uOpacity;
          // Interleaved gradient noise, +-0.5/255: breaks up 8-bit banding of the fade.
          float n = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
          a = clamp(a + (n - 0.5) / 255.0, 0.0, 1.0);
          gl_FragColor = vec4(uColor, a);
          #include <colorspace_fragment>
        }`,
    });
    this.mesh = new THREE.Mesh(new THREE.CircleGeometry(1, 192), this.material);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.mesh.renderOrder = 1; // after the opaque globe, before the trajectory lines are blended over it
  }
}

/** Rotation axis: north half red, south half blue, through the poles to `length` from the center. */
class AxisLine {
  readonly group = new THREE.Group();
  constructor() {
    const mk = (sign: number, color: number) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0, 0, 0, sign]), 3));
      const l = new THREE.Line(g, new THREE.LineBasicMaterial({ color }));
      l.frustumCulled = false;
      return l;
    };
    this.group.add(mk(1, 0xff6b6b), mk(-1, 0x6bb6ff));
    this.group.visible = false;
  }
}

export interface OverlayPose {
  /** Center in frame coordinates, m. */
  pos: ArrayLike<number>;
  /** Body-fixed (or plane) -> frame rotation, row-major 3x3; its third column is the plane normal / pole. */
  rot: ArrayLike<number>;
  /** Disc radius or axis half-length, m. */
  size: number;
  opacity?: number;
}

export class SceneView {
  readonly renderer: THREE.WebGLRenderer;
  private sized = false;
  readonly camera: THREE.PerspectiveCamera;
  private readonly scene = new THREE.Scene();
  /** Stars and the Milky Way (sky.ts). */
  readonly sky = new Sky();
  private readonly bodies: THREE.Mesh[] = [];
  private readonly paths: AnchoredLine[] = [];
  private readonly trajectory: AnchoredLine;
  private readonly trajectoryPast: AnchoredLine;
  /** Revolutions far from the time cursor, drawn faint so a body wrapped many times stays visible. */
  private readonly trajectoryFarBefore: AnchoredLine;
  private readonly trajectoryFarAfter: AnchoredLine;
  /** The flown path after the bright stretch, when the cursor is well before now. */
  private readonly trajectoryFarPast: AnchoredLine;
  private readonly burnArcs: ThickAnchoredLine;
  /** From the first burn ahead on: the flight with the burns ahead (blue), and the one with none of them (as `trajectory`). */
  private readonly planned: AnchoredLine;
  private readonly plannedFaint: AnchoredLine;
  private readonly plannedOld: AnchoredLine;
  private readonly coast: AnchoredLine;
  private readonly coastFaint: AnchoredLine;
  private readonly way: AnchoredLine;
  /** The orbit after a burn as it was when the gizmo was grabbed. */
  private readonly ghost: AnchoredLine;
  /** The error band's outermost sample flights: 1 px lines (cheaper than the fat Line2 they were; #195). */
  private readonly bandLines: AnchoredLine;
  private readonly coastBandLines: AnchoredLine;
  /** The same around the coast while a burn fires: replaced many times a second, the rest of the band is not. */
  private readonly cutLines: AnchoredLine;
  private readonly cutFills = new ConeFills();
  /** The band's fill (issue #179). */
  private readonly bandFills = new ConeFills();
  /** Both, where they are too many layers to draw as they are. */
  readonly coarseFill = new CoarseFill([this.bandFills, this.cutFills]);
  /** The traveling glow (orbit-glow.ts): one uniform per body line, then the trajectory's. */
  readonly glow: GlowUniform[];
  /** How strong the glow is, 0 to 1, and the clock of the Sun's prominences, s: both stop while the map rests (map-loop.ts). */
  readonly glowLevel = { value: 1 };
  clock = 0;
  /** The glow's own materials over the faint lines, and the one that goes with the color of what is ahead. */
  private readonly litMaterials: THREE.LineBasicMaterial[];
  private readonly farAfterLit: THREE.LineBasicMaterial;
  /** While the glow runs the trajectory is dimmer (GLOW_DIM), else 1; and whether it is of a plan no longer current. */
  private glowDim = 1;
  private stale = false;
  private readonly equatorDisc: PlaneDisc;
  private readonly targetDisc: PlaneDisc;
  private readonly axis = new AxisLine();
  private readonly overlayPos = { equator: new Float64Array(3), target: new Float64Array(3), axis: new Float64Array(3) };
  private readonly m4 = new THREE.Matrix4();
  private readonly trajectoryMaterial: THREE.LineBasicMaterial;
  private readonly light: THREE.PointLight;
  private readonly lightBody: number;

  constructor(canvas: HTMLCanvasElement, visuals: readonly BodyVisual[], lightBody: number) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, logarithmicDepthBuffer: true, stencil: true });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
    this.renderer.setClearColor(SKY_BG);
    this.scene.add(this.sky.group);
    this.camera = new THREE.PerspectiveCamera(50, 1, 1e-3, 1e12);
    this.camera.up.set(0, 0, 1);
    this.lightBody = lightBody;
    const sphere = new THREE.SphereGeometry(1, 64, 32);
    for (const v of visuals) {
      const color = new THREE.Color(v.color);
      const mat = v.emissive ? new THREE.MeshBasicMaterial({ color }) : new THREE.MeshLambertMaterial({ color });
      const m = new THREE.Mesh(sphere, mat);
      m.scale.setScalar(v.radius / UNIT);
      m.frustumCulled = false;
      this.scene.add(m);
      this.bodies.push(m);
      const line = new AnchoredLine(new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.45, depthWrite: false }));
      this.scene.add(line.group);
      this.paths.push(line);
    }
    this.trajectoryMaterial = new THREE.LineBasicMaterial({ color: MAP.coast, transparent: true, opacity: 0.9, depthWrite: false });
    this.trajectory = new AnchoredLine(this.trajectoryMaterial);
    this.trajectoryPast = new AnchoredLine(new THREE.LineBasicMaterial({ color: MAP.coastPast, transparent: true, opacity: 1, depthWrite: false }));
    this.burnArcs = new ThickAnchoredLine((color) => new LineMaterial({ color, linewidth: BURN_ARC_PX, worldUnits: false, transparent: true, opacity: 0.95, depthWrite: false }));
    this.planned = new AnchoredLine(new THREE.LineBasicMaterial({ color: MAP.planned, transparent: true, opacity: 0.95, depthWrite: false }));
    this.plannedOld = new AnchoredLine(new THREE.LineBasicMaterial({ color: MAP.planned, transparent: true, opacity: 0.35, depthWrite: false }));
    // Its own material: the coast carries no glow (the craft is planned to fly the blue line).
    this.coast = new AnchoredLine(new THREE.LineBasicMaterial({ color: MAP.coast, transparent: true, opacity: 0.75, depthWrite: false }));
    this.ghost = new AnchoredLine(new THREE.LineBasicMaterial({ color: MAP.ghost, transparent: true, opacity: 0.4, depthWrite: false }));
    this.ghost.group.renderOrder = -2; // under every line of the flight
    this.scene.add(this.ghost.group);
    this.way = new AnchoredLine(new THREE.LineBasicMaterial({ color: MAP.coast, transparent: true, opacity: 0.95, depthWrite: false }));
    this.way.group.renderOrder = 1; // over the flights of the times dragged through
    this.scene.add(this.way.group);
    this.bandLines = new AnchoredLine(new THREE.LineBasicMaterial({ color: MAP.band, transparent: true, opacity: 0.3, depthWrite: false }));
    this.coastBandLines = new AnchoredLine(new THREE.LineBasicMaterial({ color: MAP.coast, transparent: true, opacity: 0.3, depthWrite: false }));
    this.cutLines = new AnchoredLine(new THREE.LineBasicMaterial({ color: MAP.coast, transparent: true, opacity: 0.3, depthWrite: false }));
    this.equatorDisc = new PlaneDisc(0x9fc6ff);
    this.targetDisc = new PlaneDisc(0xffd36b);
    this.scene.add(this.equatorDisc.mesh, this.targetDisc.mesh, this.axis.group);
    // Faint revolutions: each pixel is drawn at most once per frame (stencil), so 160 overlapping revolutions of a
    // parking orbit stay one faint trace instead of saturating into an opaque band over the planet.
    const far = (color: number) => new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.1, depthWrite: false, stencilWrite: true, stencilRef: 1, stencilFunc: THREE.NotEqualStencilFunc, stencilZPass: THREE.ReplaceStencilOp });
    // (One material: what has been flown, before and after the cursor's stretch.)
    const flown = far(MAP.coastPast);
    // Their glow is drawn over them, on its own: in the line itself, an unlit revolution drawn first would keep a lit one off its pixels.
    const lit = (color: number) => new THREE.LineBasicMaterial({ color, transparent: true, opacity: GLOW_FAINT, depthWrite: false });
    const flownLit = lit(MAP.coastPast);
    this.trajectoryFarBefore = new AnchoredLine(flown, flownLit);
    this.trajectoryFarPast = new AnchoredLine(flown, flownLit);
    // First, so that where it shares a pixel with a faint line ahead, what has been flown is seen.
    this.trajectoryFarBefore.group.renderOrder = this.trajectoryFarPast.group.renderOrder = -1;
    this.farAfterLit = lit(MAP.coast);
    this.trajectoryFarAfter = new AnchoredLine(far(MAP.coast), this.farAfterLit);
    const plannedLit = lit(MAP.planned);
    this.plannedFaint = new AnchoredLine(far(MAP.planned), plannedLit);
    this.litMaterials = [flownLit, this.farAfterLit, plannedLit];
    this.coastFaint = new AnchoredLine(far(MAP.coast));
    this.scene.add(this.trajectory.group, this.trajectoryPast.group, this.trajectoryFarBefore.group, this.trajectoryFarPast.group, this.trajectoryFarAfter.group, this.coastFaint.group, this.plannedFaint.group, this.bandFills.group, this.bandLines.group, this.coastBandLines.group, this.cutFills.group, this.cutLines.group, this.coast.group, this.plannedOld.group, this.planned.group, this.burnArcs.group, this.coarseFill.mesh);
    // What was flown stays on top of what is ahead: on a closed orbit the coast runs over the same ellipse and would hide it.
    this.trajectoryPast.group.renderOrder = 1;
    for (const l of this.faintLines()) {
      l.overGroup.renderOrder = 1;
      this.scene.add(l.overGroup);
    }
    this.burnArcs.group.renderOrder = 2;
    this.glow = [...this.paths.map(glowUniform), glowUniform()];
    this.light = new THREE.PointLight(0xffffff, 3, 0, 0);
    this.scene.add(this.light, new THREE.AmbientLight(0xffffff, 0.06));
    this.visuals = new BodyVisuals(this.renderer, this.bodies, lightBody); // textures, IAU orientation, rings
    this.sunFx = new SunFx(this.scene, lightBody < 0 ? null : this.bodies[lightBody]); // after the visuals: they look at the Sun's material
    if (lightBody < 0) this.sunFx.enabled = false;
    if (typeof window !== 'undefined') (window as { senditSunFx?: SunFx }).senditSunFx = this.sunFx; // tests
  }

  /** The Sun's glare, corona and prominences (sun-fx.ts). */
  readonly sunFx: SunFx;

  /** Lines something else keeps, in frame coordinates. */
  private readonly layers: SceneLayer[] = [];
  addLayer(l: SceneLayer): void {
    this.layers.push(l);
    this.scene.add(l.group);
    l.setResolution(this.renderer.domElement.clientWidth, this.renderer.domElement.clientHeight);
  }

  /** Surface textures and orientation (body-visuals.ts). */
  readonly visuals: BodyVisuals;

  resize(w: number, h: number): void {
    // (Setting a size empties the canvas, also the same one again: while a bar over the map is made taller, it would flicker.)
    const was = this.renderer.getSize(new THREE.Vector2());
    if (this.sized && was.x === w && was.y === h) return;
    this.sized = true;
    this.renderer.setSize(w, h, false);
    this.burnArcs.setResolution(w, h);
    for (const l of this.layers) l.setResolution(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  /** Switch the line materials between three.js's own shader and the one with the traveling glow. */
  setGlow(on: boolean): void {
    this.paths.forEach((l, i) => patchGlow(l.material, on ? this.glow[i] : null, 'line', this.glowLevel));
    const u = on ? this.glow[this.paths.length] : null;
    for (const l of [this.trajectory, this.trajectoryPast, this.planned]) patchGlow(l.material, u, 'line', this.glowLevel);
    for (const m of this.litMaterials) patchGlow(m, u, 'over', this.glowLevel);
    for (const l of this.faintLines()) l.overGroup.visible = on;
    this.glowDim = on ? GLOW_DIM : 1;
    this.setTrajectoryDim(this.stale);
  }

  /** The revolutions drawn faint, each pixel once, that carry the glow. */
  private faintLines(): AnchoredLine[] {
    return [this.trajectoryFarBefore, this.trajectoryFarPast, this.trajectoryFarAfter, this.plannedFaint];
  }

  setBodyPath(i: number, segs: AnchoredSegment[] | null): void {
    if (segs) this.paths[i].set(segs);
    else this.paths[i].clear();
  }

  /** Draw the target's orbit line stronger than the others; -1: no body is the target. */
  setTargetPath(i: number): void {
    this.paths.forEach((l, k) => { l.material.opacity = k === i ? 0.9 : 0.45; });
  }

  /** The spacecraft trajectory up to the first burn ahead (all of it when there is none): green before the split, purple after (setTrajectorySplit). */
  setTrajectory(segs: AnchoredSegment[] | null): void {
    for (const l of [this.trajectory, this.trajectoryPast, this.trajectoryFarBefore, this.trajectoryFarPast, this.trajectoryFarAfter]) {
      if (segs) l.set(segs);
      else l.clear();
    }
  }

  /**
   * Powered arcs, drawn thick over the trajectory, each in its stage's color (palette.ts). One shorter on screen
   * than the line is wide is not drawn: its node marker shows it.
   */
  setBurnArcs(segs: (AnchoredSegment & { hex: number; bound: Bound; arc: number })[] | null): void {
    if (segs && segs.length) this.burnArcs.set(segs);
    else this.burnArcs.clear();
  }

  /** How bright each burn's arc is (0 to 1; by its `arc`): as the path it lies on. */
  setBurnArcOpacity(of: (arc: number) => number): void {
    this.burnArcs.setOpacity(of);
  }

  /** From the first burn ahead (or the one firing) on: the planned flight, in a bright and a faint part, and dimmed what of the bright one is of the edit before (empty: none). */
  setPlanned(planned: AnchoredSegment[], plannedFaint: AnchoredSegment[], old: AnchoredSegment[] = []): void {
    this.planned.set(planned);
    this.plannedFaint.set(plannedFaint);
    this.plannedOld.set(old);
  }

  /** The coast without it, likewise. */
  setCoast(coast: AnchoredSegment[], coastFaint: AnchoredSegment[]): void {
    this.coast.set(coast);
    this.coastFaint.set(coastFaint);
  }

  get ghostSegments(): number {
    return this.ghost.group.children.length;
  }

  /** The orbit as it was at the grab, during a gizmo drag (empty: none). */
  setGhost(segs: AnchoredSegment[]): void {
    this.ghost.set(segs);
  }

  get waySegments(): number {
    return this.way.group.children.length;
  }

  /** What a burn slides along while its time is dragged (empty: none). */
  setWay(segs: AnchoredSegment[]): void {
    this.way.set(segs);
  }

  /** The error band around what is ahead, each fill in the color of its line (null: none). */
  setBand(lines: AnchoredSegment[] | null, coastLines: AnchoredSegment[] = [], fills: (ConeMesh & { hex: number })[] | null = null): void {
    this.bandLines.set(lines ?? []);
    this.coastBandLines.set(coastLines);
    this.bandFills.set(fills ?? []);
  }

  /** The band around the coast while a burn fires (empty: none). */
  setCutBand(lines: AnchoredSegment[], fills: (ConeMesh & { hex: number })[]): void {
    this.cutLines.set(lines);
    this.cutFills.set(fills);
  }

  /** What follows now on the trajectory's own line: purple, or while a burn fires the rest of it, as planned. */
  setTrajectoryFiring(on: boolean): void {
    for (const m of [this.trajectory.material, this.trajectoryFarAfter.material, this.farAfterLit]) m.color.set(on ? MAP.planned : MAP.coast);
  }

  /** Dim the trajectory (e.g. it belongs to a plan that is no longer current). */
  setTrajectoryDim(dim: boolean): void {
    for (const l of [this.trajectory, this.trajectoryPast]) l.group.visible = true;
    this.stale = dim;
    const k = this.glowDim; // all of them alike, so that they stand to each other as without the glow
    this.trajectoryPast.material.opacity = k;
    this.trajectoryMaterial.opacity = k * (dim ? 0.35 : 0.9);
    this.planned.material.opacity = k * (dim ? 0.35 : 0.95);
    this.plannedOld.material.opacity = k * 0.35;
    this.coast.material.opacity = k * (dim ? 0.3 : 0.75);
  }

  /** Split the trajectory's line as `x` (ahead.ts splitPath) has it, the flown path away from the cursor at `flown` opacity. */
  setTrajectorySplit(x: PathSplit, flown: number): void {
    this.trajectoryFarBefore.setRange(...x.flownBefore);
    this.trajectoryPast.setRange(...x.flown);
    this.trajectoryFarPast.setRange(...x.flownAfter);
    this.trajectory.setRange(...x.coast);
    this.trajectoryFarAfter.setRange(...x.coastFaint);
    this.trajectoryFarBefore.material.opacity = flown * this.glowDim;
  }

  /** Tests and before / after screenshots: the faint revolutions without the draw-once stencil (and at the old opacity). */
  setFaintAccumulate(on: boolean): void {
    for (const { material: m } of [this.trajectoryFarAfter, this.plannedFaint, this.coastFaint]) {
      m.stencilWrite = !on;
      m.opacity = on ? 0.12 : 0.1;
      m.needsUpdate = true;
    }
  }

  /** Reference geometry overlays (null hides): equatorial disc, a target's orbital-plane disc, the rotation axis. */
  setOverlays(equator: OverlayPose | null, target: OverlayPose | null, axis: OverlayPose | null): void {
    const pose = (o: THREE.Object3D, p: OverlayPose, keep: Float64Array) => {
      const r = p.rot;
      this.m4.set(r[0], r[1], r[2], 0, r[3], r[4], r[5], 0, r[6], r[7], r[8], 0, 0, 0, 0, 1);
      o.quaternion.setFromRotationMatrix(this.m4);
      o.scale.setScalar(p.size / UNIT);
      keep.set([p.pos[0], p.pos[1], p.pos[2]]);
    };
    for (const [d, p, k] of [[this.equatorDisc, equator, this.overlayPos.equator], [this.targetDisc, target, this.overlayPos.target]] as const) {
      d.mesh.visible = !!p;
      if (p) {
        pose(d.mesh, p, k);
        d.material.uniforms.uOpacity.value = p.opacity ?? 0.25;
      }
    }
    this.axis.group.visible = !!axis;
    if (axis) pose(this.axis.group, axis, this.overlayPos.axis);
  }

  setPathVisible(i: number, visible: boolean): void {
    this.paths[i].group.visible = visible;
  }

  /**
   * Render with the camera at `cam` looking at `target` (frame coords, m).
   * bodyPos holds frame coordinates of every body; axes are the frame's axes in ICRF (rows), for the sky.
   */
  render(cam: Float64Array, target: Float64Array, bodyPos: Float64Array, axes: ArrayLike<number>): void {
    const c = this.camera;
    c.position.set(0, 0, 0);
    c.lookAt((target[0] - cam[0]) / UNIT, (target[1] - cam[1]) / UNIT, (target[2] - cam[2]) / UNIT);
    c.updateMatrixWorld();
    this.sky.update(axes, c, this.renderer.getPixelRatio());
    for (let i = 0; i < this.bodies.length; i++) {
      this.bodies[i].position.set((bodyPos[3 * i] - cam[0]) / UNIT, (bodyPos[3 * i + 1] - cam[1]) / UNIT, (bodyPos[3 * i + 2] - cam[2]) / UNIT);
      this.paths[i].place(cam);
    }
    this.trajectory.place(cam);
    this.trajectoryPast.place(cam);
    this.trajectoryFarBefore.place(cam);
    this.trajectoryFarPast.place(cam);
    this.trajectoryFarAfter.place(cam);
    this.burnArcs.place(cam);
    for (const l of this.layers) l.place(cam);
    this.burnArcs.hideShort(cam, this.pixelRadius(1, 1), BURN_ARC_PX);
    for (const l of [this.ghost, this.way, this.planned, this.plannedFaint, this.plannedOld, this.coast, this.coastFaint, this.bandLines, this.coastBandLines, this.bandFills, this.cutLines, this.cutFills]) l.place(cam);
    for (const [o, k] of [[this.equatorDisc.mesh, this.overlayPos.equator], [this.targetDisc.mesh, this.overlayPos.target], [this.axis.group, this.overlayPos.axis]] as const) {
      if (o.visible) o.position.set((k[0] - cam[0]) / UNIT, (k[1] - cam[1]) / UNIT, (k[2] - cam[2]) / UNIT);
    }
    const l = this.lightBody;
    if (l >= 0) this.light.position.copy(this.bodies[l].position);
    this.visuals.update(c, this.renderer.domElement.clientHeight);
    const el = this.renderer.domElement;
    if (l >= 0) this.sunFx.update(c, this.bodies[l], this.bodies, el.clientWidth, el.clientHeight);
    this.coarseFill.update(this.renderer, this.scene, c, el.clientWidth, el.clientHeight);
    this.redraw();
  }

  /** Draw the last frame again with the same camera and positions (only the orbits' glow, or the Sun's prominences, have moved). */
  redraw(): void {
    for (const l of this.faintLines()) l.shine(this.glow[this.paths.length]);
    this.sunFx.setTime(1000 * this.clock);
    this.renderer.render(this.scene, this.camera);
    this.sunFx.renderOverlay(this.renderer);
  }

  /** The camera's lens in CSS px: px per unit of slope off its axis, and where that axis goes through the canvas (setViewOffset). */
  lens(): { f: number; cx: number; cy: number } {
    const el = this.renderer.domElement, p = this.camera.projectionMatrix.elements;
    return { f: (p[5] * el.clientHeight) / 2, cx: ((1 - p[8]) * el.clientWidth) / 2, cy: ((1 + p[9]) * el.clientHeight) / 2 };
  }

  /** Pixel radius of a sphere of radius r (m) at distance d (m). */
  pixelRadius(r: number, d: number): number {
    const h = this.renderer.domElement.clientHeight;
    return (r / d) * (h / 2 / Math.tan((this.camera.fov * Math.PI) / 360));
  }

  /**
   * Project a frame-coordinate point to CSS pixels; null if behind the camera.
   * Must be called after render() (uses the camera matrices it set).
   */
  project(p: ArrayLike<number>, pi: number, cam: Float64Array, out: { x: number; y: number }): boolean {
    const v = this.tmp.set((p[pi] - cam[0]) / UNIT, (p[pi + 1] - cam[1]) / UNIT, (p[pi + 2] - cam[2]) / UNIT);
    v.applyMatrix4(this.camera.matrixWorldInverse);
    if (v.z >= 0) return false;
    v.applyMatrix4(this.camera.projectionMatrix);
    const el = this.renderer.domElement;
    out.x = (v.x * 0.5 + 0.5) * el.clientWidth;
    out.y = (-v.y * 0.5 + 0.5) * el.clientHeight;
    return true;
  }
  /** What project() uses, for searches over many points (path-pick.ts). After render(). */
  pickView(cam: Float64Array): PickView {
    const el = this.renderer.domElement;
    return { cam, view: this.camera.matrixWorldInverse.elements, proj: this.camera.projectionMatrix.elements, width: el.clientWidth, height: el.clientHeight };
  }
  /**
   * A frame-coordinate direction in camera view space: x right, y down on
   * screen, z toward the camera (unit in, unit out). After render().
   */
  viewDir(d: ArrayLike<number>, di: number, out: { x: number; y: number; z: number }): void {
    const v = this.tmp.set(d[di], d[di + 1], d[di + 2]).transformDirection(this.camera.matrixWorldInverse);
    out.x = v.x;
    out.y = -v.y;
    out.z = v.z;
  }
  private readonly tmp = new THREE.Vector3();
}
