/**
 * Prominences: glowing arches, plumes and low hedges of gas standing on the Sun. Each is a bundle of strands, 3D curves
 * fixed to a place on the Sun (its own axes, solar radii), drawn as ribbons that turn to face the camera, so going
 * around the Sun carries them around the limb and the disc hides those behind it. The shader splits each ribbon into
 * filaments with noise stretched along it, which drifts slowly; now and then one flares up.
 *
 * Everything is laid out from fixed seeds: the same Sun on every load.
 */
import * as THREE from 'three';
import { NOISE, SCREEN } from './sun-corona';

export type ProminenceKind = 'arch' | 'plume' | 'hedge';
export interface Prominence {
  readonly kind: ProminenceKind;
  /** Unit vector to its place, in the Sun's axes. */
  readonly at: readonly [number, number, number];
  /** Height and length along the ground, solar radii. */
  readonly height: number;
  readonly length: number;
  /** Which way its length runs, rad. */
  readonly turn: number;
  readonly seed: number;
}

/** A repeatable stream of numbers in [0, 1) (mulberry32). */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const COUNT = 46;
/** The big ones, by index: two or three show at a time. */
const BIG = new Map<number, number>([[3, 0.19], [8, 0.13], [12, 0.24], [17, 0.15], [21, 0.28], [26, 0.17], [30, 0.13], [35, 0.22], [41, 0.16]]);

/** Spread evenly over the sphere (a golden spiral), each moved a little. */
export function layOut(count = COUNT): Prominence[] {
  const r = seeded(20260);
  const out: Prominence[] = [];
  for (let i = 0; i < count; i++) {
    const z = 1 - (2 * (i + 0.5)) / count + (r() - 0.5) * 0.05, a = i * 2.399963 + (r() - 0.5) * 0.5;
    const s = Math.sqrt(Math.max(0, 1 - z * z));
    const big = BIG.get(i);
    const k = r(), height = big ?? 0.03 + 0.06 * r() ** 1.5;
    // The low ones are mostly hedges: an arch a few pixels high is only a ring.
    const kind: ProminenceKind = big ? (k < 0.55 ? 'arch' : 'plume') : k < 0.62 ? 'hedge' : k < 0.8 && height > 0.045 ? 'arch' : 'plume';
    const wide = r();
    const length = kind === 'arch' ? height * (1.5 + 1.5 * wide) : kind === 'hedge' ? 0.12 + 0.2 * wide : height * 0.5;
    const l = Math.hypot(s, z);
    out.push({ kind, at: [(s * Math.cos(a)) / l, (s * Math.sin(a)) / l, z / l], height, length, turn: r() * Math.PI, seed: i + 1 });
  }
  return out;
}

interface Strand {
  /** Height over the ground, along the length and across it, solar radii, at u in 0..1. */
  at(u: number): [number, number, number];
  width: number;
  glow: number;
  /** 0: both ends on the ground, 1: the end at u = 1 fades out. */
  open: number;
}

