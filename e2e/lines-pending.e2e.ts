/**
 * The flight's line and its nodes are made over several frames when the flight is very long; the old ones stay on the map
 * meanwhile. Here they are held unfinished (sendit.lines.hold), so what is shown in between is checked whatever the
 * machine's speed: nothing of a deleted burn's flight, nothing placed in another frame, and in the end the newest flight.
 */
import { expect, test, type Page } from './test';
import { settled } from './flight';
import { holdResults, installHold, releaseResults } from './hold-results';

const BASE = 'http://localhost:4173';
const BURNS = [[4000, 1500], [40_000, 1500]] as const;

test.skip(({ browserName }) => browserName !== 'chromium', 'UI checks run in Chromium');
test.use({ viewport: { width: 1440, height: 900 } });

interface Shown {
  pending: boolean;
  /** Mission time of the line's last point (null: no line), its number of points and a hash of them. */
  end: number | null; count: number; hash: number;
  /** Points in the scene's flight lines and thick burn arcs drawn. */
  drawn: number; arcs: number[]; thick: number;
  /** Mission times of the nodes, of the burn and event markers, and of the timeline's marks. */
  nodes: number[]; markers: number[]; marks: number[];
  /** Mission times the pointer finds on the line, over a grid of the whole map. */
  picked: number[];
  band: boolean;
}

/** In the page: what the map and the timeline show now. */
function install(): void {
  const w = window as any;
  w.__shown = () => {
    const app = w.sendit, epoch = app.store.get().plan.epoch, path = app.lines.path();
    let hash = 0;
    if (path) for (const x of path.points) hash = (hash * 31 + x) % 1e15;
    const verts = (l: any) => l.group.children.reduce((n: number, c: any) => n + c.geometry.getAttribute('position').count - 1, 0);
    const picked: number[] = [];
    for (let x = 300; x < 1140; x += 12) for (let y = 80; y < 760; y += 12) for (const c of app.pickAt(x, y, false, false).candidates) if (c.kind === 'trajectory') picked.push(Number(c.key));
    return {
      pending: app.lines.pending(), end: path ? path.times[path.times.length - 1] - epoch : null, count: path ? path.times.length : 0, hash,
      drawn: verts(app.scene.trajectory) + verts(app.scene.planned) + verts(app.scene.plannedFaint), arcs: app.lines.arcs().map((a: number[]) => a[0] - epoch), thick: app.scene.burnArcs.group.children.length,
      nodes: app.crossings().map((c: any) => c.t - epoch), markers: app.listedEvents().map((x: any) => x.ev.t - epoch),
      // (Without the plan's own burns: one left past the deleted one keeps its mark.)
      marks: [...document.querySelectorAll<HTMLElement>('.scrubber .tick')].flatMap((e) => (e.dataset.times ?? '').split(',').filter(Boolean).map((t) => Number(t) - epoch)).filter((t) => !app.store.get().plan.burns.some((b: any) => t > b.start - 1 && t < b.start + b.duration + 1)),
      picked, band: app.band() !== null,
    };
  };
  /** Do something, and give what the very next frame shows (the app's own frame callback was asked for first). */
  w.__then = (f: () => void) => new Promise((done) => { requestAnimationFrame(() => { f(); requestAnimationFrame(() => done(w.__shown())); }); });
}

const shown = (page: Page): Promise<Shown> => page.evaluate(() => (window as any).__shown());
const hold = (page: Page, what: 'path' | 'nodes' | null) => page.evaluate((x) => (window as any).sendit.lines.hold(x), what);
const removeBurn = (page: Page, i: number): Promise<Shown> => page.evaluate((k) => (window as any).__then(() => (window as any).sendit.editor.removeNode(k)), i);
const setDv = (page: Page, i: number, dv: number) => page.evaluate(([k, v]) => (window as any).sendit.editor.updateNode(k, { dv: [v, 0, 0] }), [i, dv]);
/** The current plan's replay is here, whole, though its line is not. */
const landed = (page: Page) => page.waitForFunction(() => {
  const w = (window as any).sendit, s = w.store.get();
  return s.replay?.plan === s.plan && s.replay.preview === null && s.replayStatus === 'idle' && w.lines.pending();
}, null, { timeout: 60_000 });

async function open(page: Page): Promise<void> {
  await installHold(page);
  await page.goto(`${BASE}/`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`${BASE}/`);
  await settled(page);
  await page.evaluate(() => { const e = (window as any).sendit.editor; e.selectMission('sandbox'); e.setDuration(3 * 86400); });
  await settled(page);
  for (const [t, dv] of BURNS) {
    await page.evaluate(([x, v]) => (window as any).sendit.editor.addNode(x, { kind: 'orbital', body: 'earth' }, [v, 0, 0]), [t, dv]);
    await settled(page);
  }
  await page.evaluate(() => { const w = (window as any).sendit; w.store.set({ focus: w.bodies.indexOf('earth') }); w.camera.setDistance(1.5e8, true); });
  await page.waitForFunction(() => (window as any).sendit.camera.settled());
  await page.evaluate(install);
}

