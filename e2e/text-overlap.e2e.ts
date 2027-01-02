/**
 * No text is painted over another, or ends at the edge of a window, on flights of months and years, whose times are twice as long
 * as an hour's (T+1174d 03:14:37, 2030-03-29 14:10:07 UTC): the events of the Results window above all, and the other places
 * where it once was. Measured by overlap.ts, in every form of the clock, at the windows' own widths and the narrowest.
 */
import { CHAIN_LINK } from '../src/app/owner-chain-fixture';
import { expect, test, type Locator, type Page } from './test';
import { settled } from './flight';
import { textProblems } from './overlap';
import { openWindow, unfold, type WindowId } from './windows';

const BASE = 'http://localhost:4173';
const DAY = 86400;

test.skip(({ browserName }) => browserName !== 'chromium', 'UI checks run in Chromium');
test.use({ viewport: { width: 1440, height: 900 } });

/** A sandbox flight of `days`, with a burn of `dv` m/s in its first parking orbits. */
async function fly(page: Page, days: number, dv: number): Promise<void> {
  await page.goto(`${BASE}/`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`${BASE}/`);
  await settled(page);
  await page.evaluate(([d, dv]) => {
    const w = (window as any).sendit;
    w.editor.selectMission('sandbox');
    w.editor.setDuration(d);
    w.editor.addNode(6000, { kind: 'orbital', body: 'earth' }, [dv, 0, 0]);
    w.store.set({ selectedNode: null });
  }, [days * DAY, dv]);
  await settled(page);
}
const clock = (page: Page, m: 'met' | 'utc' | 'tdb') => page.evaluate((x) => (window as any).sendit.setTimeMode(x), m);
/** Give a window this width, or the least it takes. */
async function resize(page: Page, id: WindowId, win: Locator, width: number): Promise<void> {
  await page.evaluate(([id, w]) => { const x = (window as any).sendit.layout.windows.get(id); x.state.w = w; x.win.clamp(); }, [id, width] as const);
  if (width >= 320) await expect.poll(async () => (await win.boundingBox())!.width).toBe(width);
}
/** Text over text, or cut off. (An ellipsis is the other specs' business.) */
const problems = async (l: Locator) => {
  expect((await l.innerText()).trim(), `text to look at in ${l}`).not.toBe('');
  return (await textProblems(l)).filter((x) => x.kind !== 'short');
};

for (const { name, days, dv, longest } of [
  { name: 'months about the Earth', days: 150, dv: 2900, longest: /^T\+\d\dd / },
  { name: 'years about the Sun', days: 1500, dv: 4500, longest: /^T\+1\d{3}d / },
]) {
  test(`Results: no time runs under the name of its event, ${name}`, async ({ page }) => {
    test.setTimeout(240_000);
    await fly(page, days, dv);
    const win = await openWindow(page, 'results');
    const rows = win.locator('.event-list:not(.plane-list) .event-row');
    await expect(rows.locator('.emet').filter({ hasText: longest }).first()).toBeAttached();
    await expect(win.locator('.plane-list .event-row').first()).toBeAttached();
    /** Where the names begin, in both lists. */
    const names = () => win.locator('.event-row .ename').evaluateAll((all) => [...new Set(all.map((e) => Math.round(e.getBoundingClientRect().left)))]);
    for (const width of [510, 360, 240]) {
      await resize(page, 'results', win, width);
      let met: number[] = [];
      for (const m of ['met', 'utc', 'tdb', 'met'] as const) {
        await clock(page, m);
        // The lists scroll: what is seen at their start and at their end.
        for (const end of [false, true]) {
          await win.locator('.event-list').evaluateAll((all, end) => all.forEach((e) => { e.scrollIntoView(); e.scrollTop = end ? e.scrollHeight : 0; }), end);
          expect(await problems(win), `${width} px, ${m}`).toEqual([]);
        }
        const x = await names();
        expect(x, `the names' column, ${width} px, ${m}`).toHaveLength(1);
        if (m === 'met') { if (met.length) expect(x).toEqual(met); met = x; }
      }
    }
  });
}