function strands(p: Prominence): Strand[] {
  const r = seeded(p.seed * 7919);
  const out: Strand[] = [];
  const { height: H, length: L } = p;
  if (p.kind === 'arch') {
    const n = H > 0.12 ? 11 : 6, lean = (r() - 0.5) * 0.9, skew = (r() - 0.5) * 0.35;
    for (let i = 0; i < n; i++) {
      const f = i / (n - 1), h = H * (0.55 + 0.45 * f) * (0.94 + 0.12 * r()), l = L * (0.62 + 0.38 * f) * (0.9 + 0.2 * r());
      const side = (r() - 0.5) * L * 0.7, w1 = r() * 6.28, w2 = r() * 6.28, amp = H * (0.015 + 0.035 * r()), off = (r() - 0.5) * L * 0.12;
      out.push({
        at: (u) => {
          const a = Math.PI * u, y = Math.sin(a) ** 0.85 * h;
          const wob = Math.sin(a);
          return [y + amp * wob * Math.sin(7 * u + w1) - 0.006, -Math.cos(a) * l * 0.5 + off + skew * y + amp * wob * Math.sin(9 * u + w2), side * (1 - 0.35 * wob) + lean * y];
        },
        width: H * (0.045 + 0.05 * r()) + 0.0015, glow: 0.45 + 0.55 * r(), open: 0,
      });
    }
    // The gas between them: one wide faint strand.
    out.push({ at: (u) => { const a = Math.PI * u, y = Math.sin(a) ** 0.85 * H * 0.8; return [y - 0.006, -Math.cos(a) * L * 0.42 + skew * y, lean * y]; }, width: H * 0.34, glow: 0.3, open: 0 });
  } else if (p.kind === 'plume') {
    const n = H > 0.12 ? 9 : 5, bend = (r() - 0.5) * 1.3, lean = (r() - 0.5) * 0.8;
    for (let i = 0; i < n; i++) {
      const f = i / (n - 1) - 0.5, h = H * (0.6 + 0.4 * r()), w = r() * 6.28, b = bend + (r() - 0.5) * 0.5, amp = H * 0.04;
      out.push({
        at: (u) => [h * (u - 0.22 * u * u * Math.abs(b)) / (1 - 0.22 * Math.abs(b)) - 0.006, f * L * (0.35 + 1.3 * u) + b * h * u * u * 0.8 + amp * u * Math.sin(6 * u + w), (r2(i + p.seed) - 0.5) * L + lean * h * u],
        width: H * (0.06 + 0.06 * r()) + 0.0015, glow: 0.45 + 0.55 * r(), open: 1,
      });
    }
  } else {
    const n = 15, lean = (r() - 0.5) * 1.2;
    for (let i = 0; i < n; i++) {
      const f = i / (n - 1) - 0.5, h = H * (0.35 + 0.65 * r()) * (1 - 1.6 * f * f), b = lean + (r() - 0.5) * 0.9, side = (r() - 0.5) * 0.06;
      out.push({ at: (u) => [h * u - 0.006, f * L + (r2(i) - 0.5) * 0.02 + b * h * u * u, side + 0.3 * h * u], width: 0.006 + H * (0.08 + 0.1 * r()), glow: 0.35 + 0.5 * r(), open: 1 });
    }
  }
  return out;
}
const r2 = (i: number) => seeded(i + 99)();

const VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
attribute vec3 along;
attribute vec4 strand; // u, side (-1, 1), half width, glow
attribute vec4 kind;   // seed, length, open, which prominence
uniform vec3 uSun;
uniform mat3 uSunToView;
uniform float uR;
uniform float uPerPx;  // solar radii per CSS px at one solar radius away
uniform float uPhase;
varying vec2 vAt;
varying vec4 vKind;
varying float vGlow;
varying vec3 vP;
varying float vH;
void main() {
  vH = length(position) - 1.0;
  vec3 p = uSun + uSunToView * position;
  vec3 t = uSunToView * along;
  vec3 s = cross(t, normalize(p));
  float edge = length(s);
  s /= max(edge, 1e-4);
  // A strand thinner than a pixel is drawn a pixel wide and fainter.
  float least = 0.75 * uPerPx * length(p);
  float w = max(strand.z, least);
  p += s * strand.y * w;
  // Now and then one flares up, slowly, and dies down again.
  float turn = fract(uPhase / 170.0 + fract(kind.w * 0.61803));
  float flare = smoothstep(0.0, 0.03, turn) * (1.0 - smoothstep(0.05, 0.16, turn));
  vGlow = strand.w * sqrt(strand.z / w) * (1.0 + 0.9 * flare) * smoothstep(0.0, 0.45, edge);
  vAt = strand.xy;
  vKind = kind;
  vP = p;
  gl_Position = projectionMatrix * vec4(p * uR, 1.0);
  #include <logdepthbuf_vertex>
}`;

const FRAG = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
uniform vec3 uSun;
uniform float uShow;
uniform float uPhase;
varying vec2 vAt;
varying vec4 vKind;
varying float vGlow;
varying vec3 vP;
varying float vH;
${NOISE}
void main() {
  #include <logdepthbuf_fragment>
  // How far the line of sight passes from the Sun's center: over the disc a prominence is all but lost against it.
  vec3 ray = normalize(vP);
  float b = length(ray * dot(ray, uSun) - uSun);
  float off = mix(0.10, 1.0, smoothstep(0.965, 1.004, b));
  float u = vAt.x, x = vAt.y, seed = vKind.x * 17.0;
  float flow = uPhase * 0.035;
  float body = exp(-3.2 * x * x) * (1.0 - x * x);
  float threads = noise2(vec2(x * 4.0 + seed, u * vKind.y * 2.6 - flow)) * 0.6 + noise2(vec2(x * 9.0 - seed, u * vKind.y * 6.0 - 1.7 * flow)) * 0.4;
  float clumps = noise2(vec2(seed + 5.0, u * vKind.y * 5.0 - 0.6 * flow));
  float i = body * (0.15 + 1.9 * smoothstep(0.3, 0.8, threads)) * (0.55 + 0.75 * clumps);
  i *= mix(1.0, (1.0 - u) * (1.0 - u) * 1.35 + 0.1 * (1.0 - u), vKind.z);
  i *= 0.8 * vGlow * off * smoothstep(-0.001, 0.012, vH); // (it meets the ground softly)
  vec3 c = mix(vec3(0.95, 0.16, 0.05), vec3(1.0, 0.50, 0.24), clamp(i * 0.55, 0.0, 1.0)) * i;
  gl_FragColor = vec4(min(c, vec3(1.0)) * uShow, 1.0);
}`;

