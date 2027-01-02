/**
 * Surface textures, orientation and Saturn's rings for the body meshes that
 * scene.ts creates. Display only.
 *
 * ORIENTATION. Each body mesh gets a sphere built in the body-fixed frame of
 * body-rotation.ts (x through the prime meridian, z along the IAU pole) with
 * u = east longitude / 360 and v = (latitude + 90) / 180; every shipped map is
 * re-encoded to that convention by scripts/make-planet-textures.py. Per frame
 * the mesh rotation is frameAxes * R(t), with R(t) the body-fixed -> ICRF (IAU; for Earth the launch code's model, see orientation.ts)
 * rotation at simulation time t and frameAxes the ICRF -> frame rotation of the
 * current plotting frame (frames.ts), because the scene is drawn in frame
 * coordinates. The app passes the simulation time and frame axes each frame
 * (setTime, from main.ts); until it has, bodies stay flat-colored. The image
 * credits link lives in the app's status bar (hud.ts).
 *
 * SHAPE. Phobos and Deimos are drawn as they are (moon-shapes.ts), the others as spheres.
 *
 * LOADING (tier choice: texture-tiers.ts). Nothing is fetched before the first frame is drawn.
 * Each body has bundled tiers (512 wide, and 1024 or 2048) and, when the build carries the streamed-tier
 * manifest, larger ones (4096, 8192) fetched from /textures/. A body's base tier is fetched once it is at
 * least LO_PX pixels in radius on screen; larger tiers only while it is in view and its on-screen size
 * calls for them (wantedTier), one fetch at a time, largest body first, streamed ones only after the page
 * has gone idle once. A fetch the body no longer wants (camera moved away, with hysteresis) is aborted.
 * A newly ready tier cross-fades in over FADE_MS (both maps sampled in the shader) so there is no pop.
 * The flat color stays until a texture is decoded and uploaded, and stays for good if loading fails.
 * Textures are decoded off the main thread (createImageBitmap) where available and uploaded before they
 * are shown. GPU memory is estimated (w * h * 4 * 4/3 with mipmaps) and held under a device-dependent
 * budget (gpuBudget) by evicting the least recently wanted textures; tiers above the one wanted are freed
 * KEEP_MS after they stop being wanted (checked on a timer too, as the app draws frames only on demand). Tiers wider than the device's MAX_TEXTURE_SIZE or width cap
 * (phones, low-memory devices: widthCap) are never requested; a phone takes the top tier only up close.
 *
 * LIGHTING is the scene's point light at the Sun (Lambert, so the terminator
 * follows the real Sun direction); Earth's night side shows city lights; the
 * Sun stays unlit. Earth also has an atmosphere shell, a limb haze and a cloud sphere (atmosphere.ts): the
 * clouds are an alpha map on a Lambert sphere CLOUD_HEIGHT up (so lit by the same Sun and dark at night),
 * drifting slowly with simulation time, with a bundled 1024 tier and a streamed 2048 one (cloudTier;
 * phones keep the bundled one, low-memory devices get no clouds), hidden when Earth is under CLOUD_MIN_PX
 * on screen (the log depth buffer cannot separate 8 km from the ground at that range). Saturn's rings are an annulus in its equatorial plane with
 * the planet's shadow computed per fragment.
 */
import * as THREE from 'three';
import { onPageLeaving, pageLeaving } from './page-leaving';
import { BODIES } from './physics';
import { IAU_ROTATION, bodyToIcrf, mul3 } from './body-rotation';
import { bodyOrientation } from './orientation';
import { moonShape, type MoonShape } from './moon-shapes';
import { RING_PROFILE, ringProfileTexture } from './saturn-rings';
import { type DeviceCaps, type TierSpec, cloudTier, cloudsEnabled, deviceCaps, gpuBudget, remoteTiers, shouldCancel, wantedTier } from './texture-tiers';
import { ATMO_HEIGHT, CLOUD_DRIFT_PERIOD, CLOUD_HEIGHT, HAZE_CHUNK, HAZE_DECL, makeAtmosphereShell } from './atmosphere';

