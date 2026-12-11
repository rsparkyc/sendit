/**
 * Sun glow ("bloom") and lens flare. Purely cosmetic; reads mesh positions the scene already set.
 *
 * Bloom: a full-screen bloom pass (UnrealBloomPass) would mean an EffectComposer, losing the canvas MSAA and the
 * stencil the faint-revolution lines rely on, plus several half-resolution blur passes every frame on phones. The
 * only bright thing in the scene is the Sun, so its bloom is drawn directly: an additive, depth-tested billboard
 * behind the Sun's disc (a planet in front hides the part it covers, so an eclipse leaves a corona around the
 * limb). It never shrinks below a few dozen pixels, so a distant Sun still reads as a bright star.
 *
 * Lens flare: a starburst at the Sun and a few ghosts along the line through the screen center, drawn in a
 * screen-space overlay after the scene. Its strength is the fraction of the Sun's disc that no body covers
 * (circle-overlap of angular discs, on the CPU: no GPU readback), so it fades as a planet slides over the Sun and
 * is gone when the Sun is hidden. It also fades out as the Sun leaves the screen.
 *
 * All textures are generated here on a canvas (no image assets, nothing to license). Cost: one extra sprite in the
 * scene and up to seven in the overlay, all small additive quads, the same on phones and desktops.
 */
import * as THREE from 'three';

