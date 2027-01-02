/**
 * Plan editing and map interaction in the built site (Chromium): the rearranged
 * node value controls (desktop and phone), delete / disable / enable from the
 * node list and the editor, undo and redo (buttons and keys, with coalescing),
 * the select-then-confirm add-node model (a click never adds, a double click
 * never adds), double-click focus with its precedence (a body, a node marker,
 * an ambiguous spot, a trajectory point), and the far-side hit test.
 * Screenshots go to test-results/interaction/ for a human to look at.
 */
import { expect, test, type Locator, type Page } from './test';
import { settled as flightSettled } from './flight';
import { allWindows, reveal, windowOf } from './windows';

const BASE = 'http://localhost:4173';
const SHOTS = 'test-results/interaction';

test.skip(({ browserName }) => browserName === 'firefox', 'Firefox: these flows run in Chromium and WebKit; Firefox has the smaller smoke.e2e.ts (and CI Linux Firefox has no WebGL)');
test.use({ windows: ['mission', 'burn'] });

const errors: string[] = [];
function watch(page: Page): void {
  page.on('console', (m) => {
    if (m.type() === 'error' && !/GL Driver Message|GPU stall/.test(m.text())) errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(e.message));
}

async function settled(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const s = (window as any).sendit?.store.get();
    return s && s.replay && s.replay.plan === s.plan && s.replayStatus === 'idle' && s.replay.preview === null && s.loadingTarget === null;
  }, null, { timeout: 120_000 });
}

/** Wait until the app has drawn `k` more frames, so screen positions read next match the camera. */
async function frames(page: Page, k = 2): Promise<void> {
  const n0 = await page.evaluate(() => (window as any).sendit.renders());
  await page.waitForFunction(([n, kk]) => (window as any).sendit.renders() >= n + kk, [n0, k] as const, { timeout: 60_000 });
}

/** Wait until the camera has stopped moving (focus glides and zoom smoothing are time-based, seconds long) and that view
 * is on screen. A spot found on screen while the view still drifts is stale by the time of the click. */
async function settle(page: Page): Promise<void> {
  await page.waitForFunction(() => (window as any).sendit.camera.settled(), undefined, { timeout: 30_000 });
  await frames(page);
}

async function fresh(page: Page, mission = 'geo-from-leo'): Promise<void> {
  errors.length = 0;
  watch(page);
  await page.goto(`${BASE}/`);
  await page.evaluate(() => localStorage.clear());
  await settled(page); // WebKit reports the outgoing page's in-flight worker fetches as errors if it is reloaded mid-load
  await page.goto(`${BASE}/`);
  await settled(page);
  await page.locator('select.mission-select').selectOption(mission, { force: true });
  await settled(page);
}

/**
 * A double click at a client point whose two clicks happen at the same instant, whatever the load on the machine: the four
 * pointer events are made first (an event's timeStamp is when it was made; the app times taps by it), then delivered in one
 * task, each press to whatever is under the point by then. Use it where the first click starts work in the page (selecting a
 * node, moving the time cursor). `page.mouse.dblclick` sends the events one at a time and waits for the page after each, so
 * there the second click can come later than the app's double-click window (350 ms) on a slow runner, and is then a second
 * single click: nothing is focused (#133).
 */
async function doubleClick(page: Page, x: number, y: number): Promise<void> {
  await page.evaluate(([cx, cy]) => {
    const ev = (type: string) => new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, pointerId: 9500, pointerType: 'mouse', isPrimary: true, clientX: cx, clientY: cy, button: 0, buttons: type === 'pointerdown' ? 1 : 0 });
    const clicks = [[ev('pointerdown'), ev('pointerup')], [ev('pointerdown'), ev('pointerup')]];
    for (const [down, up] of clicks) {
      const target = document.elementFromPoint(cx, cy);
      if (!target) throw new Error(`nothing at ${cx}, ${cy}`);
      target.dispatchEvent(down);
      target.dispatchEvent(up);
    }
  }, [x, y] as const);
}

const nodeCount = (page: Page) => page.evaluate(() => (window as any).sendit.nodesOf().length as number);
const state = (page: Page) => page.evaluate(() => {
  const s = (window as any).sendit.store.get();
  return { t: s.t as number, epoch: s.plan.epoch as number, focus: s.focus as number, selectedNode: s.selectedNode as number | null };
});