const URLS = import.meta.glob('../assets/planets/*.webp', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;
function url(name: string): string | undefined {
  return URLS[`../assets/planets/${name}.webp`];
}

/** Bodies whose bundled high tier is 1024 wide (HI_WIDTH in scripts/make-planet-textures.py); the others' is 2048. */
export const HI_1024: readonly string[] = [
  'tethys', 'dione', 'rhea', 'iapetus', 'mimas', 'enceladus', 'uranus', 'miranda', 'ariel', 'umbriel', 'titania', 'oberon', 'phobos', 'deimos',
];

const LO_PX = 6;
/** Earth radius (device px) below which the cloud sphere is hidden. */
const CLOUD_MIN_PX = 24;
/** Cross-fade between tiers (ms). */
const FADE_MS = 450;
/** How long a tier is kept after it was last wanted (ms) before it is freed. */
const KEEP_MS = 5000;
const clock = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

interface Slot {
  spec: TierSpec;
  tex: THREE.Texture | null;
  bytes: number;
  state: 'none' | 'loading' | 'ready' | 'failed';
  lastWanted: number;
  abort: AbortController | null;
}

function slot(spec: TierSpec): Slot {
  return { spec, tex: null, bytes: 0, state: 'none', lastWanted: 0, abort: null };
}

/** Bundled tiers (512 and the 1024/2048 'hi') followed by streamed ones, ascending by width. */
function tiersFor(id: string, hiWidth: number): Slot[] {
  const out: TierSpec[] = [];
  const lo = url(`${id}-lo`);
  const hi = url(`${id}-hi`);
  if (lo) out.push({ width: 512, url: lo, remote: false });
  if (hi) out.push({ width: hiWidth, url: hi, remote: false });
  for (const r of remoteTiers(id)) if (r.width > (out.at(-1)?.width ?? 0)) out.push(r);
  return out.map(slot);
}

interface BodyEntry {
  index: number;
  id: string;
  mesh: THREE.Mesh;
  material: THREE.MeshLambertMaterial | null; // null for the Sun (left as scene made it)
  baseColor: THREE.Color;
  rotation: (typeof IAU_ROTATION)[string] | undefined;
  tiers: Slot[];
  /** Index of the tier on the material (-1: flat color); -2 forces the next show() to rebuild it. */
  shown: number;
  /** Tier being cross-faded out (still sampled by the shader), and when the fade began. */
  fadeFrom: Slot | null;
  fadeStart: number;
  uPrev: { value: THREE.Texture | null };
  uBlend: { value: number };
}

/** Unit sphere in the body-fixed frame, u = east longitude / 360, v = (lat + 90) / 180. With `shape`: that body's surface instead, in its mean radii. */
export function bodyFixedSphere(lonSegs = 64, latSegs = 32, shape?: MoonShape): THREE.BufferGeometry {
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  for (let j = 0; j <= latSegs; j++) {
    const v = j / latSegs;
    const lat = (v - 0.5) * Math.PI;
    for (let i = 0; i <= lonSegs; i++) {
      const u = i / lonSegs;
      const lon = u * 2 * Math.PI;
      const r = shape ? shape.radius(lat, lon) : 1;
      pos.push(r * Math.cos(lat) * Math.cos(lon), r * Math.cos(lat) * Math.sin(lon), r * Math.sin(lat));
      uv.push(u, v);
    }
  }
  const row = lonSegs + 1;
  for (let j = 0; j < latSegs; j++)
    for (let i = 0; i < lonSegs; i++) {
      const a = j * row + i, b = a + 1, c = a + row, d = c + 1;
      // counter-clockwise seen from outside (east = +u, north = +v)
      if (j > 0) idx.push(a, b, d);
      if (j < latSegs - 1) idx.push(a, d, c);
    }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(shape ? shape.normals(lonSegs, latSegs) : pos.slice(), 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeBoundingSphere();
  return g;
}

export class BodyVisuals {
  private readonly entries: BodyEntry[] = [];
  private readonly caps: DeviceCaps;
  private readonly budget: number;
  /** A fetch of a tier above the base one is in flight (one at a time). */
  private loadingBig: { e: BodyEntry | null; i: number } | null = null;
  /** Streamed tiers wait until the page has been idle once (first paint and start-up work done). */
  private idle = false;
  private frameNo = 0;
  /** Earth's detail scale (device px per radius) this frame. */
  private earthPx = 0;
  /** Time of the current update (ms, performance.now()). */
  private now = 0;
  private explicit: { t: number; axes: ArrayLike<number> } | null = null;
  private readonly rot = new Float64Array(9);
  private readonly m = new Float64Array(9);
  private readonly m4 = new THREE.Matrix4();
  private readonly frustum = new THREE.Frustum();
  private readonly pv = new THREE.Matrix4();
  private readonly sphere = new THREE.Sphere();
  private readonly v1 = new THREE.Vector3();
  private readonly nightUniform = { value: new THREE.Vector3(1, 0, 0) };
  private readonly earth: BodyEntry | undefined = undefined;
  /** Earth's night lights: bundled 1024 tier, then streamed ones; shown with Earth's day map. */
  private night: Slot[] = [];
  private nightShown = -1;
  /** Earth's cloud layer: bundled 1024 tier, then the streamed 2048 one (empty when disabled). */
  private clouds: Slot[] = [];
  private cloudShown = -1;
  private cloudMesh: THREE.Mesh | null = null;
  private cloudMat: THREE.MeshLambertMaterial | null = null;
  private atmo: THREE.Mesh | null = null;
  private readonly atmoUniforms = {
    uCenter: { value: new THREE.Vector3() },
    uR: { value: 1 },
    uRa: { value: 1 },
    uSun: { value: new THREE.Vector3(1, 0, 0) },
  };
  private readonly ring: THREE.Mesh | null = null;
  private readonly ringUniforms = {
    uSunDir: { value: new THREE.Vector3(1, 0, 0) },
    uPlanet: { value: new THREE.Vector3() },
    uPlanetR: { value: 1 },
    uCamDir: { value: new THREE.Vector3() },
    uProfile: { value: null as THREE.Texture | null },
    uInner: { value: 0 },
    uOuter: { value: 1 },
  };
  private readonly sunIndex: number;
  private readonly disabled: boolean;
  /**
   * Texture fetches in flight. They are aborted when the page starts being left (page-leaving.ts): the browser
   * would cut them off anyway, and WebKit logs each fetch it cuts off as an error ("Fetch API cannot load ...
   * due to access control checks"); an aborted tier is simply asked for again if the page stays.
   */
  private readonly inFlight = new Set<AbortController>();
  /** Bytes fetched so far, canceled and freed tiers (for tests and the HUD). */
  readonly stats = { bytes: 0, requests: 0, gpuBytes: 0, evictions: 0, cancels: 0, frees: 0 };

  /** Something has come that a full frame would show or go on from: a map, a canceled or failed one, or the page's first idle moment. */
  onChange: () => void = () => {};
  /** A map has come since the last frame. */
  private arrived = false;

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    meshes: readonly THREE.Mesh[],
    lightBody: number,
  ) {
    this.sunIndex = lightBody;
    // `#textures=0` in the URL leaves the original flat-shaded spheres untouched (for comparisons).
    this.disabled = typeof location !== 'undefined' && /(^|[#&])textures=0(&|$)/.test(location.hash);
    const nav = typeof navigator !== 'undefined' ? (navigator as Navigator & { deviceMemory?: number }) : undefined;
    const screenMin = typeof window !== 'undefined' ? Math.min(window.screen?.width ?? 1e4, window.screen?.height ?? 1e4) : 1e4;
    this.caps = deviceCaps(renderer.capabilities.maxTextureSize, nav?.maxTouchPoints ?? 0, screenMin, nav?.deviceMemory);
    this.budget = this.disabled ? 0 : gpuBudget(this.caps);
    if (this.disabled) return;
    onPageLeaving(() => { for (const a of this.inFlight) a.abort(); });
    if (typeof window !== 'undefined') {
      const ric = (window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
      const go = () => { this.idle = true; this.onChange(); };
      // Not before the first frames: wait a moment, then for an idle period (at most 3 s more).
      setTimeout(() => (ric ? ric(go, { timeout: 3000 }) : go()), 1000);
      // Frames are drawn on demand: free unwanted tiers on a timer as well, not only from update().
      setInterval(() => this.free(), 2000);
    }
    const geom = bodyFixedSphere();
    for (let i = 0; i < meshes.length && i < BODIES.length; i++) {
      const b = BODIES[i];
      const mesh = meshes[i];
      const old = mesh.material as THREE.Material & { color?: THREE.Color };
      const baseColor = old.color ? old.color.clone() : new THREE.Color(1, 1, 1);
      let material: THREE.MeshLambertMaterial | null = null;
      if (i !== lightBody) {
        const shape = moonShape(b.id);
        mesh.geometry = shape ? bodyFixedSphere(shape.columns, shape.rows - 1, shape) : geom; // the shared sphere is not disposed: scene.ts owns it
        material = new THREE.MeshLambertMaterial({ color: baseColor });
        mesh.material = material;
        old.dispose();
      }
      // High-tier widths (written by scripts/make-planet-textures.py; 2048 unless listed).
      const hiWidth = HI_1024.includes(b.id) ? 1024 : 2048;
      const e: BodyEntry = {
        index: i, id: b.id, mesh, material, baseColor, rotation: IAU_ROTATION[b.id], tiers: tiersFor(b.id, hiWidth), shown: -1,
        fadeFrom: null, fadeStart: 0, uPrev: { value: null }, uBlend: { value: 1 },
      };
      if (material) this.blendShader(e, material);
      this.entries.push(e);
    }
    this.earth = this.entries.find((e) => e.id === 'earth');
    const nightHi = url('earth-night-hi');
    if (this.earth?.material && nightHi) {
      this.night = [slot({ width: 1024, url: nightHi, remote: false }), ...remoteTiers('earth-night').filter((t) => t.width > 1024).map(slot)];
      this.earth.material.emissive.setRGB(0, 0, 0);
    }
    if (this.earth?.material) this.makeAtmosphere(this.earth);
    this.loadSunMap(this.entries.find((e) => e.index === lightBody));
    const saturn = this.entries.find((e) => e.id === 'saturn');
    if (saturn) this.ring = this.makeRing(saturn);
    if (typeof window !== 'undefined') (window as { senditVisuals?: BodyVisuals }).senditVisuals = this; // tests
  }

  /**
   * Shader hooks: the diffuse map is mixed with the outgoing tier's map while a cross-fade runs; on Earth,
   * city lights show only on the night side, fading through the terminator.
   */
  private blendShader(e: BodyEntry, mat: THREE.MeshLambertMaterial): void {
    const isEarth = e.id === 'earth';
    const night = this.nightUniform;
    const haze = !this.caps.phone; // phones: the atmosphere shell only
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uPrevMap = e.uPrev;
      shader.uniforms.uBlend = e.uBlend;
      let f = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform sampler2D uPrevMap;\nuniform float uBlend;')
        .replace(
          '#include <map_fragment>',
          [
            '#ifdef USE_MAP',
            '  vec4 sampledDiffuseColor = texture2D( map, vMapUv );',
            '  if ( uBlend < 1.0 ) sampledDiffuseColor = mix( texture2D( uPrevMap, vMapUv ), sampledDiffuseColor, uBlend );',
            '  diffuseColor *= sampledDiffuseColor;',
            '#endif',
          ].join('\n'),
        );
      if (isEarth) {
        shader.uniforms.uSunDirView = night;
        f = f
          .replace('#include <common>', `#include <common>\nuniform vec3 uSunDirView;\n${haze ? HAZE_DECL : ''}`)
          .replace('#include <opaque_fragment>', `${haze ? HAZE_CHUNK : ''}\n#include <opaque_fragment>`)
          .replace(
            '#include <lights_fragment_begin>',
            'totalEmissiveRadiance *= smoothstep(0.05, -0.15, dot(normal, uSunDirView));\n#include <lights_fragment_begin>',
          );
      }
      shader.fragmentShader = f;
    };
    mat.customProgramCacheKey = () => (isEarth ? 'tiered-earth-night' : 'tiered');
  }

  /** Atmosphere shell and (device permitting) cloud sphere, as children of Earth's mesh (unit radius). */
  private makeAtmosphere(earth: BodyEntry): void {
    const R = BODIES[earth.index].radius;
    this.atmo = makeAtmosphereShell(this.atmoUniforms);
    this.atmo.scale.setScalar(1 + ATMO_HEIGHT / R);
    earth.mesh.add(this.atmo);
    const lo = url('earth-clouds-lo');
    if (!lo || !cloudsEnabled(this.caps)) return;
    this.clouds = [slot({ width: 1024, url: lo, remote: false }), ...remoteTiers('earth-clouds').filter((t) => t.width > 1024).map(slot)];
    this.cloudMat = new THREE.MeshLambertMaterial({ color: 0xffffff, transparent: true, depthWrite: false, opacity: 0.95 });
    this.cloudMesh = new THREE.Mesh(earth.mesh.geometry, this.cloudMat);
    this.cloudMesh.name = 'clouds';
    this.cloudMesh.scale.setScalar(1 + CLOUD_HEIGHT / R);
    this.cloudMesh.renderOrder = -1;
    this.cloudMesh.frustumCulled = false;
    this.cloudMesh.visible = false;
    earth.mesh.add(this.cloudMesh);
  }

  /** Simulation time (TDB s from J2000) and frame axes (rows = frame axes in ICRF) for this frame. */
  setTime(t: number, frameAxes: ArrayLike<number>): void {
    this.explicit = { t, axes: frameAxes };
  }

  /** Widths of the tiers a body has (bundled and streamed), for tests. */
  tierWidths(id: string): number[] {
    return this.entries.find((e) => e.id === id)?.tiers.map((s) => s.spec.width) ?? [];
  }

  /** Earth's atmosphere and cloud meshes (for tests): present, visible, and the cloud map's width. */
  layers(): { atmosphere: boolean; clouds: boolean; cloudsVisible: boolean; cloudWidth: number; cloudTiers: number[] } {
    return {
      atmosphere: !!this.atmo?.parent,
      clouds: !!this.cloudMesh?.parent,
      cloudsVisible: !!this.cloudMesh?.visible,
      cloudWidth: this.cloudShown >= 0 ? this.clouds[this.cloudShown].spec.width : 0,
      cloudTiers: this.clouds.map((s) => s.spec.width),
    };
  }

  /** Width of the tier each body shows now (0: flat color), for tests. */
  shownWidths(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const e of this.entries) if (e.material) out[e.id] = e.shown >= 0 ? e.tiers[e.shown].spec.width : 0;
    if (this.night.length) out['earth-night'] = this.nightShown >= 0 ? this.night[this.nightShown].spec.width : 0;
    if (this.clouds.length) out['earth-clouds'] = this.cloudShown >= 0 ? this.clouds[this.cloudShown].spec.width : 0;
    return out;
  }

  private makeRing(saturn: BodyEntry): THREE.Mesh {
    const R = BODIES[saturn.index].radius;
    const inner = RING_PROFILE.inner / R;
    const outer = RING_PROFILE.outer / R;
    const g = new THREE.RingGeometry(inner, outer, 256, 1); // in the XY plane = body-fixed equator
    const u = this.ringUniforms;
    u.uProfile.value = ringProfileTexture();
    u.uInner.value = inner;
    u.uOuter.value = outer;
    const mat = new THREE.ShaderMaterial({
      uniforms: u,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      vertexShader: /* glsl */ `
        #include <common>
        #include <logdepthbuf_pars_vertex>
        varying vec3 vWorld;
        varying vec2 vLocal;
        varying vec3 vNormalW;
        void main() {
          vLocal = position.xy;
          vec4 w = modelMatrix * vec4(position, 1.0);
          vWorld = w.xyz;
          vNormalW = normalize(mat3(modelMatrix) * vec3(0.0, 0.0, 1.0));
          gl_Position = projectionMatrix * viewMatrix * w;
          #include <logdepthbuf_vertex>
        }`,
      fragmentShader: /* glsl */ `
        #include <common>
        #include <logdepthbuf_pars_fragment>
        uniform vec3 uSunDir;
        uniform vec3 uPlanet;
        uniform float uPlanetR;
        uniform sampler2D uProfile;
        uniform float uInner;
        uniform float uOuter;
        varying vec3 vWorld;
        varying vec2 vLocal;
        varying vec3 vNormalW;
        void main() {
          #include <logdepthbuf_fragment>
          float r = length(vLocal);
          vec4 p = texture2D(uProfile, vec2((r - uInner) / (uOuter - uInner), 0.5));
          // Planet shadow: does the ray toward the Sun pass within the planet's radius?
          vec3 toC = uPlanet - vWorld;
          float s = dot(toC, uSunDir);
          float miss = length(toC - s * uSunDir);
          float lit = (s > 0.0 && miss < uPlanetR) ? 0.04 : 1.0;
          // Seen from the unlit face, only light scattered through the ring reaches the eye.
          vec3 view = normalize(-vWorld);
          float sameSide = sign(dot(vNormalW, uSunDir)) * sign(dot(vNormalW, view));
          float face = sameSide > 0.0 ? 1.0 : 0.25 * (1.0 - p.a) + 0.08;
          gl_FragColor = vec4(p.rgb * lit * face, p.a);
          #include <colorspace_fragment>
        }`,
    });
    const ring = new THREE.Mesh(g, mat);
    ring.frustumCulled = false;
    saturn.mesh.add(ring);
    return ring;
  }

  /** Simulation time and frame axes, as given by the app each frame (setTime). */
  private timeAndAxes(): { t: number; axes: ArrayLike<number> } | null {
    return this.explicit;
  }

  /**
   * Orient, light and (re)texture the bodies. Call after the meshes have their
   * camera-relative positions for this frame and the camera matrices are updated.
   */
  update(camera: THREE.PerspectiveCamera, viewportHeight: number): void {
    if (this.disabled) return;
    this.frameNo++;
    this.now = clock();
    const ta = this.timeAndAxes();
    this.explicit = null;
    const oriented = ta !== null;
    if (ta) {
      for (const e of this.entries) {
        if (!e.rotation || e.index === this.sunIndex) continue;
        // Earth: the launch code's rotation model, the same one the surface frame turns with (orientation.ts),
        // so the ground is exactly still in that frame and launch sites sit on the right spot of the texture.
        if (e.id === 'earth') bodyOrientation(e.index, ta.t, this.rot);
        else bodyToIcrf(e.rotation, ta.t, this.rot);
        mul3(ta.axes, this.rot, this.m);
        const m = this.m;
        this.m4.set(m[0], m[1], m[2], 0, m[3], m[4], m[5], 0, m[6], m[7], m[8], 0, 0, 0, 0, 1);
        e.mesh.quaternion.setFromRotationMatrix(this.m4);
      }
    }
    const sunPos = this.entries[this.sunIndex]?.mesh.position;
    // Lighting uniforms.
    if (this.earth && sunPos) {
      this.v1.copy(sunPos).sub(this.earth.mesh.position).normalize().transformDirection(camera.matrixWorldInverse);
      this.nightUniform.value.copy(this.v1);
    }
    if (this.atmo && this.earth && sunPos) {
      const u = this.atmoUniforms;
      u.uCenter.value.copy(this.earth.mesh.position);
      u.uR.value = this.earth.mesh.scale.x;
      u.uRa.value = this.earth.mesh.scale.x * this.atmo.scale.x;
      u.uSun.value.copy(sunPos).sub(this.earth.mesh.position).normalize();
    }
    // Clouds drift eastward about the pole, driven by simulation time (deterministic).
    if (this.cloudMesh && ta) this.cloudMesh.rotation.z = ((ta.t / CLOUD_DRIFT_PERIOD) % 1) * 2 * Math.PI;
    if (this.ring && sunPos) {
      const sat = this.ring.parent as THREE.Mesh;
      const u = this.ringUniforms;
      u.uPlanet.value.copy(sat.position);
      u.uPlanetR.value = sat.scale.x;
      u.uSunDir.value.copy(sunPos).sub(sat.position).normalize();
    }

    // Level of detail.
    this.pv.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.pv);
    // In device pixels: the canvas is drawn at the renderer's pixel ratio (2 on a retina screen).
    this.caps.pixelRatio = this.renderer.getPixelRatio();
    const k = (viewportHeight * this.caps.pixelRatio) / 2 / Math.tan((camera.fov * Math.PI) / 360);
    const now = this.now;
    let best: { e: BodyEntry; i: number; px: number } | null = null;
    for (const e of this.entries) {
      if (!e.material) continue;
      const r = e.mesh.scale.x;
      const d = e.mesh.position.length();
      // Detail scale: pixels per body radius at the nearest surface point. Far away this is the on-screen
      // radius; close in it grows as the altitude shrinks, since the patch below fills the screen.
      const px = d > r ? (r / (d - r)) * k : Infinity;
      this.sphere.set(e.mesh.position, r * (e.id === 'saturn' ? 2.4 : 1));
      const inView = this.frustum.intersectsSphere(this.sphere);
      const specs = e.tiers.map((s) => s.spec);
      const want = wantedTier(specs, this.caps, px, inView, LO_PX);
      if (want >= 0) {
        // Wanted: the base tier, and every tier from the best one already here up to the wanted one (the
        // steps in between show while the larger ones load; once superseded they are freed).
        let top = 0;
        for (let i = want; i > 0; i--)
          if (e.tiers[i].state === 'ready') {
            top = i;
            break;
          }
        e.tiers[0].lastWanted = this.now;
        for (let i = top; i <= want; i++) e.tiers[i].lastWanted = this.now;
        if (e.tiers[0].state === 'none' && oriented) this.load(e.tiers, 0, e);
        // The lowest missing tier above that: each step is a complete, sharper map on its own
        // (4096 arrives well before 8192). Streamed tiers wait for the first idle period.
        if (oriented && e.tiers[0].state === 'ready') {
          let next = -1;
          for (let i = top + 1; i <= want; i++) {
            const s = e.tiers[i];
            if (s.state === 'ready' || s.state === 'failed') continue;
            if (s.state === 'none' && (!s.spec.remote || this.idle)) next = i;
            break;
          }
          if (next > 0 && (!best || px > best.px)) best = { e, i: next, px };
        }
      }
      // Abandon a fetch the body no longer wants.
      const lb = this.loadingBig;
      if (lb && lb.e === e && e.tiers[lb.i].abort && shouldCancel(specs, this.caps, lb.i, px, inView)) e.tiers[lb.i].abort!.abort();
      this.show(e, oriented, want, now);
      if (e === this.earth) this.earthPx = px;
    }
    if (best && !this.loadingBig) this.load(best.e.tiers, best.i, best.e);
    this.updateNight();
    this.updateClouds();
    if (this.frameNo % 15 === 0) this.free();
    if (this.frameNo % 30 === 0 || this.arrived) this.evict();
    this.arrived = false;
  }

  /**
   * Put the best ready tier on the material (flat color if none, or not oriented yet): the highest ready
   * tier wanted within the last KEEP_MS; while the wanted tier is not ready, a sharper one already shown
   * stays. A change between two maps cross-fades over FADE_MS.
   */
  private show(e: BodyEntry, oriented: boolean, want: number, now: number): void {
    const mat = e.material!;
    if (e.fadeFrom) {
      const f = Math.min(1, (now - e.fadeStart) / FADE_MS);
      e.uBlend.value = f;
      if (f >= 1) {
        e.fadeFrom = null;
        e.uPrev.value = null;
      }
    }
    let pick = -1;
    if (oriented) {
      for (let i = e.tiers.length - 1; i >= 0; i--) {
        const s = e.tiers[i];
        if (s.state === 'ready' && this.now - s.lastWanted <= KEEP_MS) {
          pick = i;
          break;
        }
      }
      if (pick < want && e.shown > pick && e.tiers[e.shown]?.state === 'ready') pick = e.shown;
    }
    if (pick === e.shown) return;
    const prev = e.shown >= 0 ? e.tiers[e.shown] : null;
    const next = pick >= 0 ? e.tiers[pick] : null;
    e.shown = pick;
    if (prev?.tex && next?.tex && !e.fadeFrom) {
      e.fadeFrom = prev;
      e.fadeStart = now;
      e.uPrev.value = prev.tex;
      e.uBlend.value = 0;
    } else if (!e.fadeFrom) {
      e.uPrev.value = null;
      e.uBlend.value = 1;
    }
    const hadMap = mat.map !== null;
    mat.map = next ? next.tex : null;
    mat.color.copy(next ? new THREE.Color(1, 1, 1) : e.baseColor);
    // A program rebuild only when the map appears or disappears (USE_MAP); swapping maps needs none.
    if (hadMap !== (mat.map !== null)) mat.needsUpdate = true;
  }

  /** Earth's night lights: the widest tier not wider than the day map shown, from Earth's 2048 tier up. */
  private updateNight(): void {
    const e = this.earth;
    if (!e?.material || !this.night.length) return;
    const dayWidth = e.shown >= 0 ? e.tiers[e.shown].spec.width : 0;
    let want = -1;
    if (dayWidth >= 2048)
      for (let i = 0; i < this.night.length; i++) {
        const sp = this.night[i].spec;
        if (sp.width <= dayWidth && (!sp.remote || this.idle)) want = i;
      }
    if (want >= 0) {
      this.night[want].lastWanted = this.now;
      this.night[0].lastWanted = this.now;
      const n = this.night[0].state === 'none' ? 0 : this.night[want].state === 'none' ? want : -1;
      if (n >= 0 && !this.loadingBig) this.load(this.night, n, null);
    }
    let pick = -1;
    if (e.shown >= 0)
      for (let i = this.night.length - 1; i >= 0; i--)
        if (this.night[i].state === 'ready' && this.now - this.night[i].lastWanted <= KEEP_MS) {
          pick = i;
          break;
        }
    if (pick === this.nightShown) return;
    this.nightShown = pick;
    const mat = e.material;
    const had = mat.emissiveMap !== null;
    mat.emissiveMap = pick >= 0 ? this.night[pick].tex : null;
    const on = pick >= 0 ? 1 : 0;
    mat.emissive.setRGB(on, on, on);
    if (had !== (mat.emissiveMap !== null)) mat.needsUpdate = true;
  }

  /** Earth's cloud layer: a tier picked by cloudTier from the day map shown; hidden while Earth is tiny. */
  private updateClouds(): void {
    const e = this.earth;
    const mesh = this.cloudMesh;
    if (!e || !mesh || !this.cloudMat || !this.clouds.length) return;
    const dayWidth = e.shown >= 0 ? e.tiers[e.shown].spec.width : 0;
    const want = this.earthPx >= CLOUD_MIN_PX ? cloudTier(this.clouds.map((s) => s.spec), this.caps, dayWidth, this.idle) : -1;
    if (want >= 0) {
      this.clouds[0].lastWanted = this.now;
      this.clouds[want].lastWanted = this.now;
      const n = this.clouds[0].state === 'none' ? 0 : this.clouds[want].state === 'none' ? want : -1;
      if (n >= 0 && !this.loadingBig) this.load(this.clouds, n, null);
    }
    let pick = -1;
    if (want >= 0)
      for (let i = this.clouds.length - 1; i >= 0; i--)
        if (this.clouds[i].state === 'ready' && this.now - this.clouds[i].lastWanted <= KEEP_MS) {
          pick = i;
          break;
        }
    mesh.visible = pick >= 0;
    if (pick === this.cloudShown) return;
    this.cloudShown = pick;
    const had = this.cloudMat.alphaMap !== null;
    const tex = pick >= 0 ? this.clouds[pick].tex : null;
    this.cloudMat.alphaMap = tex;
    if (had !== (tex !== null)) this.cloudMat.needsUpdate = true;
  }

  /**
   * The Sun keeps the unlit material scene.ts gave it; its one photosphere map (1024 wide) is put on that
   * material once the page has gone idle, and only if it is a plain unlit (MeshBasicMaterial) one.
   */
  private loadSunMap(e: BodyEntry | undefined): void {
    const sunUrl = url('sun-hi');
    const mat = e?.mesh.material;
    if (!sunUrl || !(mat instanceof THREE.MeshBasicMaterial) || typeof window === 'undefined') return;
    const go = () => {
      const abort = this.track(new AbortController());
      this.fetchTexture({ width: 1024, url: sunUrl, remote: false }, abort.signal)
        .then(({ tex, gpu }) => {
          mat.map = tex;
          mat.color.setRGB(1, 1, 1); // the map carries the color; tinting it with the flat color darkens it
          mat.needsUpdate = true;
          this.stats.gpuBytes += gpu;
          this.onChange();
        })
        .catch(() => {
          if (abort.signal.aborted || pageLeaving()) setTimeout(wait, 500); // cut off as the page was being left: again, if it stays
          // otherwise the flat color stays
        })
        .finally(() => this.inFlight.delete(abort));
    };
    const wait = () => (this.idle && !pageLeaving() ? go() : setTimeout(wait, 500));
    setTimeout(wait, 1000);
  }

  private async fetchTexture(spec: TierSpec, signal: AbortSignal, linear = false): Promise<{ tex: THREE.Texture; bytes: number; gpu: number }> {
    const res = await fetch(spec.url, { signal });
    if (!res.ok) throw new Error(`${spec.url}: HTTP ${res.status}`);
    const blob = await res.blob();
    this.stats.bytes += blob.size;
    this.stats.requests++;
    signal.throwIfAborted();
    // WebKit reads a Blob through an internal blob: URL. A read started in a page that is being left is refused
    // and logged as an error ("Cannot load blob:... due to access control checks", #104): do not start one.
    if (pageLeaving()) throw new DOMException('the page is being left', 'AbortError');
    let tex: THREE.Texture;
    let w: number, h: number;
    if (typeof createImageBitmap === 'function') {
      const bmp = await createImageBitmap(blob, { imageOrientation: 'flipY' });
      if (signal.aborted) {
        bmp.close();
        signal.throwIfAborted();
      }
      tex = new THREE.Texture(bmp);
      tex.flipY = false; // already flipped: row 0 is the south pole, v = 0
      w = bmp.width;
      h = bmp.height;
    } else {
      const img = new Image();
      const src = URL.createObjectURL(blob);
      img.src = src;
      await img.decode();
      URL.revokeObjectURL(src);
      signal.throwIfAborted();
      tex = new THREE.Texture(img);
      w = img.naturalWidth;
      h = img.naturalHeight;
    }
    // Color maps are sRGB; the cloud map's gray value is the cloud's opacity, used as stored.
    tex.colorSpace = linear ? THREE.NoColorSpace : THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.anisotropy = this.renderer.capabilities.getMaxAnisotropy(); // the globe is seen edge-on toward the limb
    tex.needsUpdate = true;
    // Upload now, so the frame that first samples it does not also pay for the upload.
    this.renderer.initTexture(tex);
    return { tex, bytes: blob.size, gpu: Math.round((w * h * 4 * 4) / 3) };
  }

  /** Note a fetch as in flight, so that it is aborted when the page starts being left. */
  private track(abort: AbortController): AbortController {
    this.inFlight.add(abort);
    return abort;
  }

  /** Fetch tier i of `slots` (a body's tiers, or the night lights when e is null). */
  private load(slots: Slot[], i: number, e: BodyEntry | null): void {
    const s = slots[i];
    const big = i > 0 || e === null;
    if (pageLeaving()) return; // asked for again on a later frame, if the page stays
    const abort = this.track(new AbortController());
    s.state = 'loading';
    s.abort = abort;
    if (big) this.loadingBig = { e, i };
    this.fetchTexture(s.spec, abort.signal, slots === this.clouds)
      .then(({ tex, gpu }) => {
        s.tex = tex;
        s.bytes = gpu;
        s.state = 'ready';
        this.stats.gpuBytes += gpu;
        this.arrived = true;
      })
      .catch(() => {
        if (abort.signal.aborted || pageLeaving()) {
          s.state = 'none'; // canceled: may be asked for again later
          this.stats.cancels++;
        } else s.state = 'failed'; // flat color (or the lower tier) stays
      })
      .finally(() => {
        this.inFlight.delete(abort);
        s.abort = null;
        if (big) this.loadingBig = null;
        this.onChange();
      });
  }

  private release(s: Slot): void {
    s.tex?.dispose();
    const img = s.tex?.image as ImageBitmap | undefined;
    if (img && typeof (img as ImageBitmap).close === 'function') img.close();
    s.tex = null;
    s.state = 'none';
    this.stats.gpuBytes -= s.bytes;
    s.bytes = 0;
  }

  private inUse(e: BodyEntry, s: Slot): boolean {
    return (e.shown >= 0 && e.tiers[e.shown] === s) || e.fadeFrom === s;
  }

  /** Whether a tier has not been wanted for KEEP_MS. One the last frame wanted still is, however long ago that was: an idle map draws none. */
  private unwanted(s: Slot, t: number): boolean {
    return s.lastWanted < this.now && t - s.lastWanted > KEEP_MS;
  }

  /** A cross-fade is running: each frame moves it on. */
  get fading(): boolean {
    return this.entries.some((e) => e.fadeFrom !== null);
  }

  /** A map shown has become unwanted since the last frame: the next one shows another in its place. */
  get due(): boolean {
    const t = clock();
    const gone = (s: Slot | undefined) => !!s && s.lastWanted < this.now && s.lastWanted + KEEP_MS >= this.now && t - s.lastWanted > KEEP_MS;
    return gone(this.night[this.nightShown]) || gone(this.clouds[this.cloudShown]) || this.entries.some((e) => gone(e.tiers[e.shown]));
  }

  /** Free tiers above the base that have not been wanted for KEEP_MS and are not on screen. */
  private free(): void {
    const t = clock();
    for (const e of this.entries)
      for (let i = 1; i < e.tiers.length; i++) {
        const s = e.tiers[i];
        if (s.state === 'ready' && this.unwanted(s, t) && !this.inUse(e, s)) {
          this.release(s);
          this.stats.frees++;
        }
      }
    for (let i = 0; i < this.night.length; i++) {
      const s = this.night[i];
      if (s.state === 'ready' && i !== this.nightShown && this.unwanted(s, t)) {
        this.release(s);
        this.stats.frees++;
      }
    }
    for (let i = 1; i < this.clouds.length; i++) {
      const s = this.clouds[i];
      if (s.state === 'ready' && i !== this.cloudShown && this.unwanted(s, t)) {
        this.release(s);
        this.stats.frees++;
      }
    }
  }

  /** Drop least recently wanted textures while over budget (larger tiers and night lights first). */
  private evict(): void {
    if (this.stats.gpuBytes <= this.budget) return;
    const cands: { slot: Slot; e: BodyEntry | null; rank: number }[] = [];
    for (const e of this.entries)
      e.tiers.forEach((s, i) => {
        if (s.state === 'ready' && s.lastWanted < this.now && e.fadeFrom !== s) cands.push({ slot: s, e, rank: s.lastWanted - (i > 0 ? 1e12 : 0) });
      });
    for (const s of this.night) if (s.state === 'ready' && s.lastWanted < this.now) cands.push({ slot: s, e: null, rank: s.lastWanted - 1e12 });
    for (const s of this.clouds) if (s.state === 'ready' && s.lastWanted < this.now) cands.push({ slot: s, e: null, rank: s.lastWanted - 1e12 });
    cands.sort((a, b) => a.rank - b.rank);
    for (const c of cands) {
      if (this.stats.gpuBytes <= this.budget) break;
      const wasShown = c.e ? c.e.shown >= 0 && c.e.tiers[c.e.shown] === c.slot : this.night[this.nightShown] === c.slot;
      this.release(c.slot);
      this.stats.evictions++;
      if (wasShown && c.e) {
        c.e.shown = -2; // show() re-picks (the map is gone)
        c.e.material!.map = null;
      }
      if (wasShown && !c.e) this.nightShown = -2;
      if (!c.e && this.cloudShown >= 0 && this.clouds[this.cloudShown] === c.slot) {
        this.cloudShown = -2;
        this.cloudMat!.alphaMap = null;
        this.cloudMat!.needsUpdate = true;
      }
    }
  }
}
