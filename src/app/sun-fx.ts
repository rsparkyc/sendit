/**
 * The Sun's light around its disc. Purely cosmetic; reads mesh positions the scene already set.
 *
 * A full-screen bloom pass (UnrealBloomPass) would mean an EffectComposer, losing the canvas MSAA and the stencil the
 * faint-revolution lines rely on. The only bright thing in the scene is the Sun, so its light is drawn directly, as
 * shaders on a few quads (no image assets). What is drawn follows how large the disc is on screen, in two looks that
 * cross-fade (`flareAt`, `detailAt`) while it is some 20 to 70 px across:
 *
 * Far away, a bright star. A small halo stands at the Sun's depth, so a planet in front hides the part it covers. Over
 * the scene lies the glare, as an eye or a lens makes it: a white core, a smooth tail with no edge, fine uneven rays
 * that melt into it, and a few faint ghosts along the line through the screen center. Its strength is the fraction of
 * the disc that no body covers (circle-overlap of angular discs, on the CPU: no GPU readback), so it fades as a planet
 * slides over the Sun and is gone when the Sun is hidden. It also fades out as the Sun leaves the screen.
 *
 * Close up, a place. No glare; a corona with streamers around the limb, a thin chromosphere and limb darkening
 * (sun-corona.ts), and prominences standing on the surface (sun-prominences.ts). All at their own depth, so planets
 * cover them, and an eclipse leaves the corona around the planet's limb.
 *
 * Motion (drifting filaments, a flare now and then) follows `phase`, wall time in seconds. It asks for no frames
 * itself: `animating` says whether a new phase would show, and the app then redraws at a low rate (main.ts, sunTick).
 */
import * as THREE from 'three';
import { NOISE, SCREEN, makeCorona, patchSurface, type CoronaUniforms } from './sun-corona';
import { makeProminences, type ProminenceUniforms } from './sun-prominences';

/** Fraction of a disc of angular radius `a` covered by a disc of angular radius `b` at separation `d` (flat approximation). */
export function discCover(a: number, b: number, d: number): number {
  if (d >= a + b) return 0;
  if (d <= b - a) return 1; // sun inside the occluder
  if (d <= a - b) return (b * b) / (a * a); // occluder wholly inside the sun's disc
  const a2 = a * a, b2 = b * b;
  const x = (d * d + a2 - b2) / (2 * d * a);
  const y = (d * d + b2 - a2) / (2 * d * b);
  const area = a2 * Math.acos(Math.min(1, Math.max(-1, x))) + b2 * Math.acos(Math.min(1, Math.max(-1, y)))
    - 0.5 * Math.sqrt(Math.max(0, (-d + a + b) * (d + a - b) * (d - a + b) * (d + a + b)));
  return Math.min(1, area / (Math.PI * a2));
}

/** Smooth step in the logarithm of the size, so that zooming (exponential) crosses it evenly. */
function logStep(from: number, to: number, px: number): number {
  const x = Math.min(1, Math.max(0, Math.log(Math.max(px, 1e-9) / from) / Math.log(to / from)));
  return x * x * (3 - 2 * x);
}
/** Strength of the glare (1 far away, 0 with the disc resolved) for a disc of radius `px` CSS px. */
export const flareAt = (px: number): number => 1 - logStep(7, 34, px);
/** Strength of the corona, limb and texture (0 far away, 1 with the disc resolved). */
export const detailAt = (px: number): number => logStep(9, 36, px);
/** The prominences come a little later: under this they would be a pixel or two of noise. */
export const prominencesAt = (px: number): number => logStep(24, 80, px);
/** Disc radius, CSS px, from which their motion can be seen. */
const MOVES_PX = 40;

interface Ghost { t: number; size: number; color: number; opacity: number }

/** Ghost positions as a multiple of the Sun's offset from screen center (1 = at the Sun, -1 = mirrored); size of the screen's shorter side. */
const GHOSTS: readonly Ghost[] = [
  { t: 0.5, size: 0.022, color: 0xffd9a0, opacity: 0.10 },
  { t: -0.22, size: 0.045, color: 0xa8d4ff, opacity: 0.05 },
  { t: -0.6, size: 0.085, color: 0xc4b4ff, opacity: 0.035 },
];