/** One node in a low orbit, selected, its editor on screen. */
async function oneNode(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = (window as any).sendit;
    w.editor.addNode(4000, { kind: 'orbital', body: 'earth' }, [600, 0, 0]);
    w.store.set({ paused: true });
  });
  await settled(page);
}

test.describe('desktop', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('node controls: one line per value; delete, disable, enable, undo, redo', async ({ page }) => {
    await fresh(page);
    await oneNode(page);
    const pro = page.locator('.ui-step', { has: page.locator('input[title="Prograde delta-v, m/s"]') });
    // One line: label, 0 and ±, the value, −, how much, +. A time has no 0 or ±.
    const cells = (row: Locator) => row.locator('.ui-step-label, button, input, .ui-step-amount').evaluateAll((es) => es.map((e) => (e.tagName === 'INPUT' ? 'input' : e.textContent)));
    expect(await cells(pro)).toEqual(['Prograde', '0', '±', 'input', '−', '1 m/s', '+']);
    const time = page.locator('.ui-step', { has: page.locator('input.met-input') });
    expect(await cells(time)).toEqual(['Time', 'input', 'MET', '−', '1 min', '+', '']);
    expect((await pro.boundingBox())!.height).toBeLessThanOrEqual(26);
    await page.locator('.panel.nodes').screenshot({ path: `${SHOTS}/1-node-controls-1280.png` });

    // ± flips the sign; a burst of step clicks is one undo step.
    const dv = () => page.evaluate(() => (window as any).sendit.nodesOf()[0].node.dv[0] as number);
    await pro.getByRole('button', { name: 'Prograde: flip sign' }).click();
    expect(await dv()).toBeCloseTo(-600, 6);
    // The burst is grouped by interaction (the pointer stays on the button), not by wall-clock time: a pause
    // longer than the 1.5 s idle window in the middle (what a loaded machine produces) still gives one step.
    await page.locator('.node-detail').getByRole('button', { name: '10', exact: true }).click();
    for (let k = 0; k < 5; k++) {
      if (k === 2) await page.waitForTimeout(2000);
      await pro.getByRole('button', { name: 'Prograde: +10 m/s', exact: true }).click();
    }
    expect(await dv()).toBeCloseTo(-550, 9);
    await page.locator('.topbar').getByRole('button', { name: /^Undo\b/ }).click();
    expect(await dv()).toBeCloseTo(-600, 6);
    await page.locator('.topbar').getByRole('button', { name: /^Undo\b/ }).click();
    expect(await dv()).toBeCloseTo(600, 6);
    await page.locator('.topbar').getByRole('button', { name: /^Redo\b/ }).click();
    expect(await dv()).toBeCloseTo(-600, 6);

    // Delete from the list row, then undo with Ctrl+Z (the canvas has focus, not a text field).
    const plan0 = await page.evaluate(() => JSON.stringify((window as any).sendit.store.get().plan));
    await expect(page.getByRole('button', { name: /^Delete (burn|this)/ })).toHaveCount(1);
    await expect(page.getByRole('checkbox', { name: /^Burn \d enabled$/ })).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'Delete burn 1' })).toBeVisible();
    await page.getByRole('button', { name: 'Delete burn 1' }).click();
    expect(await nodeCount(page)).toBe(0);
    await page.screenshot({ path: `${SHOTS}/2-deleted-1280.png` });
    await page.locator('#view').focus().catch(() => undefined);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press('ControlOrMeta+z');
    expect(await nodeCount(page)).toBe(1);
    expect(await page.evaluate(() => JSON.stringify((window as any).sendit.store.get().plan))).toBe(plan0);
    await page.keyboard.press('ControlOrMeta+Shift+z');
    expect(await nodeCount(page)).toBe(0);
    await page.keyboard.press('ControlOrMeta+z');
    await settled(page);
    await page.screenshot({ path: `${SHOTS}/3-undo-delete-1280.png` });

    // The Delete key does the same; there is one Delete button per burn, and one Disable.
    await page.evaluate(() => (window as any).sendit.store.set({ selectedNode: 0 }));
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press('Delete');
    expect(await nodeCount(page)).toBe(0);
    await page.locator('.topbar').getByRole('button', { name: /^Undo\b/ }).click();
    expect(await nodeCount(page)).toBe(1);

    // The box sits in the same place on the row, on and off.
    const on = page.getByRole('checkbox', { name: 'Burn 1 enabled' });
    await expect(on).toBeChecked();
    const place = (b: typeof on) => b.evaluate((e) => { const r = e.getBoundingClientRect(), l = e.closest('.node-row')!.getBoundingClientRect(); return [r.left - l.left, r.top - l.top, r.width, r.height]; });
    const was = await place(on);
    await on.click();
    expect(await nodeCount(page)).toBe(0);
    const en = page.getByRole('checkbox', { name: /^Enable the disabled node/ });
    await expect(en).toBeVisible();
    await expect(en).not.toBeChecked();
    expect(await place(en)).toEqual(was);
    await page.locator('.panel.nodes').screenshot({ path: `${SHOTS}/4-disabled-1280.png` });
    await en.click();
    expect(await nodeCount(page)).toBe(1);
    await page.locator('.topbar').getByRole('button', { name: /^Undo\b/ }).click(); // undo enable
    expect(await nodeCount(page)).toBe(0);
    await page.locator('.topbar').getByRole('button', { name: /^Undo\b/ }).click(); // undo disable
    expect(await nodeCount(page)).toBe(1);
    expect(await page.evaluate(() => (window as any).sendit.store.get().parked.length)).toBe(0);
    expect(errors).toEqual([]);
  });

  test('a click picks a trajectory point and never adds a node; a double click focuses and never adds', async ({ page }) => {
    await fresh(page);
    // The flight ends within one turn after the burn: a click on any of many turns a pixel apart could pick another's time.
    await page.evaluate(() => (window as any).sendit.editor.setDuration(3 * 3600));
    await oneNode(page);
    await flightSettled(page); // the line too: it is made a slice a frame after the replay is there, and until then no point of it can be found (#262)
    await page.evaluate(() => { const w = (window as any).sendit; w.camera.elevation = 1.2; w.camera.setDistance(4e7, true); w.store.set({ focus: w.bodies.indexOf('earth') }); });
    await settle(page);
    // Single click on the trajectory, away from the node: point picked, time cursor there, no node.
    const p = await page.evaluate(() => {
      const w = (window as any).sendit;
      for (let t = 6000; t < 9000; t += 60) {
        const at = w.screenAt(t, true);
        if (!at) continue;
        const q = { ...at, x: Math.round(at.x), y: Math.round(at.y) }; // whole pixels, as WebKit reports a click
        const pick = w.pickAt(q.x, q.y, false, false);
        // The map itself must take the click: a label's text over the point would take it instead (labels are clickable).
        // Nor may another part of the flight lie under it: the click would pick that one's time.
        if (pick.winner?.kind === 'trajectory' && Math.abs(Number(pick.winner.key) - t) < 60 && document.elementFromPoint(q.x, q.y)?.id === 'view') return { ...q, t };
      }
      return null;
    });
    expect(p, 'a clear trajectory point').not.toBeNull();
    await page.mouse.click(p!.x, p!.y);
    await expect(page.locator('.tap-pop')).toBeVisible();
    expect(await nodeCount(page)).toBe(1);
    const s1 = await state(page);
    expect(Math.abs(s1.t - s1.epoch - p!.t)).toBeLessThan(120);
    await page.screenshot({ path: `${SHOTS}/5-point-picked-1280.png` });
    // N adds there.
    await page.keyboard.press('n');
    expect(await nodeCount(page)).toBe(2);
    await page.locator('.topbar').getByRole('button', { name: /^Undo\b/ }).click();
    expect(await nodeCount(page)).toBe(1);

    // Double click on another trajectory point: the spacecraft is focused at that time, still no new node.
    // (The first click of the pair already moves the time cursor there, so the spacecraft itself is under the
    // pointer for the second: by the precedence that is a spacecraft pick; either way the same point.)
    await expect(page.locator('.tap-pop')).toBeHidden(); // N added the node and closed it
    await flightSettled(page); // until the replay after the undo is drawn, the map has only what still holds of the last one
    await settle(page);
    const q = await page.evaluate((t0) => {
      const w = (window as any).sendit;
      for (let t = t0 + 900; t < t0 + 3000; t += 60) {
        const at = w.screenAt(t, true);
        const r = at && { ...at, x: Math.round(at.x), y: Math.round(at.y) };
        // A spot where only the trajectory is under the pointer (on the planet's disc the planet would win).
        const pick = r && w.pickAt(r.x, r.y, false, true).winner;
        if (r && pick?.kind === 'trajectory' && Math.abs(Number(pick.key) - t) < 60 && document.elementFromPoint(r.x, r.y)?.id === 'view') return { ...r, t };
      }
      return null;
    }, p!.t);
    expect(q).not.toBeNull();
    await doubleClick(page, q!.x, q!.y);
    await frames(page);
    expect(await nodeCount(page)).toBe(1);
    const s2 = await state(page);
    expect(s2.focus).toBe(-1);
    expect(Math.abs(s2.t - s2.epoch - q!.t)).toBeLessThan(120);
    expect(['spacecraft', 'trajectory']).toContain(await page.evaluate(() => (window as any).sendit.lastFocusPick()?.kind));

    // A click that ends a camera drag selects nothing.
    if (await page.locator('.tap-pop').isVisible()) await page.locator('.tap-pop button[aria-label="Dismiss"]').click();
    const t0 = (await state(page)).t;
    await page.mouse.move(640, 400);
    await page.mouse.down();
    await page.mouse.move(700, 430, { steps: 5 });
    await page.mouse.up();
    expect(await nodeCount(page)).toBe(1);
    expect((await state(page)).t).toBe(t0);
    await expect(page.locator('.tap-pop')).toBeHidden();
    expect(errors).toEqual([]);
  });

  test('double click: a body, a node marker, an ambiguous spot (node over the planet) focus the right thing', async ({ page }) => {
    await fresh(page);
    await oneNode(page);
    await flightSettled(page);
    await allWindows(page, false); // the Moon may be drawn behind one
    const moon = await page.evaluate(() => (window as any).sendit.bodies.indexOf('moon'));
    const earth = await page.evaluate(() => (window as any).sendit.bodies.indexOf('earth'));
    // Time cursor past the burn, where its error band is not drawn: with it, a frame takes longer in
    // CI's software WebGL, and this test waits for many frames (#194). The double click on the node moves it back.
    // The Moon, seen from a distance where it is a small disc.
    await page.evaluate((e) => {
      const w = (window as any).sendit;
      w.store.set({ focus: e, t: w.store.get().plan.epoch + 7000 });
      w.camera.setDistance(1.2e9, true);
    }, earth);
    await settled(page);
    await settle(page);
    const mp = await page.evaluate((m) => (window as any).sendit.labelAt(String(m)), moon);
    expect(mp, 'the Moon on screen').not.toBeNull();
    await page.mouse.dblclick(mp.x, mp.y);
    await frames(page);
    expect((await state(page)).focus).toBe(moon);
    expect(await nodeCount(page)).toBe(1);

    // Back to Earth, looking down so the node marker sits over the planet's disc: ambiguous spot.
    await page.evaluate((e) => { const w = (window as any).sendit; w.store.set({ focus: e, selectedNode: null }); w.camera.elevation = 0.25; w.camera.setDistance(2.4e7, true); }, earth);
    await settle(page); // the double click on the Moon started a glide; the spot must be found in the final view
    let amb: { x: number; y: number; kinds: string[] } | null = null;
    // The marker is in front of the disc for azimuths of about 180 to 270 degrees: start in the middle and widen to both sides.
    for (let k = 0; k < 24 && !amb; k++) {
      const step = k % 2 ? (k + 1) / 2 : -k / 2;
      await page.evaluate((a) => { (window as any).sendit.camera.azimuth = a; }, ((15 + step) * Math.PI) / 12);
      await settle(page);
      amb = await page.evaluate(() => {
        const w = (window as any).sendit;
        const n = w.labelAt('node:0');
        if (!n || n.occluded) return null;
        const kinds = w.pickAt(n.x, n.y, false, true).candidates.map((c: any) => c.kind);
        return kinds.includes('body') && kinds.includes('trajectory') ? { x: n.x, y: n.y, kinds } : null;
      });
    }
    expect(amb, 'node marker over the Earth disc').not.toBeNull();
    console.log(`ambiguous spot candidates: ${amb!.kinds.join(', ')}`);
    // The first click selects the node (its editor opens, the gizmo is drawn). However long the page is busy with that
    // before it gets to the second click, the two are still a double click: here it is kept busy for longer than the
    // double-click window, once, right after the first click is handled.
    await page.evaluate(() => {
      window.addEventListener('pointerup', () => { const t0 = performance.now(); while (performance.now() - t0 < 450); }, { once: true });
    });
    await expect(windowOf(page, 'burn')).toHaveCount(0);
    await doubleClick(page, amb!.x, amb!.y);
    await expect(windowOf(page, 'burn')).toBeVisible();
    await frames(page);
    // Read everything in one go: the error band is drawn again and the camera glides, so each call to the page waits for a slow frame.
    const s = await page.evaluate(() => {
      const w = (window as any).sendit;
      const st = w.store.get();
      return { pick: w.lastFocusPick()?.kind, focus: st.focus, selectedNode: st.selectedNode, t: st.t - st.plan.epoch, nodes: w.nodesOf().map((n: any) => n.node.t) };
    });
    expect(s.pick).toBe('node');
    expect(s.focus).toBe(-1);
    expect(s.selectedNode).toBe(0);
    expect(s.nodes).toHaveLength(1);
    expect(Math.abs(s.t - s.nodes[0])).toBeLessThan(1);
    expect(errors).toEqual([]);
  });

  test('far side: trajectory points behind the planet are not hit-testable', async ({ page }) => {
    await fresh(page);
    await oneNode(page);
    await flightSettled(page);
    const earth = await page.evaluate(() => (window as any).sendit.bodies.indexOf('earth'));
    await page.evaluate((e) => { const w = (window as any).sendit; w.store.set({ focus: e }); w.camera.elevation = 0.02; w.camera.setDistance(2.2e7, true); }, earth);
    let hidden: { x: number; y: number; t: number } | null = null;
    for (let k = 0; k < 12 && !hidden; k++) {
      await page.evaluate((a) => { (window as any).sendit.camera.azimuth = a; }, (k * Math.PI) / 6);
      await frames(page);
      hidden = await page.evaluate(() => {
        const w = (window as any).sendit;
        for (let t = 100; t < 3900; t += 20) {
          if (!w.occludedAt(t)) continue;
          const q = w.screenAt(t);
          if (q && !w.screenAt(t, true)) return { ...q, t };
        }
        return null;
      });
    }
    expect(hidden, 'a far-side point behind the Earth').not.toBeNull();
    // Whatever the click picks there, it is never a hidden point.
    const pick = await page.evaluate(([x, y]) => (window as any).sendit.pickAt(x, y, false, false), [hidden!.x, hidden!.y]);
    for (const c of pick.candidates.filter((c: any) => c.kind === 'trajectory')) expect(await page.evaluate((t) => (window as any).sendit.occludedAt(t), Number(c.key))).toBe(false);
    const t0 = (await state(page)).t;
    await page.mouse.click(hidden!.x, hidden!.y);
    if (await page.locator('.tap-pop').isVisible()) {
      const s = await state(page);
      expect(await page.evaluate((t) => (window as any).sendit.occludedAt(t), s.t - s.epoch)).toBe(false);
    } else expect((await state(page)).t).toBe(t0);
    await page.mouse.move(hidden!.x, hidden!.y);
    await page.screenshot({ path: `${SHOTS}/9-far-side-1280.png` });
    console.log(`far-side point T+${hidden!.t} s at ${hidden!.x.toFixed(0)}, ${hidden!.y.toFixed(0)}: candidates ${pick.candidates.map((c: any) => c.kind).join(', ') || 'none'}`);
    expect(errors).toEqual([]);
  });

  test.describe('drawn', () => {
    test.use({ drawing: 'full' }); // (their shader, and how they look)
    test('plane discs: procedural, smooth up close and far', async ({ page }) => {
      await fresh(page);
      await page.evaluate(() => {
        const w = (window as any).sendit;
        w.viewSettings.showEquator = true;
        w.store.set({ focus: w.bodies.indexOf('earth') });
        w.camera.elevation = 0.35;
        w.camera.setDistance(6e7, true);
      });
      await (await reveal(page, '#show-equator')).check();
      await allWindows(page, false);
      await frames(page, 3);
      await page.screenshot({ path: `${SHOTS}/10-disc-far-1280.png` });
      // Close to the limb, grazing the plane.
      await page.evaluate(() => { const w = (window as any).sendit; w.camera.elevation = 0.12; w.camera.setDistance(9e6, true); });
      await frames(page, 3);
      await page.screenshot({ path: `${SHOTS}/11-disc-limb-1280.png` });
      // Large disc radius.
      await page.evaluate(() => { const w = (window as any).sendit; w.viewSettings.discRadius = 40; w.camera.elevation = 0.5; w.camera.setDistance(4e8, true); });
      await frames(page, 3);
      await page.screenshot({ path: `${SHOTS}/12-disc-large-1280.png` });
      expect(errors).toEqual([]);
    });
  });
});

