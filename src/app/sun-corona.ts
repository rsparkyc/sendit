/**
 * What a resolved Sun gets around and on its disc: the corona, the chromosphere's rim, and limb darkening. (The
 * prominences are sun-prominences.ts, the far-away glare sun-fx.ts, which drives all three.)
 *
 * Corona: one screen-covering triangle whose shader works out, per pixel, how far the line of sight passes from the
 * Sun's center in solar radii (b; the limb is b = 1 exactly, in perspective too, at any distance) and which place on
 * the Sun it passes over. Brightness falls off with b; streamers are 3D noise of that place, so they belong to the Sun
 * and turn with it as the camera goes around. It is drawn at the Sun's depth, so planets in front cover it.
 *
 * Colors here are display values (sRGB), blended as `screen` (SCREEN): light over light never clips to a flat patch.
 */
import * as THREE from 'three';

/** dst = src + dst (1 - src). */
export const SCREEN = {
  transparent: true, depthWrite: false, blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
  blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcColorFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
} as const;

/** Hashes without sin() (the same on every GPU), value noise, and a dither of about one 8-bit level. */
export const NOISE = /* glsl */ `
float hash12(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
float hash13(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.zyx + 31.32);
  return fract((p.x + p.y) * p.z);
}
float noise2(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1, 0)), f.x), mix(hash12(i + vec2(0, 1)), hash12(i + vec2(1, 1)), f.x), f.y);
}
float noise3(vec3 p) {
  vec3 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(hash13(i), hash13(i + vec3(1, 0, 0)), f.x), mix(hash13(i + vec3(0, 1, 0)), hash13(i + vec3(1, 1, 0)), f.x), f.y),
    mix(mix(hash13(i + vec3(0, 0, 1)), hash13(i + vec3(1, 0, 1)), f.x), mix(hash13(i + vec3(0, 1, 1)), hash13(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
/** Light of display value c with its contour bands broken up (none added where there is no light). */
vec3 dithered(vec3 c) {
  float n = hash12(gl_FragCoord.xy) + hash12(gl_FragCoord.xy + 71.7) - 1.0;
  return max(vec3(0.0), c + n / 255.0 * min(1.0, max(c.r, max(c.g, c.b)) * 170.0));
}`;

const CORONA_VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
uniform float uW;
varying vec2 vNdc;
void main() {
  vNdc = position.xy;
  gl_Position = vec4(position.xy * uW, 0.0, uW); // at the Sun's depth
  #include <logdepthbuf_vertex>
}`;

const CORONA_FRAG = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
uniform vec4 uProj;
uniform vec3 uSun;       // the Sun's center in view space, solar radii
uniform mat3 uViewToSun;
uniform float uDetail;
uniform float uPx;       // CSS px per solar radius at the limb
uniform float uPhase;
varying vec2 vNdc;
${NOISE}
void main() {
  vec3 ray = normalize(vec3((vNdc + uProj.zw) / uProj.xy, -1.0));
  float along = max(0.0, dot(ray, uSun));
  vec3 off = ray * along - uSun;
  float b = length(off);
  if (b < 0.997 || b > ${'REACH'}) discard;
  #include <logdepthbuf_fragment>
  vec3 n = uViewToSun * (off / b);
  float h = max(0.0, b - 1.0);

  // Streamers: wide ones that lean a little with height, fine rays inside them.
  float t = uPhase * 0.006;
  vec3 q = n + 0.10 * h * vec3(n.y, -n.x, 0.5 * n.z);
  float wide = noise3(q * 2.3 + 11.0) * 0.6 + noise3(q * 5.1 + vec3(3.0, t, 7.0)) * 0.4;
  float fine = noise3(q * 15.0 + vec3(t, 5.0, 0.0)) * 0.6 + noise3(q * 37.0 + vec3(0.0, 9.0, 2.0 * t)) * 0.4;
  float stream = smoothstep(0.34, 0.78, wide);
  float rays = mix(1.0, 0.45 + 1.1 * fine, smoothstep(0.0, 0.25, h));

  float inner = 0.50 * exp(-h / 0.045) * (0.75 + 0.5 * fine);
  float mid = 0.28 * exp(-h / (0.15 + 0.26 * stream)) * (0.38 + 0.92 * stream) * rays;
  float outer = 0.10 * exp(-h / (0.45 + 0.75 * stream)) * (0.2 + 1.1 * stream) * rays;
  float edge = 1.0 - smoothstep(0.35 * (${'REACH'} - 1.0), ${'REACH'} - 1.0, h);
  vec3 c = vec3(1.0, 0.58, 0.24) * inner + vec3(1.0, 0.52, 0.22) * mid + vec3(1.0, 0.58, 0.34) * outer * edge * edge;

  // The chromosphere: a thin bright line with a ragged top, never under about a pixel.
  float top = max(1.1 / uPx, 0.0022 + 0.0065 * pow(noise3(n * 90.0 + vec3(0.0, uPhase * 0.05, 0.0)), 2.0));
  c += vec3(1.0, 0.38, 0.12) * 0.85 * exp(-h * h / (top * top));
  gl_FragColor = vec4(dithered(c * uDetail), 1.0);
}`;

/** Where the corona has faded to nothing, solar radii from the center. */
const REACH = 5;

export interface CoronaUniforms {
  [k: string]: THREE.IUniform;
  uW: { value: number };
  uProj: { value: THREE.Vector4 };
  uSun: { value: THREE.Vector3 };
  uViewToSun: { value: THREE.Matrix3 };
  uDetail: { value: number };
  uPx: { value: number };
  uPhase: { value: number };
}

export function makeCorona(u: CoronaUniforms): THREE.Mesh {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  const m = new THREE.Mesh(g, new THREE.ShaderMaterial({ uniforms: u, vertexShader: CORONA_VERT, fragmentShader: CORONA_FRAG.replaceAll('REACH', REACH.toFixed(1)), ...SCREEN }));
  m.frustumCulled = false;
  return m;
}

/**
 * The disc itself: its texture darkens and reddens toward the limb, as the real one does, with a thin glowing edge that
 * meets the chromosphere outside it (in the same color, so the sphere's straight edges do not show). `detail` 0 (far away): overexposed to a warm white, as a bright star is.
 */
export function patchSurface(mat: THREE.Material, detail: { value: number }): void {
  mat.onBeforeCompile = (s) => {
    s.uniforms.uDetail = detail;
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vSunN;\nvarying vec3 vSunP;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvSunN = mat3(modelViewMatrix) * position;\nvSunP = mvPosition.xyz;');
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vSunN;\nvarying vec3 vSunP;\nuniform float uDetail;')
      .replace('#include <opaque_fragment>', /* glsl */ `
        float mu = clamp(dot(normalize(vSunN), -normalize(vSunP)), 0.0, 1.0);
        vec3 sun = outgoingLight * mix(vec3(0.42, 0.22, 0.12), vec3(1.08), pow(mu, 0.62));
        sun += vec3(1.0, 0.25, 0.04) * 0.5 * pow(1.0 - mu, 6.0);
        sun = mix(sun, vec3(1.0, 0.52, 0.085), pow(1.0 - mu, 12.0));
        // Overexposure: orange through yellow to white, as film does it.
        outgoingLight = pow(max(sun, vec3(1e-3)), vec3(uDetail, uDetail, sqrt(uDetail))) * mix(vec3(1.0, 0.93, 0.80), vec3(1.0), uDetail);
        #include <opaque_fragment>`);
  };
  mat.customProgramCacheKey = () => 'sun-surface';
  mat.needsUpdate = true;
}