// A quad of `uSize` px (half its side) around the Sun or a ghost, at the depth of `center`.
const QUAD_VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
uniform vec3 uCenter;
uniform vec2 uSize; // half its side, in NDC
varying vec2 vQ;
void main() {
  vQ = position.xy;
  gl_Position = projectionMatrix * viewMatrix * vec4(uCenter, 1.0);
  gl_Position.xy += position.xy * uSize * gl_Position.w;
  #include <logdepthbuf_vertex>
}`;

// The star's image: r in CSS px. Core, then a tail like a lens's (a power law), taken to exactly 0 at the quad's edge.
const GLARE_FRAG = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
uniform float uHalf;  // half the quad's side, CSS px
uniform float uDisc;  // the disc's radius, CSS px
uniform float uGain;
uniform float uRays;
uniform float uCore;  // how far the disc is burned out: it shows its own face as this goes to 0
varying vec2 vQ;
${NOISE}
float around(float a, float n, float seed) { // noise around the circle, n cells
  float x = a / 6.2831853 * n, i = floor(x), f = x - i;
  f = f * f * (3.0 - 2.0 * f);
  return mix(hash12(vec2(i, seed)), hash12(vec2(mod(i + 1.0, n), seed)), f);
}
void main() {
  #include <logdepthbuf_fragment>
  float q = length(vQ);
  if (q >= 1.0) discard;
  float r = q * uHalf, w = 1.0 - q * q;
  w *= w;
  float s = max(uDisc, 1.6);
  float core = exp(-pow(r / (s * 1.35 + 1.5), 2.0)) * uCore;
  float e = max(0.0, r - s);
  float near = 0.55 / (1.0 + pow(e / 7.0, 2.0));
  float tail = 0.16 / (1.0 + pow(e / 26.0, 1.7));
  float i = core + (near + tail) * mix(smoothstep(0.75 * s, 1.1 * s, r), 1.0, uCore);
  if (uRays > 0.0) {
    float a = atan(vQ.y, vQ.x) + 3.14159265;
    float ray = pow(around(a, 97.0, 1.0), 5.0) * (0.35 + 0.9 * around(a, 23.0, 2.0)) + 0.6 * pow(around(a, 211.0, 3.0), 6.0);
    float len = 14.0 + 38.0 * around(a, 41.0, 4.0);
    i += uRays * ray * exp(-e / len) * smoothstep(3.0, 16.0, e);
  }
  i *= w * uGain;
  vec3 tint = mix(vec3(1.0, 0.80, 0.55), vec3(1.0, 0.97, 0.91), smoothstep(0.0, 0.7, i));
  gl_FragColor = vec4(dithered(min(i, 1.0) * tint), 1.0);
}`;