test.describe.skip('phone', () => { // mobile support dropped
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });

  test('node controls fit at 390 px; delete by tap and undo; double tap focuses without adding', async ({ page }) => {
    await fresh(page);
    await oneNode(page);
    await page.evaluate(() => (window as any).sendit.store.set({ selectedNode: 0 }));
    await page.getByRole('tab', { name: 'Nodes' }).tap();
    await page.locator('.sheet-grip').tap();
    const pro = page.locator('.ui-step', { has: page.locator('input[title="Prograde delta-v, m/s"]') });
    await pro.scrollIntoViewIfNeeded();
    for (const b of await pro.locator('button').all()) {
      const r = (await b.boundingBox())!;
      expect(r.height).toBeGreaterThanOrEqual(43);
      expect(r.width).toBeGreaterThanOrEqual(40);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: `${SHOTS}/p1-node-controls-390.png` });
    // Delete from the row, Undo by tap.
    const del = page.getByRole('button', { name: 'Delete burn 1' });
    await del.scrollIntoViewIfNeeded();
    const db = (await del.boundingBox())!;
    expect(db.height).toBeGreaterThanOrEqual(43);
    await del.tap();
    expect(await nodeCount(page)).toBe(0);
    await page.screenshot({ path: `${SHOTS}/p2-deleted-390.png` });
    const undo = page.locator('.topbar').getByRole('button', { name: /^Undo\b/ });
    await undo.scrollIntoViewIfNeeded();
    await undo.tap();
    expect(await nodeCount(page)).toBe(1);
    await page.screenshot({ path: `${SHOTS}/p3-undone-390.png` });
    expect(errors).toEqual([]);
  });

  test('double tap on the Moon focuses it, adds nothing', async ({ page }) => {
    test.skip(test.info().project.name !== 'chromium', 'drives touch through CDP Input.dispatchTouchEvent (Chromium only); the WebKit touch flow is mobile.e2e.ts');

    await fresh(page);
    await oneNode(page);
    const [moon, earth] = await page.evaluate(() => ['moon', 'earth'].map((b) => (window as any).sendit.bodies.indexOf(b)));
    await page.evaluate((e) => { const w = (window as any).sendit; w.store.set({ focus: e }); w.camera.setDistance(1.2e9, true); }, earth);
    // Turn until the Moon is on the open map (not under the sheet or the top bar).
    let mp: { x: number; y: number } | null = null;
    for (let k = 0; k < 24 && !mp; k++) {
      await page.evaluate((a) => { (window as any).sendit.camera.azimuth = a; }, (k * Math.PI) / 12);
      await frames(page);
      mp = await page.evaluate((m) => {
        const p = (window as any).sendit.labelAt(String(m));
        if (!p || p.occluded) return null;
        const hit = document.elementFromPoint(p.x, p.y);
        return hit && (hit.id === 'view' || hit.closest('.label')) ? p : null;
      }, moon);
    }
    expect(mp, 'the Moon on the open map').not.toBeNull();
    const cdp = await page.context().newCDPSession(page);
    for (let k = 0; k < 2; k++) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: mp!.x, y: mp!.y }] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    }
    await frames(page);
    expect((await state(page)).focus).toBe(moon);
    expect(await nodeCount(page)).toBe(1);
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${SHOTS}/p4-doubletap-moon-390.png` });
    expect(errors).toEqual([]);
  });
});
