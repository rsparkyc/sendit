/**
 * The real sky behind the 3D view: 8,849 naked-eye stars (NASA's SKY2000 catalog) and the Milky Way's glow (from a
 * NASA sky map made of real star positions); data and licenses in src/assets/sky/CREDITS.md, built by scripts/make-sky.py.
 *
 * Everything is stored in ICRF (J2000 equatorial) directions. The scene is drawn in the plotting frame, whose axes
 * (rows, in ICRF) are `FrameState.axes`, so a star's scene direction is axes * icrf: the same rotation the bodies get.
 * Only the camera's rotation is applied, never its position, so there is no parallax. Both layers are drawn first and
 * without depth, so everything else covers them. Display only: nothing here feeds the physics.
 *
 * Not modeled: proper motion (under 0.2 deg from 1950 to 2100 for all but a few stars), aberration, variability.
 */
import * as THREE from 'three';
import milkyWayUrl from '../assets/sky/milky-way.webp?url';
import starsUrl from '../assets/sky/stars.bin?url';

export interface SkyStrength {
  /** Milky Way brightness added at the map's brightest parts (0-1 of full white). */
  readonly milkyWay: number;
  /** Brightness of a magnitude-6 star's center (0-1); brighter stars scale up from it. */
  readonly star: number;
  /** Faintest magnitude drawn. */
  readonly magLimit: number;
}

/** How strong the sky is. The one place to tune it. The owner chose `subtle` (PR #186). */
export const SKY_STRENGTHS = {
  subtle: { milkyWay: 0.2, star: 0.1, magLimit: 5.5 },
  medium: { milkyWay: 0.34, star: 0.15, magLimit: 6 },
  strong: { milkyWay: 0.53, star: 0.22, magLimit: 6.5 },
} as const satisfies Record<string, SkyStrength>;
export type SkyStrengthName = keyof typeof SKY_STRENGTHS;
export const DEFAULT_SKY_STRENGTH: SkyStrengthName = 'subtle';

/** Background under the sky (also the renderer's clear color). */
export const SKY_BG = 0x05070b;

export interface StarCatalog {
  readonly count: number;
  /** Unit ICRF directions, 3 per star, brightest star first. */
  readonly dir: Float32Array;
  readonly mag: Float32Array;
  /** B-V color index. */
  readonly bv: Float32Array;
}

/** ICRF unit vector of a right ascension and declination in degrees. */
export function icrfDir(raDeg: number, decDeg: number): [number, number, number] {
  const a = (raDeg * Math.PI) / 180, d = (decDeg * Math.PI) / 180;
  return [Math.cos(d) * Math.cos(a), Math.cos(d) * Math.sin(a), Math.sin(d)];
}

/** Decode stars.bin (layout: scripts/make-sky.py). */
export function decodeStars(buf: ArrayBuffer): StarCatalog {
  const v = new DataView(buf);
  const count = Math.floor(buf.byteLength / 6);
  const dir = new Float32Array(3 * count), mag = new Float32Array(count), bv = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    dir.set(icrfDir((v.getUint16(6 * i, true) * 360) / 65536, (v.getInt16(6 * i + 2, true) * 90) / 32767), 3 * i);
    mag[i] = v.getUint8(6 * i + 4) / 25 - 2;
    bv[i] = v.getUint8(6 * i + 5) / 100 - 0.5;
  }
  return { count, dir, mag, bv };
}

/** How many of the (brightest-first) stars are at or above `magLimit`. */
export function starsToMagnitude(mag: ArrayLike<number>, magLimit: number): number {
  let n = 0;
  while (n < mag.length && mag[n] <= magLimit + 1e-4) n++;
  return n;
}

/** Display color of a B-V index: blue-white through white to pale orange, much weaker than a blackbody's. */
export function starColor(bv: number): [number, number, number] {
  const stops: [number, number, number, number][] = [[-0.3, 0.8, 0.88, 1], [0.4, 1, 1, 1], [0.8, 1, 0.96, 0.89], [1.7, 1, 0.86, 0.72]];
  if (bv <= stops[0][0]) return [stops[0][1], stops[0][2], stops[0][3]];
  for (let i = 1; i < stops.length; i++) {
    const a = stops[i - 1], b = stops[i];
    if (bv <= b[0]) {
      const f = (bv - a[0]) / (b[0] - a[0]);
      return [a[1] + f * (b[1] - a[1]), a[2] + f * (b[2] - a[2]), a[3] + f * (b[3] - a[3])];
    }
  }
  const z = stops[stops.length - 1];
  return [z[1], z[2], z[3]];
}

