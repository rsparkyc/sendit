/**
 * The error band's fill is blended, many slices deep. On a flight of several burns past the planets the map is inside the
 * cones of its later legs, and drawn as they are they would cover every pixel some 1,500 times: 8 frames a second on a fast
 * computer (#373). What is counted here is the pixels shaded for it, not the frame rate: every triangle's area in view, from the
 * meshes and the camera that are drawn (worked out apart from src/app/fill-cost.ts, which only estimates it).
 */
import { settled } from './flight';
import { expect, test } from './test';
import { frames } from './view';

const BASE = 'http://localhost:4173';
/** The owner's flight to Jupiter by Venus, the Earth twice and Mars: 5 burns, seen from beside the Earth. */
const LINK = '#m=sandbox&p=UwIGAOpiqHbyJau2ykLKQSQhHgXAY6VBEeotgZmXcT0CDmNhcGUtY2FuYXZlcmFsBvIlq7bKQspB_HbvAk6MWEAAAAAAAGoIQQAAAAAA4IBAAAAAAAAAK0AAAAAAAAAAAAMAAAAA4IwaQQAAAAAAiddAAQAAAAA0YV9BAAAAAABwc0AAAAAAwDj7QAAAAAAAQK9AAQAAAAAQ8C1BAAAAAADAdUAAAAAAAECfQAAAAAAAIIxAAQAAAAAAAHlAAAAAAAAAdEAGAAAAwNntJ1LmQPWx6zNz8VFAAQDL5Q8glP7vP6nyYqPulpK_i-HkEwQZcb8BBWVhcnRoAXbt3CnIIgBBAHBvidZ_yW9BvQygvJIjZkACABZ6hvv44O4_ffcMKbyK0D8buksvwCKnPwEDc3VuALrGnGlCg4NBg5e8AtDZQEACAFIsiKPMre4_wHQxQGM9uD_6WtyzMCnRPwEDc3VuAMsiDkaYL5hBmx9pzbesm0ACADG23rmm_O8_qergOqdZij84Jid95SSavwEFZWFydGgA_lZD_grrm0EIQwuejWzvPwIAxe_MNmhb77-2BLcMmVPJv8eFyA83tJm_AQNzdW4&a=%5B%5B%22venus%22%2C12657394%2C148.09%2C897662661%5D%2C%5B%22earth%22%2C3009016%2C174.44%2C919498955%5D%2C%5B%22earth%22%2C830333%2C182.16%2C982613748%5D%2C%5B%22mars%22%2C150000%2C340.72%2C990490925%5D%2C%5B%22jupiter%22%2C1000000%2C177.79%2C1059846365%5D%5D&r=.0_1_2_3_4&v=1~earth~in:earth~881170313.337~3~1~2.95~1.55~23.9684~0~';
/** Pixels shaded: fill-cost.ts plans for 370 million, and estimates from a sample of the triangles (hence the 15%). */
const BUDGET = 1.15 * 370e6;

test.use({ deviceScaleFactor: 2, viewport: { width: 800, height: 600 }, drawing: 'full' });

test('the band of a flight with 5 burns stays within its budget from every distance, direction and focus', async ({ page }) => {
  test.setTimeout(180_000);
  // Nothing is drawn, which would take software WebGL minutes: how it would be drawn is worked out all the same.
  // So the map can be as large as the one it was slow on.
  await page.addInitScript(() => {
    const id = setInterval(() => {
      const r = (window as any).sendit?.scene?.renderer;
      if (r) { r.render = (scene: { updateMatrixWorld(): void }) => scene.updateMatrixWorld(); clearInterval(id); }
    }, 20);
  });
  await page.goto(`${BASE}/${LINK}`);
  await settled(page);
  await expect.poll(() => page.evaluate(() => (window as any).sendit.scene.bandFills.segs.length), { timeout: 60_000 }).toBeGreaterThan(3);
  await page.setViewportSize({ width: 2560, height: 1300 });
  await expect.poll(() => page.evaluate(() => (window as any).sendit.scene.renderer.domElement.width)).toBe(5120);
  await page.evaluate(() => {
    (window as any).fragments = (): { layers: number; shaded: number } => {
      const s = (window as any).sendit.scene, el = s.renderer.domElement;
      const view = s.camera.projectionMatrix.clone().multiply(s.camera.matrixWorldInverse);
      const planes = [(v: number[]) => v[2] - 1e-9, (v: number[]) => v[2] + v[0], (v: number[]) => v[2] - v[0], (v: number[]) => v[2] + v[1], (v: number[]) => v[2] - v[1]];
      let layers = 0, shaded = 0;
      for (const { mesh } of [s.bandFills, s.cutFills].filter((g) => g.group.visible).flatMap((g) => g.segs)) {
        const e = view.clone().multiply(mesh.matrixWorld).elements, p = mesh.geometry.getAttribute('position').array, ix = mesh.geometry.index.array;
        let area = 0;
        for (let i = 0; i < ix.length; i += 3) {
          // Its corners in clip space (x, y, w), cut to the view.
          let q: number[][] = [0, 1, 2].map((c) => [0, 1, 3].map((k) => e[k] * p[3 * ix[i + c]] + e[4 + k] * p[3 * ix[i + c] + 1] + e[8 + k] * p[3 * ix[i + c] + 2] + e[12 + k]));
          for (const f of planes) {
            q = q.flatMap((u, j) => {
              const w = q[(j + 1) % q.length], a = f(u), b = f(w);
              return [...(a >= 0 ? [u] : []), ...(a >= 0 !== b >= 0 ? [u.map((x, k) => x + (a / (a - b)) * (w[k] - x))] : [])];
            });
          }
          area += Math.abs(q.reduce((a, u, j) => { const w = q[(j + 1) % q.length]; return a + (u[0] * w[1] - w[0] * u[1]) / (u[2] * w[2]); }, 0)) / 8;
        }
        layers += area;
        // Drawn on the map itself, or in the coarse picture.
        shaded += area * (mesh.layers.mask & 1 ? el.width * el.height : el.clientWidth * el.clientHeight * s.coarseFill.scale ** 2);
      }
      return { layers, shaded };
    };
  });
  let worst = { layers: 0, shaded: 0, at: '' }, deepest = 0;
  for (const focus of ['earth', 'spacecraft', 'venus']) {
    await page.evaluate((id) => {
      const w = (window as any).sendit;
      w.store.set({ focus: id === 'spacecraft' ? -1 : w.bodies.indexOf(id) });
    }, focus);
    for (const [azimuth, elevation] of [[-1.03, 0.4], [1, -0.2], [2.5, 1.3]]) {
      for (const distance of [8e6, 4e7, 1e9, 2.4e10, 2e11, 1e12, 1e13]) {
        await page.evaluate(([a, e, d]) => { const c = (window as any).sendit.camera; c.stop(); c.azimuth = a; c.elevation = e; c.setDistance(d, true); }, [azimuth, elevation, distance]);
        await frames(page, 1);
        const now = await page.evaluate(() => (window as any).fragments());
        deepest = Math.max(deepest, now.layers);
        if (now.shaded > worst.shaded) worst = { ...now, at: `${focus}, ${distance} m, ${azimuth}, ${elevation}` };
      }
    }
  }
  console.log(`Band fill: ${Math.round(deepest)} layers at most; ${Math.round(worst.shaded / 1e6)} million pixels shaded at most (${worst.at}, ${Math.round(worst.layers)} layers)`);
  expect(deepest).toBeGreaterThan(1000); // the views that were slow are among these
  expect(worst.shaded).toBeLessThan(BUDGET);
});