const GHOST_FRAG = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
uniform vec3 uColor;
uniform float uGain;
varying vec2 vQ;
${NOISE}
void main() {
  #include <logdepthbuf_fragment>
  float q = length(vQ);
  if (q >= 1.0) discard;
  gl_FragColor = vec4(dithered(uColor * uGain * (0.55 + 0.45 * q * q) * (1.0 - smoothstep(0.62, 1.0, q))), 1.0);
}`;

function quad(uniforms: Record<string, THREE.IUniform>, fragmentShader: string, depthTest: boolean): THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial> {
  const u = { uCenter: { value: new THREE.Vector3() }, uSize: { value: new THREE.Vector2() }, ...uniforms };
  const m = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({ uniforms: u, vertexShader: QUAD_VERT, fragmentShader, ...SCREEN, depthTest }));
  m.frustumCulled = false;
  return m;
}

export class SunFx {
  /** Set false to drop all of it (no Sun; tests, before / after screenshots). */
  enabled = true;
  /** Hold still (prefers-reduced-motion). */
  still = false;
  /** Tests: the phase to hold, s, or null for the clock. */
  hold: number | null = null;
  private readonly halo: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly glare: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly ghosts: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>[] = [];
  private readonly overlay = new THREE.Scene();
  private readonly ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, -1, 1);
  private readonly corona: THREE.Mesh;
  private readonly prominences: THREE.Mesh;
  private readonly surface = { value: 0 };
  private readonly u: CoronaUniforms & ProminenceUniforms;
  private readonly s = new THREE.Vector3();
  private readonly b = new THREE.Vector3();
  private readonly v = new THREE.Vector3();
  private readonly m4 = new THREE.Matrix4();
  /** Last frame's state, for tests: the Sun's visible fraction, the strength of the glare and its ghosts, of the corona, of the prominences, the disc's radius (px), and its place on the canvas (px). */
  readonly state = { visible: 0, flare: 0, corona: 0, prominences: 0, sunPx: 0, x: 0, y: 0 };
  /** Whether a frame at a later phase would look different: the disc is resolved and some of what moves is on screen. */
  animating = false;

  constructor(scene: THREE.Scene, sun: THREE.Mesh | null) {
    const phase = { value: 0 };
    this.u = {
      uW: { value: 1 }, uProj: { value: new THREE.Vector4() }, uSun: { value: new THREE.Vector3() }, uViewToSun: { value: new THREE.Matrix3() }, uSunToView: { value: new THREE.Matrix3() },
      uDetail: { value: 0 }, uPx: { value: 1 }, uPhase: phase, uR: { value: 1 }, uPerPx: { value: 1 }, uShow: { value: 0 },
    };
    this.corona = makeCorona(this.u);
    this.prominences = makeProminences(this.u);
    const glare = (rays: number) => ({ uHalf: { value: 1 }, uDisc: { value: 1 }, uGain: { value: 0 }, uRays: { value: rays }, uCore: { value: 1 } });
    this.halo = quad(glare(0), GLARE_FRAG, true);
    this.glare = quad(glare(0.2), GLARE_FRAG, false);
    // Before the transparent lines, so they draw over the light.
    this.halo.renderOrder = this.corona.renderOrder = -4;
    this.prominences.renderOrder = -3;
    for (const m of [this.halo, this.corona, this.prominences]) {
      m.visible = false;
      scene.add(m);
    }
    this.overlay.add(this.glare);
    for (const g of GHOSTS) {
      const m = quad({ uColor: { value: new THREE.Color().setHex(g.color, THREE.LinearSRGBColorSpace) }, uGain: { value: 0 } }, GHOST_FRAG, false);
      this.ghosts.push(m);
      this.overlay.add(m);
    }
    if (sun) {
      // Finer than the shared sphere (64 x 32), whose flat edges would show against the rim.
      sun.geometry = new THREE.SphereGeometry(1, 256, 128);
      patchSurface(sun.material as THREE.Material, this.surface);
    }
  }

  /**
   * Place all of it. Positions are camera-relative render units (the camera sits at the origin),
   * `sun` the Sun mesh, `bodies` every body mesh (scale = radius), `w`, `h` the canvas in CSS px.
   */
  update(camera: THREE.PerspectiveCamera, sun: THREE.Mesh, bodies: readonly THREE.Mesh[], w: number, h: number): void {
    const st = this.state;
    this.halo.visible = this.corona.visible = this.prominences.visible = this.glare.visible = this.animating = false;
    st.visible = st.flare = st.corona = st.prominences = 0;
    const S = this.s.copy(sun.position);
    const ds = S.length();
    const rs = sun.scale.x;
    this.surface.value = 1;
    if (!this.enabled || !(ds > rs)) return; // (inside the Sun: nothing sensible to draw)
    const fpx = h / 2 / Math.tan((camera.fov * Math.PI) / 360); // px per unit angle-tangent
    const sunPx = (rs / Math.sqrt(ds * ds - rs * rs)) * fpx; // the limb's, not the center plane's: larger close up
    st.sunPx = sunPx;
    const detail = detailAt(sunPx);
    this.surface.value = detail;

    // Occlusion: how much of the Sun's disc the nearer bodies cover.
    const as = Math.asin(Math.min(1, rs / ds));
    let visible = 1;
    for (const m of bodies) {
      if (m === sun || !m.visible) continue;
      const B = this.b.copy(m.position);
      const db = B.length();
      const rb = m.scale.x;
      if (db <= rb) { visible = 0; break; } // camera inside a body
      if (db >= ds) continue; // behind the Sun
      const ab = Math.asin(rb / db);
      const d = Math.acos(Math.min(1, Math.max(-1, B.dot(S) / (db * ds))));
      visible *= 1 - discCover(as, ab, d);
      if (visible <= 0) break;
    }

    // Screen position of the Sun's center.
    const p = this.v.copy(S).applyMatrix4(camera.matrixWorldInverse);
    const ahead = p.z < 0;
    p.applyMatrix4(camera.projectionMatrix);
    const x = (p.x * w) / 2, y = (p.y * h) / 2; // px from screen center, y up
    // Fade out over a margin as the Sun leaves the screen.
    const margin = 0.15 * Math.min(w, h);
    const edge = Math.min(w / 2 + margin - Math.abs(x), h / 2 + margin - Math.abs(y));
    const onScreen = ahead ? Math.min(1, Math.max(0, edge / margin)) : 0;
    const flare = visible * onScreen * flareAt(sunPx);
    st.visible = visible;
    st.flare = flare;
    st.x = x + w / 2;
    st.y = h / 2 - y;

    // Far away: the halo in the scene, the glare over it.
    const minDim = Math.min(w, h);
    const place = (m: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>, half: number, gain: number) => {
      const u = m.material.uniforms;
      m.visible = gain > 0.002;
      u.uSize.value.set((2 * half) / w, (2 * half) / h);
      u.uGain.value = gain;
      if (u.uHalf) {
        u.uHalf.value = half;
        u.uDisc.value = sunPx;
        u.uCore.value = 1 - logStep(7, 20, sunPx);
      }
    };
    place(this.halo, 44 + sunPx * 2, ahead ? 0.5 * flareAt(sunPx) : 0);
    this.halo.material.uniforms.uCenter.value.copy(S);
    place(this.glare, minDim * 0.3 + sunPx * 2, flare);
    // The overlay's camera is the canvas itself, -1 to 1.
    this.glare.material.uniforms.uCenter.value.set(p.x, p.y, 0);
    GHOSTS.forEach((g, i) => {
      place(this.ghosts[i], g.size * minDim, g.opacity * flare);
      this.ghosts[i].material.uniforms.uCenter.value.set(p.x * g.t, p.y * g.t, 0);
    });

    // Close up. (Off screen: nothing to draw, or to move.)
    const reach = sunPx * 5 + margin;
    const near = Math.abs(x) < w / 2 + reach && Math.abs(y) < h / 2 + reach && (ahead || ds < 6 * rs);
    st.corona = near ? detail : 0;
    st.prominences = near ? prominencesAt(sunPx) : 0;
    this.corona.visible = st.corona > 0.002;
    this.prominences.visible = st.prominences > 0.002;
    if (!this.corona.visible) return;
    const u = this.u, e = camera.projectionMatrix.elements;
    u.uProj.value.set(e[0], e[5], e[8], e[9]);
    const V = this.v.copy(S).applyMatrix4(camera.matrixWorldInverse);
    u.uW.value = Math.max(-V.z, rs * 0.01);
    u.uSun.value.copy(V).divideScalar(rs);
    u.uSunToView.value.setFromMatrix4(this.m4.makeRotationFromQuaternion(sun.quaternion).premultiply(camera.matrixWorldInverse));
    u.uViewToSun.value.copy(u.uSunToView.value).transpose();
    u.uDetail.value = st.corona;
    u.uShow.value = st.prominences;
    u.uPx.value = sunPx;
    u.uR.value = rs;
    u.uPerPx.value = 1 / fpx;
    const seen = sunPx * 1.4;
    this.animating = !this.still && this.hold === null && visible > 0 && sunPx > MOVES_PX && ahead && Math.abs(x) < w / 2 + seen && Math.abs(y) < h / 2 + seen;
  }

  /** Before drawing: what moves is as it is at wall time `now` (ms). */
  setTime(now: number): void {
    this.u.uPhase.value = this.hold ?? (this.still ? 0 : now / 1000);
  }

  /** Draw the glare over what the renderer just drew. */
  renderOverlay(renderer: THREE.WebGLRenderer): void {
    if (!this.enabled || !this.glare.visible) return;
    const auto = renderer.autoClear;
    renderer.autoClear = false;
    renderer.render(this.overlay, this.ortho);
    renderer.autoClear = auto;
  }
}