test('Orbit, Δv, Launch, the number fields, the status bar and the timeline: no text is cut off or over another in a narrow place', async ({ page }) => {
  test.setTimeout(240_000);
  await fly(page, 3652.5, 4500);
  await page.evaluate(() => { const w = (window as any).sendit; w.store.set({ t: w.store.get().plan.epoch + 3000 * 86400, paused: true }); });
  // The last label of the scale ends before the box after it.
  await expect(page.locator('.scrub-axis .ax').last()).toHaveText('3652.5d');
  expect(await problems(page.locator('.scrubber'))).toEqual([]);
  await clock(page, 'utc');
  /** Every row of a window, scrolled to, in the narrowest it gets. `rows`: what its rows are, and there must be some of each. */
  const narrow = async (id: WindowId, rows: string[], ...folds: string[]) => {
    const win = await openWindow(page, id);
    for (const f of folds) await unfold(win, f);
    await resize(page, id, win, 200);
    for (const kind of rows) {
      const all = win.locator(kind).filter({ visible: true });
      await expect(all, `${kind} in ${id}`).not.toHaveCount(0);
      for (const row of await all.all()) {
        await row.evaluate((e) => e.scrollIntoView({ block: 'center' }));
        expect(await problems(row), id).toEqual([]); // (what the ascent leaves stays at the top of Launch, over the rows that scroll)
      }
    }
    await win.locator('.fw-close').click();
  };
  await narrow('orbit', ['.orbit-grid .ui-kv', '.orbit-grid .time-toggle']);
  await narrow('results', ['.budget .ui-kv', 'table'], 'Δv and propellant');
  await narrow('vehicle', ['.ui-kv', '.ui-step']);
  // A label longer than its column takes of the field, instead of running into it.
  await page.evaluate(() => (window as any).sendit.planner.open('chain'));
  await unfold(page.locator('.planner'), 'Budget, colors and search');
  const range = page.locator('.planner .ui-step', { hasText: 'Search range' });
  await range.scrollIntoViewIfNeeded();
  expect(await problems(range)).toEqual([]);
  // The planner at its narrowest: its dates whole.
  await page.evaluate(() => (window as any).sendit.planner.open('transfer'));
  const pl = page.locator('.planner');
  await unfold(pl, 'Dates');
  await pl.evaluate((e) => { (e as HTMLElement).style.width = '340px'; });
  const dates = pl.locator('.pl-days > .ui-step').filter({ visible: true });
  await expect(dates).toHaveCount(4);
  for (const row of await dates.all()) expect(await problems(row), 'dates').toEqual([]);
  await page.evaluate(() => (window as any).sendit.planner.close());
  // A mission that begins on a launcher: what its ascent leaves, with the name of the stage that reaches orbit.
  await page.evaluate(() => (window as any).sendit.editor.selectMission('lunar-flyby'));
  await settled(page);
  await narrow('launch', ['.ui-kv', '.ui-step'], 'Ascent breakdown');

  await page.setViewportSize({ width: 800, height: 700 });
  await page.evaluate(() => { document.querySelector('.topbar .chip')!.textContent = '✗ Projected: atmospheric entry'; });
  expect(await problems(page.locator('.topbar'))).toEqual([]);
});