/** Radial gradient texture on a canvas: stops are [offset 0..1, alpha 0..1]. */
function radial(size: number, stops: readonly [number, number][], rgb = '255,255,255', ring?: [number, number]): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d')!;
  const h = size / 2;
  const grad = g.createRadialGradient(h, h, 0, h, h, h);
  for (const [o, a] of stops) grad.addColorStop(o, `rgba(${rgb},${a})`);
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  if (ring) {
    // A thin bright annulus (a lens ghost's rim) on top.
    g.strokeStyle = `rgba(${rgb},${ring[1]})`;
    g.lineWidth = size * 0.03;
    g.beginPath();
    g.arc(h, h, h * ring[0], 0, 2 * Math.PI);
    g.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Soft glow with a hot core and a long faint tail (approximates a bloom kernel). */
function glowTexture(): THREE.Texture {
  return radial(256, [[0, 1], [0.08, 0.9], [0.2, 0.45], [0.45, 0.12], [0.7, 0.03], [1, 0]]);
}

/** Starburst: thin rays over a soft core. */
function starTexture(): THREE.Texture {
  const size = 512;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d')!;
  const h = size / 2;
  g.globalCompositeOperation = 'lighter';
  const core = g.createRadialGradient(h, h, 0, h, h, h * 0.35);
  core.addColorStop(0, 'rgba(255,255,255,0.9)');
  core.addColorStop(0.3, 'rgba(255,240,220,0.35)');
  core.addColorStop(1, 'rgba(255,220,180,0)');
  g.fillStyle = core;
  g.fillRect(0, 0, size, size);
  // Rays: fixed pseudo-random lengths (deterministic, no Math.random) so every load looks the same.
  const rays = 12;
  for (let i = 0; i < rays; i++) {
    const a = (i / rays) * Math.PI * 2 + 0.13;
    const len = h * (i % 3 === 0 ? 0.98 : i % 2 === 0 ? 0.62 : 0.45);
    const w = i % 3 === 0 ? 3 : 2;
    g.save();
    g.translate(h, h);
    g.rotate(a);
    const lg = g.createLinearGradient(0, 0, len, 0);
    lg.addColorStop(0, 'rgba(255,250,235,0.55)');
    lg.addColorStop(1, 'rgba(255,230,200,0)');
    g.fillStyle = lg;
    g.beginPath();
    g.moveTo(0, -w);
    g.lineTo(len, 0);
    g.lineTo(0, w);
    g.closePath();
    g.fill();
    g.restore();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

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

interface Ghost { t: number; size: number; color: number; opacity: number; tex: 'disc' | 'ring' }

/** Ghost positions as a multiple of the Sun's offset from screen center (1 = at the Sun, -1 = mirrored). */
const GHOSTS: readonly Ghost[] = [
  { t: 0.55, size: 0.05, color: 0xffd9a0, opacity: 0.35, tex: 'disc' },
  { t: 0.25, size: 0.11, color: 0x9fd0ff, opacity: 0.16, tex: 'ring' },
  { t: -0.15, size: 0.035, color: 0xbfffd0, opacity: 0.35, tex: 'disc' },
  { t: -0.45, size: 0.16, color: 0xb8a0ff, opacity: 0.12, tex: 'ring' },
  { t: -0.8, size: 0.07, color: 0xffb080, opacity: 0.22, tex: 'disc' },
];

export class SunFx {
  /** Set false to drop the glow and flare (tests, before / after screenshots). */
  enabled = true;
  private readonly glow: THREE.Sprite;
  private readonly overlay = new THREE.Scene();
  private readonly ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, -1, 1);
  private readonly star: THREE.Sprite;
  private readonly ghosts: THREE.Sprite[] = [];
  private readonly s = new THREE.Vector3();
  private readonly b = new THREE.Vector3();
  private readonly v = new THREE.Vector3();
  /** Last frame's state, for tests. */
  readonly state = { visible: 0, flare: 0, x: 0, y: 0 };

  constructor(scene: THREE.Scene) {
    const add = { transparent: true, depthWrite: false, blending: THREE.AdditiveBlending } as const;
    this.glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: 0xffe2b0, ...add }));
    this.glow.frustumCulled = false;
    this.glow.renderOrder = -1; // before the transparent lines, so they draw over the haze
    scene.add(this.glow);
    const over = { ...add, depthTest: false };
    this.star = new THREE.Sprite(new THREE.SpriteMaterial({ map: starTexture(), color: 0xfff1dc, ...over }));
    this.overlay.add(this.star);
    const disc = radial(128, [[0, 0.9], [0.6, 0.6], [0.85, 0.25], [1, 0]]);
    const ring = radial(128, [[0, 0.08], [0.7, 0.12], [0.9, 0.05], [1, 0]], '255,255,255', [0.8, 0.5]);
    for (const g of GHOSTS) {
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: g.tex === 'disc' ? disc : ring, color: g.color, ...over }));
      this.ghosts.push(sp);
      this.overlay.add(sp);
    }
  }

  /**
   * Place the glow and flare. Positions are camera-relative render units (the camera sits at the origin),
   * `sun` the Sun mesh, `bodies` every body mesh (scale = radius), `w`, `h` the canvas in CSS px.
   */
  update(camera: THREE.PerspectiveCamera, sun: THREE.Mesh, bodies: readonly THREE.Mesh[], w: number, h: number): void {
    const on = this.enabled;
    this.glow.visible = on;
    this.state.visible = this.state.flare = 0;
    if (!on) return;
    const S = this.s.copy(sun.position);
    const ds = S.length();
    const rs = sun.scale.x;
    if (!(ds > rs)) { // inside the Sun: nothing sensible to draw
      this.glow.visible = false;
      return;
    }
    // Glow: radius in px, at least a few dozen (a far Sun is a bright star), at most a good share of the screen.
    const fpx = h / 2 / Math.tan((camera.fov * Math.PI) / 360); // px per unit angle-tangent
    const sunPx = (rs / ds) * fpx;
    const glowPx = Math.min(Math.max(sunPx * 5, 36), Math.max(w, h) * 0.9);
    this.glow.position.copy(S);
    this.glow.scale.setScalar(((2 * glowPx) / fpx) * ds);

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
    // Weaker when the Sun's disc is huge on screen (close to it) so the flare doesn't wash out the view.
    const near = 1 / (1 + Math.max(0, sunPx - 60) / 120);
    const flare = visible * onScreen * near;
    this.state.visible = visible;
    this.state.flare = flare;
    this.state.x = x + w / 2;
    this.state.y = h / 2 - y;

    const o = this.ortho;
    o.left = -w / 2; o.right = w / 2; o.top = h / 2; o.bottom = -h / 2;
    o.updateProjectionMatrix();
    const minDim = Math.min(w, h);
    this.star.visible = flare > 0.002;
    this.star.position.set(x, y, 0);
    this.star.scale.setScalar(Math.max(minDim * 0.45, sunPx * 3));
    (this.star.material as THREE.SpriteMaterial).opacity = 0.85 * flare;
    for (let i = 0; i < GHOSTS.length; i++) {
      const g = GHOSTS[i], sp = this.ghosts[i];
      sp.visible = this.star.visible;
      sp.position.set(x * g.t, y * g.t, 0);
      sp.scale.setScalar(g.size * minDim * 2);
      (sp.material as THREE.SpriteMaterial).opacity = g.opacity * flare;
    }
  }

  /** Draw the flare overlay over what the renderer just drew. */
  renderOverlay(renderer: THREE.WebGLRenderer): void {
    if (!this.enabled || !this.star.visible) return;
    const auto = renderer.autoClear;
    renderer.autoClear = false;
    renderer.render(this.overlay, this.ortho);
    renderer.autoClear = auto;
  }
}
