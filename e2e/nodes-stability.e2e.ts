/**
 * The Maneuver nodes panel holds still while a burn is edited: with a node of
 * a staged plan selected, step-button clicks and a drag of a label run
 * edit → replay pending → replay done cycles, sampled every animation frame.
 * No control (step buttons, labels, value fields, the step size, the row's
 * buttons) may move by more than 0.5 px, the clicked button stays the same
 * element and keeps focus, and the window's scroll position does not change.
 * Run at two widths (360 and 460 px).
 *
 * Two checks do not depend on the machine's speed or fonts (issue #117):
 * the panel's rows fit its width (a row wider than the panel made every row
 * as wide as the longest readout line, so the controls resized whenever that
 * line's text changed), and the "preview" state of a replay (readout values
 * shown as "…"), which a slow machine reaches on its own (replay-worker.ts,
 * PREVIEW_ABOVE_MS of real time) and a fast one never does, is shown by the
 * test itself while the recorder runs.
 */
import { expect, test, type Page } from './test';
import { solveGeo } from './geo';
import { frames } from './view';

const BASE = 'http://localhost:4173';

test.skip(({ browserName }) => browserName !== 'chromium', 'UI checks run in Chromium');

async function settled(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const s = (window as any).sendit?.store.get();
    return s && s.replay && s.replay.plan === s.plan && s.replayStatus === 'idle' && s.replay.preview === null && s.loadingTarget === null;
  }, null, { timeout: 120_000 });
}

/** Watched elements: what the user can click, and the rows / readouts around them (reported, not asserted). */
const CONTROLS = ['.nodes .ui-step button', '.nodes .ui-step-label', '.nodes .ui-step input', '.nodes .node-detail .ui-btn', '.nodes .ui-seg button', '.nodes .node-detail select', '.nodes .node-detail > .ui-fold > summary', '.nodes .nact-btn', '.nodes .ui-check', '.nodes .sep-offer', '.topbar button:not(.chip)', '.topbar a'];
const CONTEXT = ['.nodes .node-row', '.nodes .node-readout .ui-kv', '.nodes .ui-step', '.nodes .ui-fact', '.nodes', '#hud section', '#hud section > *', '.nodes > *', '.nodes .node-detail > *', '.nodes .node-list > *', '#hud section:not(.nodes) button', '#hud section:not(.nodes) select', '#hud section:not(.nodes) input', '#hud section:not(.nodes) .kv', '#hud .event-row', '#hud .scrubber'];

interface Report {
  moved: { sel: string; i: number; dx: number; dy: number; dw: number; dh: number; text: string }[];
  replaced: string[];
  scroll: number[];
  shifts: number;
  sources: string[];
  frames: number;
}