// (Soft: each of these is about another place.)
test('Burns: a burn that was flown has no note, the times are whole at 388 px, and what 300 px cuts off is in the tooltips', async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto(`${BASE}/${CHAIN_LINK}`);
  await settled(page);
  await clock(page, 'utc');
  const win = await openWindow(page, 'burn');
  const cut = (what: string) => win.locator(what).evaluateAll((all) => all.filter((e) => e.checkVisibility() && e.scrollWidth > e.clientWidth).map((e) => (e as HTMLInputElement).value ?? e.textContent));
  const first = win.locator('.node-row').first();
  await expect.soft(first).toHaveClass(/flown/);
  await expect.soft(first).toHaveAttribute('aria-label', /, flown, actual Δv$/);
  await expect.soft(first).toHaveAttribute('title', /Flown: its Δv is the actual one/);
  await resize(page, 'burn', win, 420);
  // The note is there for a screen reader, and takes no room: the delta-v ends where the crosses begin.
  await expect.soft(first.locator('.nstate')).toHaveText('actual');
  const at = (l: Locator) => l.evaluate((e) => { const { left, right } = e.getBoundingClientRect(); return { left, right }; });
  expect.soft((await at(win.locator('.node-row .ndel').nth(2))).left - (await at(win.locator('.node-row .ndv').nth(2))).right).toBeLessThan(8);
  expect.soft(await cut('.node-row :is(.nname, .nmet, .ndv)')).toEqual([]);
  await resize(page, 'burn', win, 388);
  expect.soft(await cut('.node-row :is(.nmet, .ndv)')).toEqual([]);
  await expect.soft(win.locator('.sep-row')).toHaveAttribute('title', /^S2 → SC: drops /);
  // At its narrowest.
  await resize(page, 'burn', win, 300);
  const times = win.locator('.node-row .nmet');
  expect.soft((await cut('.node-row .nmet')).length).toBeGreaterThan(0);
  for (const t of await times.all()) expect.soft((await t.getAttribute('title'))!.startsWith(`${await t.textContent()} · T+`)).toBe(true);
  await win.locator('.node-row:not(.sep-row) .nidx').nth(1).click();
  await win.locator('.node-detail details').evaluateAll((all) => all.forEach((d) => { (d as HTMLDetailsElement).open = true; }));
  const field = win.locator('.node-detail .met-input');
  expect.soft(await cut('.node-detail .met-input')).toHaveLength(1);
  await field.hover();
  const value = await field.inputValue();
  expect.soft((await field.getAttribute('title'))!.startsWith(`${value} · `), 'the time field').toBe(true);
  const prop = win.locator('.node-readout .ui-kv', { hasText: /^Propellant\d/ }).locator('b');
  const plain = (x: string | null) => x!.replace(/\u00a0/g, ' ');
  expect.soft(plain(await prop.getAttribute('title'))).toBe(plain(await prop.textContent()));
});