export interface ProminenceUniforms {
  [k: string]: THREE.IUniform;
  uSun: { value: THREE.Vector3 };
  uSunToView: { value: THREE.Matrix3 };
  uR: { value: number };
  uPerPx: { value: number };
  uShow: { value: number };
  uPhase: { value: number };
}

/** Points along a strand. */
const STEPS = 30;

export function makeProminences(u: ProminenceUniforms): THREE.Mesh {
  const pos: number[] = [], tan: number[] = [], strand: number[] = [], kind: number[] = [], idx: number[] = [];
  let seed = 0;
  layOut().forEach((p, which) => {
    const A = new THREE.Vector3(...p.at);
    const e = new THREE.Vector3(Math.abs(A.z) < 0.9 ? 0 : 1, 0, Math.abs(A.z) < 0.9 ? 1 : 0).cross(A).normalize();
    const f = A.clone().cross(e);
    const X = e.clone().multiplyScalar(Math.cos(p.turn)).addScaledVector(f, Math.sin(p.turn));
    const Y = A.clone().cross(X);
    for (const s of strands(p)) {
      seed++;
      const pts: THREE.Vector3[] = [];
      for (let i = 0; i <= STEPS; i++) {
        const [h, x, y] = s.at(i / STEPS);
        pts.push(A.clone().addScaledVector(X, x).addScaledVector(Y, y).normalize().multiplyScalar(1 + h));
      }
      let len = 0;
      for (let i = 1; i <= STEPS; i++) len += pts[i].distanceTo(pts[i - 1]);
      const first = pos.length / 3;
      for (let i = 0; i <= STEPS; i++) {
        const d = pts[Math.min(STEPS, i + 1)].clone().sub(pts[Math.max(0, i - 1)]).normalize();
        for (const side of [-1, 1]) {
          pos.push(...pts[i].toArray());
          tan.push(...d.toArray());
          strand.push(i / STEPS, side, s.width, s.glow);
          kind.push(seed, 1 + len * 6, s.open, which);
        }
        if (i < STEPS) {
          const a = first + 2 * i;
          idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
        }
      }
    }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('along', new THREE.Float32BufferAttribute(tan, 3));
  g.setAttribute('strand', new THREE.Float32BufferAttribute(strand, 4));
  g.setAttribute('kind', new THREE.Float32BufferAttribute(kind, 4));
  g.setIndex(idx);
  const m = new THREE.Mesh(g, new THREE.ShaderMaterial({ uniforms: u, vertexShader: VERT, fragmentShader: FRAG, side: THREE.DoubleSide, ...SCREEN }));
  m.frustumCulled = false;
  return m;
}