async function startRecorder(page: Page): Promise<void> {
  await page.evaluate(({ controls, context }) => {
    const all = [...controls.map((s: string) => [s, true] as const), ...context.map((s: string) => [s, false] as const)];
    const base = new Map<string, { el: Element; r: DOMRect }>();
    for (const [sel] of all) document.querySelectorAll(sel).forEach((e, i) => base.set(`${sel}|${i}`, { el: e, r: e.getBoundingClientRect() }));
    const panel = document.querySelector('.nodes') as HTMLElement;
    let sc: HTMLElement | null = panel;
    while (sc && !(sc.scrollHeight > sc.clientHeight && /auto|scroll/.test(getComputedStyle(sc).overflowY))) sc = sc.parentElement;
    const rec = { moved: new Map<string, { dx: number; dy: number; dw: number; dh: number; text: string }>(), replaced: new Set<string>(), scroll: new Set<number>([sc?.scrollTop ?? 0]), shifts: 0, frames: 0, stop: false, sources: new Set<string>(), scrollers: new Map<HTMLElement, Set<number>>() };
    new PerformanceObserver((l) => { for (const e of l.getEntries()) { rec.shifts += (e as any).value; for (const s of (e as any).sources ?? []) { const n = s.node as Element | null; rec.sources.add(n ? (n.nodeType === 1 ? n.tagName + '.' + n.className : 'text:' + (n.textContent || '').slice(0, 20) + ' in ' + (n.parentElement?.className ?? '')) : '?'); } } }).observe({ type: 'layout-shift', buffered: false } as any);
    const frame = () => {
      if (rec.stop) return;
      rec.frames++;
      rec.scroll.add(Math.round((sc?.scrollTop ?? 0) * 10) / 10);
      document.querySelectorAll('#hud *').forEach((e) => { const h = e as HTMLElement; if (h.scrollHeight > h.clientHeight + 1) { const v = rec.scrollers.get(h) ?? new Set<number>(); v.add(Math.round(h.scrollTop)); rec.scrollers.set(h, v); } });
      // Each watched element by identity: a rebuilt element counts as replaced, not as moved.
      for (const [k, b] of base) {
        const e = b.el;
        if (!e.isConnected) { rec.replaced.add(k); continue; }
        const r = e.getBoundingClientRect();
        const d = { dx: r.x - b.r.x, dy: r.y - b.r.y, dw: r.width - b.r.width, dh: r.height - b.r.height, text: (e.textContent || (e as HTMLInputElement).value || '').trim().slice(0, 40) };
        const m = Math.max(Math.abs(d.dx), Math.abs(d.dy), Math.abs(d.dw), Math.abs(d.dh));
        const prev = rec.moved.get(k);
        if (m > 0.5 && (!prev || m > Math.max(Math.abs(prev.dx), Math.abs(prev.dy), Math.abs(prev.dw), Math.abs(prev.dh)))) rec.moved.set(k, d);
      }
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
    (window as any).__rec = rec;
  }, { controls: CONTROLS, context: CONTEXT });
}

async function stopRecorder(page: Page): Promise<Report> {
  return page.evaluate(() => {
    const rec = (window as any).__rec;
    rec.stop = true;
    return {
      moved: [...rec.moved.entries()].map(([k, d]: [string, any]) => ({ sel: k.split("|")[0], i: Number(k.split("|")[1]), ...d })),
      replaced: [...rec.replaced],
      scroll: [...rec.scroll],
      shifts: rec.shifts, sources: [...rec.sources, ...[...rec.scrollers.entries()].filter(([, v]: any) => v.size > 1).map(([e, v]: any) => 'scroll ' + e.className + ' ' + [...v].join('/'))],
      frames: rec.frames,
    };
  });
}

for (const width of [360, 460]) {
  test.describe(`nodes panel holds still, window ${width} px`, () => {
    test.use({ viewport: { width: 1440, height: 900 } });
    test('step clicks and a drag move no control', async ({ page }) => {
      test.setTimeout(400_000);
      await page.goto(`${BASE}/`);
      await page.evaluate((w) => { localStorage.clear(); localStorage.setItem('sendit.windows.v1', JSON.stringify({ burn: { open: true, z: 1, place: { x: 8, y: 70, w, h: 700, collapsed: false, opacity: 0.85, z: 1, fit: false } } })); }, width);
      await page.goto(`${BASE}/`);
      await settled(page);
      await page.evaluate(() => (window as any).sendit.editor.selectMission('geo-from-leo'));
      await settled(page);
      await solveGeo(page);
      await page.evaluate(() => (window as any).sendit.store.set({ selectedNode: 0, selectedSeparation: null }));
      await settled(page);
      const step = page.locator('.nodes .ui-step').nth(1).locator('.ui-step-btn.inc'); // Prograde, small step
      await page.locator('.nodes .node-detail').getByRole('button', { name: '0.1', exact: true }).click();
      await page.locator('.nodes .node-detail > .ui-fold > summary').click(); // the readout, open
      await step.scrollIntoViewIfNeeded();
      await frames(page, 1);
      const b = (await step.boundingBox())!;
      const handle = await step.elementHandle();
      // The panel's rows fit inside it: none is wider than the panel's content box (clipped by the window).
      const fit = await page.evaluate(() => {
        const body = document.querySelector('.nodes .sec-body') as HTMLElement;
        const cs = getComputedStyle(body);
        const box = body.getBoundingClientRect();
        const right = box.right - parseFloat(cs.paddingRight) - parseFloat(cs.borderRightWidth);
        return [...body.querySelectorAll('.node-list, .node-detail, .node-row, .node-row > *, .ui-step, .ui-step > *, .ui-facts, .burn-head > *, .burn-bar > *, .node-readout .ui-kv')]
          .map((e) => ({ el: e.className, over: Math.round((e.getBoundingClientRect().right - right) * 10) / 10 }))
          .filter((o) => o.over > 0.5);
      });
      expect(fit).toEqual([]);
      await startRecorder(page);
      // A replay's preview for this plan, as a slow machine shows before the full replay lands: the readout's
      // replay values read "…". Set here rather than waited for, so it is sampled whatever the replay's speed.
      const readout = page.locator('.nodes .node-readout').first();
      await page.evaluate(() => {
        const st = (window as any).sendit.store;
        const { replay } = st.get();
        (window as any).__replay0 = { replay };
        st.set({ replay: { ...replay, preview: 1 } });
      });
      await expect(readout).toContainText('projected …');
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      await page.evaluate(() => (window as any).sendit.store.set((window as any).__replay0));
      await expect(readout).not.toContainText('projected …');
      await settled(page);
      // Clicks at a fixed screen point, as a user does: if the button moved, the click lands elsewhere.
      const dvOf = () => page.evaluate(() => (window as any).sendit.nodesOf()[0].node.dv[0] as number);
      const dv0 = await dvOf();
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
      for (let k = 0; k < 4; k++) {
        await page.mouse.down();
        await page.mouse.up();
        await page.waitForTimeout(k === 3 ? 0 : 250);
      }
      await settled(page);
      await page.waitForTimeout(200);
      // Every click landed on the button: four small steps.
      expect(await dvOf()).toBeCloseTo(dv0 + 4 * 0.1, 2);
      // The button under the pointer is still the one first clicked.
      const sameEl = await handle!.evaluate((e, p) => e.isConnected && document.elementFromPoint(p.x, p.y)?.closest('button') === e, { x: b.x + b.width / 2, y: b.y + b.height / 2 });
      const focused = await handle!.evaluate((e) => document.activeElement === e);
      // Drag the label (Normal axis) 60 px right and back, slowly.
      const pad = page.locator('.nodes .ui-step').nth(2).locator('.ui-step-label');
      const pb = (await pad.boundingBox())!;
      await page.mouse.move(pb.x + pb.width / 2, pb.y + pb.height / 2);
      await page.mouse.down();
      for (let k = 1; k <= 10; k++) { await page.mouse.move(pb.x + pb.width / 2 + k * 6, pb.y + pb.height / 2); await page.waitForTimeout(60); }
      for (let k = 9; k >= 0; k--) { await page.mouse.move(pb.x + pb.width / 2 + k * 6, pb.y + pb.height / 2); await page.waitForTimeout(60); }
      await page.mouse.up();
      await settled(page);
      await page.waitForTimeout(200);
      const rep = await stopRecorder(page);
      console.log(`window ${width}: ${rep.frames} frames, layout shift ${rep.shifts.toFixed(4)}, scroll ${JSON.stringify(rep.scroll)}`);
      for (const m of rep.moved) console.log(`  moved ${m.sel}[${m.i}] dx ${m.dx.toFixed(1)} dy ${m.dy.toFixed(1)} dw ${m.dw.toFixed(1)} dh ${m.dh.toFixed(1)} "${m.text}"`);
      for (const r of rep.sources) console.log(`  shift source ${r}`);
      for (const r of rep.replaced) console.log(`  replaced ${r}`);
      const dv = await page.evaluate(() => (window as any).sendit.nodesOf()[0].node.dv[0]);
      console.log(`  prograde now ${dv}`);
      const controlsMoved = rep.moved.filter((m) => CONTROLS.includes(m.sel));
      expect(controlsMoved).toEqual([]);
      expect(rep.replaced.filter((r) => /ui-step|nact-btn|ui-check/.test(r))).toEqual([]);
      expect(sameEl).toBe(true);
      expect(focused).toBe(true);
      expect(rep.scroll.length).toBe(1);
    });
  });
}