/** ICRF -> scene rotation from the plotting frame's axes (row-major, rows = frame axes in ICRF). */
export function skyRotation(axes: ArrayLike<number>, out = new THREE.Matrix3()): THREE.Matrix3 {
  return out.set(axes[0], axes[1], axes[2], axes[3], axes[4], axes[5], axes[6], axes[7], axes[8]);
}

/** Texture coordinates of an ICRF direction in milky-way.webp (u = RA / 360, v = 1 at the north pole); mirrors the shader. */
export function milkyWayUv(d: ArrayLike<number>): [number, number] {
  const u = Math.atan2(d[1], d[0]) / (2 * Math.PI);
  return [u - Math.floor(u), 0.5 + Math.asin(Math.max(-1, Math.min(1, d[2]))) / Math.PI];
}

const GLOW_VERT = /* glsl */ `
varying vec2 vNdc;
void main() {
  vNdc = position.xy;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

// The ray through each pixel (from the projection, which carries the panel offset), turned into ICRF. No mipmaps: the
// map is always magnified, and a mip level picked across the RA 0h wrap would draw a seam. Dither: the glow spans few
// 8-bit levels, so without a +-1 level noise (fixed to the screen, invisible itself) it would show contour bands.
const GLOW_FRAG = /* glsl */ `
uniform sampler2D uMap;
uniform float uStrength;
uniform vec3 uBg;
uniform mat3 uViewToIcrf;
uniform vec4 uProj;
varying vec2 vNdc;
float hash(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
void main() {
  vec3 d = normalize(uViewToIcrf * vec3((vNdc + uProj.zw) / uProj.xy, -1.0));
  vec2 uv = vec2(atan(d.y, d.x) / 6.283185307, 0.5 + asin(clamp(d.z, -1.0, 1.0)) / 3.141592654);
  float g = pow(texture2D(uMap, uv).r, 1.8) * uStrength; // contrast: a band on a dark sky, not an overall haze
  float n = (hash(gl_FragCoord.xy) + hash(gl_FragCoord.xy + 71.7) - 1.0) / 255.0;
  gl_FragColor = vec4(uBg + g * vec3(0.97, 0.98, 1.0) + n, 1.0);
}`;

// Soft round points a little over a CSS pixel wide, so a star keeps its brightness (no twinkle) as it crosses pixels.
// Brightness is compressed (exponent 0.2 per magnitude, not 0.4): the real range does not fit a display. Past full
// white the remainder widens the point instead.
const STAR_VERT = /* glsl */ `
attribute float mag;
attribute vec3 tint;
uniform mat3 uSky;
uniform float uStar;
uniform float uDpr;
varying vec3 vColor;
varying float vSharp;
void main() {
  float b = uStar * pow(10.0, 0.2 * (6.0 - mag));
  float grow = clamp(sqrt(max(b, 1.0)), 1.0, 2.0);
  vColor = tint * min(b, 1.0);
  float css = 4.0 * grow;
  vSharp = 4.5;
  gl_PointSize = css * uDpr;
  vec4 p = projectionMatrix * vec4(mat3(viewMatrix) * (uSky * position), 1.0);
  gl_Position = vec4(p.xy, 0.0, p.w);
}`;
const STAR_FRAG = /* glsl */ `
varying vec3 vColor;
varying float vSharp;
void main() {
  vec2 q = 2.0 * gl_PointCoord - 1.0;
  float r2 = dot(q, q);
  if (r2 > 1.0) discard;
  gl_FragColor = vec4(vColor * exp(-vSharp * r2) * (1.0 - r2), 1.0);
}`;

export class Sky {
  readonly group = new THREE.Group();
  /** Called when a layer has finished loading, so the page (which renders on demand) draws it. */
  onLoad: () => void = () => {};
  /** Both layers loaded (or failed: the sky is decoration, the app works without it). */
  readonly ready: Promise<void>;
  private readonly rot = new THREE.Matrix3();
  private readonly glow: THREE.ShaderMaterial;
  private readonly points: THREE.ShaderMaterial;
  private readonly glowMesh: THREE.Mesh;
  private starGeometry: THREE.BufferGeometry | null = null;
  private mags: Float32Array = new Float32Array(0);
  private strengthName: SkyStrengthName = DEFAULT_SKY_STRENGTH;

  constructor() {
    const common = { depthTest: false, depthWrite: false } as const;
    this.glow = new THREE.ShaderMaterial({
      ...common, vertexShader: GLOW_VERT, fragmentShader: GLOW_FRAG,
      uniforms: {
        uMap: { value: null }, uStrength: { value: 0 }, uViewToIcrf: { value: new THREE.Matrix3() }, uProj: { value: new THREE.Vector4(1, 1, 0, 0) },
        uBg: { value: new THREE.Vector3(((SKY_BG >> 16) & 255) / 255, ((SKY_BG >> 8) & 255) / 255, (SKY_BG & 255) / 255) },
      },
    });
    this.points = new THREE.ShaderMaterial({
      ...common, vertexShader: STAR_VERT, fragmentShader: STAR_FRAG, blending: THREE.AdditiveBlending,
      uniforms: { uSky: { value: this.rot }, uStar: { value: 0 }, uDpr: { value: 1 } },
    });
    const tri = new THREE.BufferGeometry(); // one triangle covering the screen
    tri.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    this.glowMesh = new THREE.Mesh(tri, this.glow);
    this.glowMesh.frustumCulled = false;
    this.glowMesh.renderOrder = -1001; // both materials are "opaque" to three.js, so they precede every body and line
    this.glowMesh.visible = false;
    this.group.add(this.glowMesh);
    this.strength = DEFAULT_SKY_STRENGTH;
    const failed = (what: string) => (e: unknown) => console.warn(`sky: ${what} did not load`, e);
    this.ready = Promise.all([this.loadGlow().catch(failed('Milky Way')), this.loadStars().catch(failed('stars'))]).then(() => undefined);
  }

  get strength(): SkyStrengthName { return this.strengthName; }
  set strength(name: SkyStrengthName) {
    this.strengthName = name;
    const s = SKY_STRENGTHS[name];
    this.glow.uniforms.uStrength.value = s.milkyWay;
    this.points.uniforms.uStar.value = s.star;
    this.starGeometry?.setDrawRange(0, starsToMagnitude(this.mags, s.magLimit));
  }

  private async loadGlow(): Promise<void> {
    const t = await new THREE.TextureLoader().loadAsync(milkyWayUrl);
    t.colorSpace = THREE.NoColorSpace; // display values, added as they are
    t.wrapS = THREE.RepeatWrapping;
    t.minFilter = t.magFilter = THREE.LinearFilter;
    t.generateMipmaps = false;
    this.glow.uniforms.uMap.value = t;
    this.glowMesh.visible = true;
    this.onLoad();
  }

  private async loadStars(): Promise<void> {
    const res = await fetch(starsUrl);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const c = decodeStars(await res.arrayBuffer());
    const tint = new Float32Array(3 * c.count);
    for (let i = 0; i < c.count; i++) tint.set(starColor(c.bv[i]), 3 * i);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(c.dir, 3));
    g.setAttribute('mag', new THREE.BufferAttribute(c.mag, 1));
    g.setAttribute('tint', new THREE.BufferAttribute(tint, 3));
    this.starGeometry = g;
    this.mags = c.mag;
    this.strength = this.strengthName; // sets the draw range
    const pts = new THREE.Points(g, this.points);
    pts.frustumCulled = false;
    pts.renderOrder = -1000;
    this.group.add(pts);
    this.onLoad();
  }

  /** Point the sky for this frame: the plotting frame's axes and the camera (matrices up to date). */
  update(axes: ArrayLike<number>, camera: THREE.PerspectiveCamera, dpr: number): void {
    skyRotation(axes, this.rot);
    const toIcrf = this.glow.uniforms.uViewToIcrf.value as THREE.Matrix3;
    toIcrf.setFromMatrix4(camera.matrixWorld).premultiply(TMP.copy(this.rot).transpose());
    const p = camera.projectionMatrix.elements;
    (this.glow.uniforms.uProj.value as THREE.Vector4).set(p[0], p[5], p[8], p[9]);
    this.points.uniforms.uDpr.value = dpr;
  }
}
const TMP = new THREE.Matrix3();
