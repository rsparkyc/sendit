/** The sky as drawn: real stars land where the app's own projection says their directions are, and turn with the camera. */
import { expect, test } from './test';
import { settleCamera } from './view';

test.skip(({ browserName }) => browserName === 'firefox', 'Firefox on CI Linux has no WebGL');
test.use({ drawing: 'full' }); // (the stars' pixels are read)

const STARS = [['Sirius', 101.287, -16.716], ['Vega', 279.235, 38.784], ['Polaris', 37.955, 89.264], ['Antares', 247.352, -26.432]] as const;

const BASE = 'http://localhost:4173';

test('stars are drawn at their true directions, and the Milky Way toward the galactic center', async ({ page }) => {
  await page.goto(`${BASE}/`);
  // The first replay frames the camera when it arrives: wait for it, or it would undo the camera set below.
  await page.waitForFunction(() => {
    const s = (window as any).sendit?.store.get();
    return s && s.replay && s.replay.plan === s.plan && s.replayStatus === 'idle' && s.replay.preview === null && s.loadingTarget === null;
  }, null, { timeout: 120_000 });
  await page.evaluate(async () => {
    const w = (window as any).sendit;
    w.store.set({ paused: true });
    await w.scene.sky.ready;
  });
  /** Look along an ICRF direction (slightly off it, so the focused Earth does not cover it) and read the pixels around it. */
  const look = async (ra: number, dec: number) => {
    await page.evaluate(([a, d]) => {
      const w = (window as any).sendit, D = Math.PI / 180, x = w.frameAxes();
      const v = [Math.cos(d * D) * Math.cos(a * D), Math.cos(d * D) * Math.sin(a * D), Math.sin(d * D)];
      const q = [0, 1, 2].map((k) => x[3 * k] * v[0] + x[3 * k + 1] * v[1] + x[3 * k + 2] * v[2]);
      w.camera.azimuth = Math.atan2(-q[1], -q[0]);
      w.camera.elevation = Math.max(-1.5, Math.min(1.5, Math.asin(-q[2]) + 0.17));
      w.camera.setDistance(1e9, true);
    }, [ra, dec]);
    await settleCamera(page);
    return page.evaluate(([a, d]) => {
      const w = (window as any).sendit, D = Math.PI / 180, x = w.frameAxes(), cam = w.camera.position;
      const v = [Math.cos(d * D) * Math.cos(a * D), Math.cos(d * D) * Math.sin(a * D), Math.sin(d * D)];
      const far = [0, 1, 2].map((k) => cam[k] + 1e17 * (x[3 * k] * v[0] + x[3 * k + 1] * v[1] + x[3 * k + 2] * v[2]));
      const out = { x: 0, y: 0 };
      if (!w.scene.project(far, 0, cam, out)) return null;
      const gl = w.scene.renderer.domElement as HTMLCanvasElement;
      w.scene.renderer.render(w.scene.scene, w.scene.camera); // the drawing buffer is only readable right after a draw
      const R = 40, r = gl.width / gl.clientWidth, c = document.createElement('canvas');
      c.width = c.height = 2 * R;
      const g = c.getContext('2d')!;
      g.drawImage(gl, out.x * r - R, out.y * r - R, 2 * R, 2 * R, 0, 0, 2 * R, 2 * R);
      const px = g.getImageData(0, 0, 2 * R, 2 * R).data;
      let best = -1, bx = 0, by = 0, sum = 0;
      for (let j = 0; j < 2 * R; j++) for (let i = 0; i < 2 * R; i++) {
        const l = px[4 * (j * 2 * R + i)] + px[4 * (j * 2 * R + i) + 1] + px[4 * (j * 2 * R + i) + 2];
        sum += l;
        if (l > best) { best = l; bx = i; by = j; }
      }
      return { peak: best / 3, off: Math.hypot(bx + 0.5 - R, by + 0.5 - R), mean: sum / 3 / (4 * R * R), x: out.x, y: out.y };
    }, [ra, dec]);
  };
  for (const [name, ra, dec] of STARS) {
    const p = await look(ra, dec);
    expect(p, name).not.toBeNull();
    expect(p!.off, `${name}: brightest pixel within 2.5 px of its direction (${JSON.stringify(p)})`).toBeLessThan(2.5);
    expect(p!.peak - p!.mean, `${name} stands out from the sky`).toBeGreaterThan(40); // a star centered between pixels peaks at about half
  }
  const bulge = await look(271.5, -28.5); // the Large Sagittarius Star Cloud, by the galactic center
  const pole = await look(192.86, 27.13); // the north galactic pole: no Milky Way
  expect(bulge!.mean).toBeGreaterThan(pole!.mean + 15);
});