test('Dates break at no hyphen in the narrowest Orbit and in the Routes tab; the Tisserand Graph enlarged says which planet it leaves, and a flyby its two numbers', async ({ page }) => {
  test.setTimeout(240_000);
  await fly(page, 150, 2900);
  await clock(page, 'utc');
  /** The dates under `l` that take two lines, of how many. */
  const broken = (l: Locator) => l.evaluate((root) => {
    const out: string[] = [];
    let n = 0;
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let t = w.nextNode(); t; t = w.nextNode()) for (const m of t.nodeValue!.matchAll(/\d{4}-\d\d-\d\d/g)) {
      const r = document.createRange();
      r.setStart(t, m.index);
      r.setEnd(t, m.index + m[0].length);
      n++;
      if (new Set([...r.getClientRects()].map((q) => Math.round(q.top))).size > 1) out.push(m[0]);
    }
    return { n, out };
  });
  const orbit = await openWindow(page, 'orbit');
  await resize(page, 'orbit', orbit, 200);
  const next = await broken(orbit.locator('.orbit-grid'));
  expect.soft(next.n).toBeGreaterThan(1);
  expect.soft(next.out).toEqual([]);
  expect.soft(await problems(orbit.locator('.orbit-grid'))).toEqual([]);
  await orbit.locator('.fw-close').click();

  await page.evaluate(() => (window as any).sendit.planner.open('chain'));
  const pl = page.locator('.planner');
  const notes = pl.locator('.pl-flyby-card .ui-fold-note');
  await expect(notes.first()).toHaveText(/turn/, { timeout: 60_000 });
  await expect.soft(notes.first()).toHaveText(/^turn [\d.]+°\nmax [\d.]+°$/, { useInnerText: true });
  for (const width of [340, 460, 620, 900]) {
    await pl.evaluate((e, w) => { (e as HTMLElement).style.width = `${w}px`; }, width);
    expect.soft(await notes.evaluateAll((all) => all.filter((e) => e.scrollWidth > e.clientWidth || e.scrollHeight > e.clientHeight).length), `${width} px`).toBe(0);
  }
  await pl.evaluate((e) => { (e as HTMLElement).style.width = '340px'; });
  await pl.getByRole('tab', { name: 'Tisserand Graph', exact: true }).click();
  await pl.getByRole('button', { name: /^Enlarge/ }).click();
  const leaving = pl.locator('.pl-where-head select[title="Pass to look at"]');
  await expect.soft(leaving.locator('option:checked')).toHaveText(/^\d\. [A-Z]/);
  expect.soft(await leaving.evaluate((e) => { // as wide as it would like to be
    const now = e.getBoundingClientRect().width;
    const free = document.body.appendChild(e.cloneNode(true)) as HTMLElement;
    Object.assign(free.style, { position: 'absolute', width: 'max-content', font: getComputedStyle(e).font });
    const all = free.getBoundingClientRect().width;
    free.remove();
    return all - now;
  })).toBeLessThan(1);
  await pl.getByRole('button', { name: /^Smaller/ }).click();
  await pl.locator('select[title="Stop 3 body"]').selectOption('mercury');
  await pl.getByRole('tab', { name: /^Routes/ }).click();
  const routes = pl.locator('.pl-routes');
  await expect.soft(routes.locator('.pl-route-more').filter({ hasText: 'Leaves' }).first()).toBeVisible({ timeout: 90_000 });
  // (Where a line ends depends on the width.)
  for (let width = 340; width <= 460; width += 8) {
    await pl.evaluate((e, w) => { (e as HTMLElement).style.width = `${w}px`; }, width);
    const { n, out } = await broken(routes);
    expect.soft(n).toBeGreaterThan(1);
    expect.soft(out, `${width} px`).toEqual([]);
  }
});

test('A pass as planned and as expected now: its two dates stay in the popup of its mark, and in a narrow Correct course', async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto(`${BASE}/${CHAIN_LINK}&v=1~venus~in:venus~884092232.252~6~1~1.1837~1.1891~27.2568~0~`);
  await page.waitForFunction(() => {
    const s = (window as any).sendit?.store.get();
    return s && s.plannedState === 'ready' && s.replay?.plan === s.plan && s.replay.preview === null && s.replayStatus === 'idle';
  }, null, { timeout: 120_000 });
  await page.evaluate(() => (window as any).sendit.camera.setDistance(1.6e9, true));
  const pop = page.locator('.tap-pop');
  for (const m of ['met', 'utc', 'tdb'] as const) {
    await clock(page, m);
    // (Two clicks soon after each other are a double click, which looks at the pass and shows no popup.)
    await expect(async () => {
      await page.locator('.label.planned-pass .text').filter({ hasText: 'Planned Venus' }).click();
      await expect(pop.locator('.pass-now')).toBeVisible({ timeout: 5000 });
    }).toPass({ timeout: 60_000 });
    // (Nothing cuts it off there: it would run out over the map.)
    const past = await pop.evaluate((e) => e.querySelector('.pass-now table')!.getBoundingClientRect().right - (e.getBoundingClientRect().right - parseFloat(getComputedStyle(e).paddingRight)));
    expect(past, m).toBeLessThanOrEqual(1);
    expect(await problems(pop), m).toEqual([]);
    await pop.getByRole('button', { name: 'Dismiss' }).click();
  }
  await page.locator('.cb-course').click();
  const pl = page.locator('.planner');
  await unfold(pl, 'The flight as planned');
  for (const width of [460, 340]) {
    await pl.evaluate((e, w) => { (e as HTMLElement).style.width = `${w}px`; }, width);
    for (const m of ['met', 'utc', 'tdb'] as const) {
      await clock(page, m);
      expect(await problems(pl.locator('.pl-course')), `${width} px, ${m}`).toEqual([]);
    }
  }
});
