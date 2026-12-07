/**
 * Earth's atmosphere and cloud layer (display only; body-visuals.ts owns them). Our own analytic
 * approximation, not a ray-marched scattering model:
 *
 * SHELL. A sphere ATMO_HEIGHT above the surface, drawn from the inside (back faces), additively, depth-tested
 * against the globe but not depth-writing, so it shows only beyond the limb (and as sky when the camera is
 * inside it). Per fragment the view ray is intersected analytically with the shell and the planet: the chord
 * length through the shell times an exponential density at the ray's lowest point gives an optical depth,
 * and the colour comes from the sun angle at that point: blue on the day side, a warm band around the
 * terminator, nothing on the night side, with a Rayleigh-like phase plus a small forward-scattering lobe.
 *
 * DISK HAZE. Over the globe itself the haze is added in Earth's own surface shader (HAZE_CHUNK): a rim term
 * on the view angle with the same day/sunset colouring, so there is no second surface to z-fight with.
 * Phones skip the disk haze (the shell alone).
 *
 * Shell and clouds are drawn with renderOrder -1: three.js draws opaque objects first, then transparent
 * ones by ascending renderOrder, so they go after the opaque globe and before the trajectory lines, node
 * markers and gizmo (renderOrder 0), which are blended over them untinted.
 */
import * as THREE from 'three';

/** Shell height above the surface (m): the visible limb glow of Earth's atmosphere. */
export const ATMO_HEIGHT = 80_000;
/** Cloud sphere height above the surface (m). */
export const CLOUD_HEIGHT = 8_000;
/** Cloud drift: one turn eastward relative to the ground per this many seconds of simulation time. */
export const CLOUD_DRIFT_PERIOD = 60 * 86400;

const SCATTER = /* glsl */ `
  vec3 atmoColor(float mu, float cosV) {
    float day = smoothstep(-0.2, 0.35, mu);
    float sunset = exp(-pow((mu - 0.03) / 0.14, 2.0));
    float phase = 0.75 * (1.0 + cosV * cosV) + 0.8 * pow(max(cosV, 0.0), 12.0);
    vec3 blue = vec3(0.30, 0.55, 1.0);
    vec3 warm = vec3(1.0, 0.5, 0.15);
    // The warm band replaces the blue rather than adding to it (blue + orange would read as magenta).
    return mix(blue * day, warm * 0.75, sunset * 0.75) * phase;
  }`;

export function makeAtmosphereShell(uniforms: {
  uCenter: { value: THREE.Vector3 };
  uR: { value: number };
  uRa: { value: number };
  uSun: { value: THREE.Vector3 };
}): THREE.Mesh {
  const mat = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.BackSide,
    vertexShader: /* glsl */ `
      #include <common>
      #include <logdepthbuf_pars_vertex>
      varying vec3 vWorld;
      void main() {
        vec4 w = modelMatrix * vec4(position, 1.0);
        vWorld = w.xyz;
        gl_Position = projectionMatrix * viewMatrix * w;
        #include <logdepthbuf_vertex>
      }`,
    fragmentShader: /* glsl */ `
      #include <common>
      #include <logdepthbuf_pars_fragment>
      uniform vec3 uCenter;
      uniform float uR;
      uniform float uRa;
      uniform vec3 uSun;
      varying vec3 vWorld;
      ${SCATTER}
      void main() {
        #include <logdepthbuf_fragment>
        vec3 d = normalize(vWorld - cameraPosition);
        vec3 oc = cameraPosition - uCenter;
        float b = dot(oc, d);
        float c = dot(oc, oc) - uRa * uRa;
        float disc = b * b - c;
        if (disc <= 0.0) discard;
        float sq = sqrt(disc);
        float t0 = max(0.0, -b - sq);
        float t1 = -b + sq;
        float dp = b * b - (dot(oc, oc) - uR * uR);
        if (dp > 0.0) {
          float tp = -b - sqrt(dp);
          if (tp > 0.0) t1 = min(t1, tp);
        }
        if (t1 <= t0) discard;
        float H = uRa - uR;
        float tm = clamp(-b, t0, t1);
        vec3 p = oc + d * tm;
        float r = length(p);
        float h = clamp((r - uR) / H, 0.0, 1.0);
        float depth = exp(-h * 4.0) * (t1 - t0) / H;
        float a = 1.0 - exp(-depth * 0.12);
        vec3 col = atmoColor(dot(p / r, uSun), dot(d, uSun)) * a;
        gl_FragColor = vec4(col, 1.0);
        #include <colorspace_fragment>
      }`,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 96, 48), mat);
  mesh.name = 'atmosphere';
  mesh.frustumCulled = false;
  mesh.renderOrder = -1;
  return mesh;
}

/**
 * GLSL for Earth's surface shader (MeshLambertMaterial, view space): declarations, and a statement adding
 * the disk haze to outgoingLight before <opaque_fragment>. uSunDirView is the Sun direction in view space.
 */
export const HAZE_DECL = SCATTER;
export const HAZE_CHUNK = /* glsl */ `
  {
    vec3 vdir = normalize(vViewPosition);
    float nv = max(dot(normal, vdir), 0.0);
    float rim = pow(1.0 - nv, 3.0);
    vec3 haze = atmoColor(dot(normal, uSunDirView), dot(-vdir, uSunDirView));
    outgoingLight = outgoingLight * (1.0 - 0.35 * rim * min(length(haze), 1.0)) + haze * (0.04 + 0.55 * rim);
  }`;