/** Nothing of the flight past mission time `t` is on the map, the timeline or under the pointer. */
function expectNothingPast(x: Shown, t: number): void {
  expect(x.end ?? 0).toBeLessThanOrEqual(t);
  expect(x.drawn).toBeLessThanOrEqual(x.count);
  for (const k of ['arcs', 'nodes', 'markers', 'marks', 'picked'] as const) expect(x[k].filter((y) => y > t + 1), k).toEqual([]);
  expect(x.thick === 0).toBe(x.arcs.length === 0);
}

for (const [i, what] of [[1, 'path'], [0, 'path'], [1, 'nodes'], [0, 'nodes']] as const) {
  test(`burn ${i + 1} deleted while the ${what} cannot be finished: what it led to is gone in the next frame`, async ({ page }) => {
    await open(page);
    const before = await shown(page);
    // Something past the burn in everything that is checked.
    const cut = await page.evaluate((k) => { const p = (window as any).sendit.store.get().plan; return p.burns[k].start; }, i);
    for (const k of ['nodes', 'markers', 'marks', 'picked', 'arcs'] as const) expect(before[k].filter((y) => y > cut - 1).length, k).toBeGreaterThan(0);

    await hold(page, what);
    // (On a slow machine the edited plan's replay can be here before the next frame, with its own events past the burn.)
    await holdResults(page);
    const now = await removeBurn(page, i);
    expect(now.pending).toBe(true);
    if (what === 'path') {
      expectNothingPast(now, cut);
      expect(now.band).toBe(false);
      // The flight up to there still holds, and stays.
      expect(now.end).toBeGreaterThan(cut - 600);
    } else {
      // The line is the new flight's already; its nodes are not here, nor any of the old one's past the burn.
      expect(now.nodes.filter((y) => y > cut)).toEqual([]);
      expect(now.hash).not.toBe(before.hash);
    }
    // And no different when the edited plan's replay has come.
    await releaseResults(page);
    await landed(page);
    const later = await shown(page);
    if (what === 'path') expectNothingPast({ ...later, markers: [], marks: [] }, cut); // the new flight's events are marked before its line is drawn
    expect(later.nodes.filter((y) => y > cut)).toEqual([]);
    expect(later.markers.filter((y) => y > cut && before.markers.includes(y))).toEqual([]); // none of the old flight's

    await hold(page, null);
    await settled(page);
    const after = await shown(page);
    expect(after.end).toBeGreaterThan(2 * 86400);
    // The timeline has the nodes that came last.
    const marks = new Set(after.marks);
    expect(after.nodes.filter((y) => !marks.has(y))).toEqual([]);
    expect(after.nodes.length).toBeGreaterThan(0);
    expect(after.arcs.length).toBe(1);
  });
}

test('newer replays while the line is unfinished: the last one is drawn, and a deleted burn cuts the old line', async ({ page }) => {
  await open(page);
  const before = await shown(page);
  await setDv(page, 1, 1200);
  await settled(page);
  const want = await shown(page);
  expect(want.hash).not.toBe(before.hash);
  await setDv(page, 1, 1500);
  await settled(page);
  expect((await shown(page)).hash).toBe(before.hash);

  await hold(page, 'path');
  await setDv(page, 1, 1400);
  await landed(page);
  // An edited burn's old line stays until the new one is ready.
  expect(await shown(page)).toMatchObject({ pending: true, hash: before.hash, nodes: before.nodes });
  await setDv(page, 1, 1200);
  await landed(page);
  expect(await shown(page)).toMatchObject({ pending: true, hash: before.hash });
  await hold(page, null);
  await settled(page);
  expect(await shown(page)).toMatchObject({ hash: want.hash, nodes: want.nodes, arcs: want.arcs });

  // The line on the map is older than the flight a burn is deleted from: it is cut where it parts from what is left.
  await hold(page, 'path');
  await setDv(page, 0, 1400);
  await landed(page);
  // (What is left of the newer flight goes on to the second burn, and its events are marked.)
  expectNothingPast({ ...(await removeBurn(page, 1)), markers: [], marks: [] }, BURNS[0][0]);
  await hold(page, null);
  await settled(page);
});

test('another frame while the line is unfinished: nothing placed in the old frame stays', async ({ page }) => {
  await open(page);
  const frame = (kind: 'surface' | 'inertial') => page.evaluate((k) => (window as any).__then(() => {
    const w = (window as any).sendit;
    w.store.set({ frame: { kind: k, center: w.bodies.indexOf('earth') } });
  }), kind) as Promise<Shown>;
  await frame('surface');
  await settled(page);
  const want = await shown(page);
  await frame('inertial');
  await settled(page);
  expect((await shown(page)).hash).not.toBe(want.hash);

  await hold(page, 'path');
  expect(await frame('surface')).toMatchObject({ pending: true, end: null, drawn: 0, thick: 0, nodes: [], picked: [], band: false });
  await hold(page, null);
  await settled(page);
  expect(await shown(page)).toMatchObject({ hash: want.hash, nodes: want.nodes, arcs: want.arcs, drawn: want.drawn });

  await frame('inertial');
  await settled(page);
  await hold(page, 'nodes');
  expect(await frame('surface')).toMatchObject({ pending: true, hash: want.hash, nodes: [] });
  await hold(page, null);
  await settled(page);
  expect((await shown(page)).nodes).toEqual(want.nodes);
});
