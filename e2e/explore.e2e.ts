/** Exploring on the Tisserand Graph of the Flyby chain tab: a tour made up by clicking, with no destination, then dates for it. */
import { expect, test, type Locator, type Page } from './test';
import { TOUR_LINK } from '../src/app/tour-fixture';
import { atRest, mapView, measure, zoomAt } from './orbit-map';
import { toolButton } from './windows';

const SHOTS = 'test-results/planner';
test.skip(({ browserName }) => browserName === 'firefox', 'Firefox: the planner flows run in Chromium and WebKit');
test.describe.configure({ lock: 'planner' });

const stops = (pl: Locator) => pl.locator('.pl-stop').evaluateAll((rows) => rows.map((r) => [r.querySelector('select')!.value, r.querySelector<HTMLInputElement>('.ui-time input')!.value].join(' ')));

/** The Flyby chain tab on its Tisserand Graph, with room; the errors the page had. */
async function graph(page: Page, link = ''): Promise<{ pl: Locator; errors: string[] }> {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.setViewportSize({ width: 1440, height: 950 });
  await page.goto(`http://localhost:4173/${link}`);
  await page.waitForFunction(() => (window as any).sendit?.store.get().replayStatus === 'idle', null, { timeout: 120_000 });
  await toolButton(page, 'planner').click();
  const pl = page.locator('.planner');
  await pl.getByRole('tab', { name: 'Flyby chain' }).click();
  await pl.evaluate((e) => { Object.assign(e.style, { left: '8px', top: '40px', width: '1310px', height: '865px' }); });
  await pl.getByRole('tab', { name: 'Tisserand Graph', exact: true }).click();
  await expect(pl.locator('.pl-legplots')).toHaveAttribute('data-state', 'ready', { timeout: 60_000 });
  return { pl, errors };
}

test('exploring: from planet to planet by clicking, back and another way; the chain stays, until Find dates makes it the chain', async ({ page }) => {
  const { pl, errors } = await graph(page);
  const where = pl.locator('.pl-where');
  const text = pl.locator('.pl-where-text .pl-room > :last-child');
  const explore = pl.getByRole('button', { name: 'Explore', exact: true });
  const steps = pl.getByRole('group', { name: 'Steps so far' });
  const trail = (names: string[]) => expect(steps.locator('button, b')).toHaveText(names);
  /** Click the last drawn of these (of a planet's diamonds, the one on the largest orbit) that is what lies on top where it is (a diamond may have a dot over it), or beside it. */
  const click = async (part: string, says: string | RegExp, [dx, dy] = [0, 0]) => {
    // (Once the map stays as it is.)
    await measure(where, []);
    const n = await pl.locator(part).count();
    for (let i = n - 1; i >= 0; i--) {
      const [x, y] = await pl.locator(part).nth(i).evaluate((e) => { const r = e.getBoundingClientRect(); return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)]; });
      await page.mouse.move(x + dx, y + dy);
      await measure(where, []);
      if (i && !new RegExp(says).test((await text.textContent())!)) continue;
      await expect(text).toContainText(says);
      await page.mouse.click(x + dx, y + dy);
      return page.mouse.move(2, 2);
    }
    throw new Error(`not on the map: ${part}`);
  };
  const chain = await stops(pl);
  const chainText = (await text.textContent())!;
  const plan = () => page.evaluate(() => JSON.stringify((window as any).sendit.store.get().plan));
  const planned = await plan();
  const pic = () => pl.locator('.pl-where-pic').boundingBox();
  const size = await pic();

  // It begins with a planet alone, and the map stays where it is.
  await explore.click();
  await expect(explore).toHaveAttribute('aria-pressed', 'true');
  expect(await pic()).toEqual(size);
  await expect(text).toContainText('Leaving Earth: click any orbit that meets it');
  await expect(pl.locator('.pl-target')).toHaveCount(8);
  await expect(pl.locator('.pl-mark')).toHaveCount(0);
  await trail(['Earth']);
  await expect(pl.getByRole('button', { name: 'Find dates' })).toBeDisabled();
  await pl.getByRole('button', { name: /^Enlarge/ }).click();

  // Where a line of the Earth and one of Venus cross: that sets the launch.
  await click('.pl-target[data-body="venus"]', /Leaves Earth at v∞ 6\.00 km\/s, C3 36\.0/, [-20, -20]);
  await trail(['Earth', 'Venus']);
  await expect(text).toContainText('At Venus, v∞ 6.00 km/s');
  await expect(text).toContainText('Left Earth at v∞ 6.00 km/s, C3 36.0');
  // Each click goes on at once, and what is next is about the planet reached. A planet passed before is where it is by then.
  await expect(pl.locator('.pl-target[data-body="earth"]').first()).toBeAttached();
  await click('.pl-target[data-body="earth"]', 'Click to go to Earth');
  await trail(['Earth', 'Venus', 'Earth']);
  await expect(text).toContainText('At Earth, v∞');
  await expect(text).toContainText('Left Earth');
  const v = /At Earth, v∞ ([\d.]+)/.exec((await text.textContent())!)![1];
  await click('.pl-mark[data-ratio="2:1"][data-passes="1"]', '2:1, back at Earth after 2.0 years');
  await trail(['Earth', 'Venus', 'Earth', '2:1 Earth']);
  // (A return keeps the v∞.)
  await expect(text).toContainText(`At Earth, v∞ ${v} km/s`);
  await click('.pl-target[data-body="jupiter"]', 'Click to go to Jupiter');
  await trail(['Earth', 'Venus', 'Earth', '2:1 Earth', 'Jupiter']);
  await expect(pl.locator('.pl-map-leg')).toHaveCount(4);
  await page.screenshot({ path: `${SHOTS}/5a-explore-jupiter.png` });

  // Back to an earlier step by its number, and another way from there. Step back undoes both.
  await click('.pl-map-leg[data-leg="2"]', 'Click to go back to it');
  await trail(['Earth', 'Venus', 'Earth']);
  await click('.pl-target[data-body="mars"]', 'Click to go to Mars');
  await trail(['Earth', 'Venus', 'Earth', 'Mars']);
  await pl.getByRole('button', { name: 'Step back' }).click();
  await pl.getByRole('button', { name: 'Step back' }).click();
  await trail(['Earth', 'Venus', 'Earth', '2:1 Earth', 'Jupiter']);
  // And by the row of planets, to the launch, where an orbit that meets several planets asks for which.
  await steps.getByRole('button').first().click();
  await click('.pl-target[data-body="jupiter"]', 'Click, then choose:', [-200, -30]);
  await expect(steps).toContainText('On to');
  await steps.getByRole('button', { name: 'Mars' }).click();
  await trail(['Earth', 'Mars']);
  await pl.getByRole('button', { name: 'Step back' }).click();
  await pl.getByRole('button', { name: 'Step back' }).click();
  await trail(['Earth', 'Venus', 'Earth', '2:1 Earth', 'Jupiter']);

  // In any layout and font all of it is within the map, and nothing is on anything else.
  await pl.getByRole('button', { name: /^Smaller/ }).click();
  const wrong = await pl.evaluate((root) => {
    const out: string[] = [];
    const style = document.head.appendChild(document.createElement('style'));
    const was = root.style.width;
    for (const font of ['letter-spacing: 0', 'letter-spacing: 0.7px', 'font-family: Verdana, "DejaVu Sans"']) for (const width of [400, 460, 720, 984, 1310, 1387]) {
      style.textContent = `.planner .pl-where :not(svg, svg *) { ${font} !important; }`;
      root.style.width = `${width}px`;
      const at = `${width} px wide, ${font}`;
      const where = root.querySelector('.pl-where')!.getBoundingClientRect();
      const parts = [...root.querySelectorAll<HTMLElement>('.pl-where-head > *, .pl-where-pic, .pl-where-text, .pl-explore-foot > *')].filter((e) => e.getClientRects().length);
      const rects = parts.map((e) => ({ name: e.className || e.textContent!, r: e.getBoundingClientRect() }));
      if (!rects.some(({ name }) => name === 'pl-explore-trail')) out.push(`${at}: no steps shown`);
      rects.forEach(({ name, r }, i) => {
        if (r.left < where.left - 0.5 || r.right > where.right + 0.5 || r.bottom > where.bottom + 0.5) out.push(`${at}: ${name} leaves the map`);
        for (const o of rects.slice(i + 1)) if (Math.min(r.right, o.r.right) - Math.max(r.left, o.r.left) > 0.5 && Math.min(r.bottom, o.r.bottom) - Math.max(r.top, o.r.top) > 0.5) out.push(`${at}: ${name} is on ${o.name}`);
      });
    }
    style.remove();
    root.style.width = was;
    return out;
  });
  expect(wrong).toEqual([]);
  await page.mouse.move(2, 2);

  // Leaving brings back the chain as it was, and coming back what was explored.
  await explore.click();
  await expect(text).toHaveText(chainText);
  expect(await stops(pl)).toEqual(chain);
  expect(await plan()).toBe(planned);
  await expect(pl.getByRole('button', { name: /^Undo/ })).toBeDisabled();
  await explore.click();
  await trail(['Earth', 'Venus', 'Earth', '2:1 Earth', 'Jupiter']);

  // No dates: it says so, and nothing is lost. (Hard to come by with real planets: the answer is made to be too low.)
  await page.evaluate(() => {
    const dates = (window as any).sendit.planner.routeDates, real = dates.dates;
    dates.dates = (jobs: unknown[], got: (i: number, f: any) => void) => {
      dates.dates = real;
      return real.call(dates, jobs, (i: number, f: any) => got(i, { ...f, flyable: false, result: { ...f.result, flybys: f.result.flybys.map((x: object) => ({ ...x, poweredBelowMin: true, poweredBelowSurface: true })) } }));
    };
  });
  const status = pl.locator('.pl-chain-status');
  await pl.getByRole('button', { name: 'Find dates' }).click();
  await expect(status).toHaveAttribute('data-search', 'none', { timeout: 120_000 });
  await expect(status).toContainText('2. Venus below the surface');
  await expect(text).toContainText('No dates found');
  await trail(['Earth', 'Venus', 'Earth', '2:1 Earth', 'Jupiter']);
  expect(await stops(pl)).toEqual(chain);
  await expect(pl.getByRole('button', { name: /^Undo/ })).toBeDisabled();

  // Dates: it is the chain now, its return as one, and one Undo takes all of it back.
  await pl.getByRole('button', { name: 'Find dates' }).click();
  await expect(status).toHaveAttribute('data-search', 'done', { timeout: 120_000 });
  await expect(explore).toHaveAttribute('aria-pressed', 'false');
  expect((await stops(pl)).map((s) => s.split(' ')[0])).toEqual(['earth', 'venus', 'earth', 'earth', 'jupiter']);
  await expect(pl.locator('select[title="Leg 3 resonance"]')).toHaveValue('2:1');
  await expect(pl.locator('.pl-map-leg')).toHaveCount(4, { timeout: 60_000 });
  await page.screenshot({ path: `${SHOTS}/5b-explore-found.png` });
  await pl.getByRole('button', { name: /^Undo/ }).click();
  expect(await stops(pl)).toEqual(chain);
  await expect(pl.getByRole('button', { name: /^Undo/ })).toBeDisabled();
  expect(errors).toEqual([]);
});

test('dates for a tour explored low to the Sun keep near its orbits; the map shows both, until the chain is another; with none near it says so', async ({ page }) => {
  const { pl, errors } = await graph(page);
  const MAP = ['chainUi', 'where', 'map'];
  const where = pl.locator('.pl-where');
  const text = pl.locator('.pl-where-text .pl-room > :last-child'), status = pl.locator('.pl-chain-status');
  const trail = pl.getByRole('group', { name: 'Steps so far' }).locator('button, b');
  const explore = pl.getByRole('button', { name: 'Explore', exact: true }), undo = pl.getByRole('button', { name: /^Undo/ });
  const were = pl.locator('.pl-map-explored'), legs = pl.locator('.pl-map-leg');
  const chain = await stops(pl);
  /** Where an orbit is on the page, AU. */
  const spot = async (rp: number, ra: number) => {
    await atRest(page, MAP);
    await measure(where, []);
    return pl.locator('.pl-where-pic').evaluate((e, [rp, ra]) => {
      const f = (window as any).sendit.planner.chainUi.where.map.frame(), b = e.getBoundingClientRect(), s = (v: number) => -1 / Math.sqrt(v * 149597870700);
      const { x: X, y: Y } = f.view;
      return [b.left + f.l + ((s(rp) - X[0]) / (X[1] - X[0])) * (f.r - f.l), b.top + f.b - ((s(ra) - Y[0]) / (Y[1] - Y[0])) * (f.b - f.t)] as [number, number];
    }, [rp, ra]);
  };
  const names = ['Earth'];
  const go = async (at: [number, number], name: string) => {
    await page.mouse.click(...at);
    await page.mouse.move(2, 2);
    names.push(name);
    await expect(trail).toHaveText(names);
  };
  const mark = async (ratio: string) => { await measure(where, []); return (await measure(where, [`.pl-mark[data-ratio="${ratio}"]`]))[0].at; };
  await explore.click();
  await pl.getByRole('button', { name: /^Enlarge/ }).click();
  await go(await spot(0.52, 1.005), 'Venus');
  await go(await mark('3:4'), '3:4 Venus');
  await go(await mark('2:3'), '2:3 Venus');
  await go(await spot(0.25, 0.74), 'Mercury');
  // (Mercury hardly turns a ship: Venus's diamond is close to the leg that came.)
  await measure(where, []);
  const diamonds = await page.evaluate(() => (window as any).sendit.planner.chainUi.where.map.layers.points.filter((p: any) => p.key.startsWith('body:venus') && p.takes).map((p: any) => [p.orbit.rp / 149597870700, p.orbit.ra / 149597870700]));
  console.log(`Venus from Mercury: ${JSON.stringify(diamonds)}`);
  await go(await spot(...(diamonds[0] as [number, number])), 'Venus');
  await page.screenshot({ path: `${SHOTS}/5i-explore-low.png` });
  const orbits = () => page.evaluate(() => {
    const { map } = (window as any).sendit.planner.chainUi.where, of = (k: string) => map.layers.points.filter((p: any) => p.key.startsWith(k)).map((p: any) => [p.orbit.rp, p.orbit.ra].map((v) => Number((v / 149597870700).toFixed(2))));
    return { flown: of('leg:'), explored: of('explored:') } as Record<'flown' | 'explored', [number, number][]>;
  });
  const asked = (await orbits()).flown;
  await pl.getByRole('button', { name: 'Find dates' }).click();
  await expect(status).toHaveAttribute('data-search', 'done', { timeout: 180_000 });
  await expect(status).toContainText('Every leg is near the orbit you explored');
  await expect(legs).toHaveCount(5, { timeout: 60_000 });
  await expect(were).toHaveCount(5);
  const near = await orbits();
  console.log(`explored ${JSON.stringify(asked)}\nfound    ${JSON.stringify(near.flown)}\n${await status.textContent()}`);
  expect(near.explored).toEqual(asked);
  for (const i of [3, 4]) expect(near.flown[i][0]).toBeLessThan(0.32);
  await page.mouse.move(2, 2);
  await page.screenshot({ path: `${SHOTS}/5j-explore-low-found.png` });

  // They are of this chain: exploring hides them, and they are there again after it; another date keeps them; another chain has none, and Undo brings them back.
  await explore.click();
  await expect(were).toHaveCount(0);
  await explore.click();
  await expect(were).toHaveCount(5);
  await pl.getByRole('button', { name: /^Smaller/ }).click();
  await pl.locator('select[title="Leg 5 revolutions"]').selectOption('4');
  await expect(were).toHaveCount(0);
  await undo.click();
  await expect(were).toHaveCount(5, { timeout: 60_000 });
  await undo.click();
  expect(await stops(pl)).toEqual(chain);
  await expect(were).toHaveCount(0);

  // None near: the cheapest, and it says that they are other orbits. (Made to be so: the searches for near ones are left out.)
  await page.evaluate(() => {
    const dates = (window as any).sendit.planner.routeDates, real = dates.dates;
    dates.dates = (jobs: any[], got: unknown) => {
      dates.dates = real;
      return real.call(dates, jobs.map((j) => ({ ...j, tries: j.tries.filter((t: any) => !t.search.aim) })), got);
    };
  });
  await explore.click();
  await expect(trail).toHaveText(names);
  await pl.getByRole('button', { name: 'Find dates' }).click();
  await expect(status).toHaveAttribute('data-search', 'done', { timeout: 180_000 });
  await expect(status).toContainText('these are the cheapest, and the orbits differ: leg');
  await expect(were).toHaveCount(5, { timeout: 60_000 });
  const cheap = await orbits();
  console.log(`cheapest ${JSON.stringify(cheap.flown)}\n${await status.textContent()}`);
  expect(cheap.flown[3][0]).toBeGreaterThan(0.35);
  await expect(text).toContainText('Faint numbers: the legs as explored');
  const [{ at }] = await measure(where, ['.pl-map-explored[data-leg="4"]']);
  await page.mouse.move(...at);
  await expect(text).toContainText('Leg 4, as explored');
  await page.screenshot({ path: `${SHOTS}/5k-explore-low-cheapest.png` });
  expect(errors).toEqual([]);
});

test('from the chain of the flight that is open: dates found for a tour explored are another chain, and the flight comes back without its orbits', async ({ page }) => {
  const { pl, errors } = await graph(page, TOUR_LINK);
  const were = pl.locator('.pl-map-explored'), legs = pl.locator('.pl-map-leg'), status = pl.locator('.pl-chain-status'), sum = pl.locator('.pl-chain-sum');
  const use = pl.getByRole('button', { name: /^Use this chain/ }), undo = pl.getByRole('button', { name: /^Undo/ }), explore = pl.getByRole('button', { name: 'Explore', exact: true });
  const offer = pl.locator('.pl-tour-offer').getByRole('button', { name: /^Show your flight/ });
  const plan = () => page.evaluate(() => JSON.stringify((window as any).sendit.store.get().plan));
  const planned = await plan();
  const isFlight = async () => {
    await expect(sum).toContainText('Your flight', { timeout: 60_000 });
    await expect(use).toBeDisabled();
    await expect(offer).toBeHidden();
    await expect(legs).toHaveCount(4);
    await expect(were).toHaveCount(0);
  };
  await isFlight();
  const flight = await stops(pl);

  await explore.click();
  const [{ at }] = await measure(pl.locator('.pl-where'), ['.pl-target[data-body="venus"]']);
  await page.mouse.click(...at);
  await page.mouse.move(2, 2);
  await expect(pl.getByRole('group', { name: 'Steps so far' }).locator('button, b')).toHaveText(['Earth', 'Venus']);
  // Looked at again, the flight is as it was.
  await explore.click();
  await isFlight();
  await explore.click();
  const isExplored = async () => {
    await expect(legs).toHaveCount(1, { timeout: 60_000 });
    await expect(were).toHaveCount(1);
    await expect(sum).toContainText('Whole chain');
    await expect(use).toBeEnabled();
    await expect(offer).toBeVisible();
  };
  await pl.getByRole('button', { name: 'Find dates' }).click();
  await expect(status).toHaveAttribute('data-search', 'done', { timeout: 120_000 });
  await isExplored();
  const found = await stops(pl);
  expect(found.map((s) => s.split(' ')[0])).toEqual(['earth', 'venus']);

  // The flight again, and back, one Undo step each.
  await offer.click();
  await isFlight();
  expect(await stops(pl)).toEqual(flight);
  await undo.click();
  await isExplored();
  expect(await stops(pl)).toEqual(found);
  await undo.click();
  await isFlight();
  expect(await stops(pl)).toEqual(flight);
  await expect(undo).toBeDisabled();
  expect(await plan()).toBe(planned);
  expect(errors).toEqual([]);
});

test('exploring zoomed in: marks come apart, no drag is a step, a click takes what is under it, and what comes next is in view', async ({ page }) => {
  const { pl, errors } = await graph(page);
  const MAP = ['chainUi', 'where', 'map'];
  const where = pl.locator('.pl-where'), pic = where.locator('.pl-where-pic');
  const text = pl.locator('.pl-where-text .pl-room > :last-child');
  const trail = pl.getByRole('group', { name: 'Steps so far' }).locator('button, b');
  const [out, reset] = ['Zoom out', 'Reset zoom'].map((name) => where.getByRole('button', { name }));
  const view = async () => { const { x, y } = await mapView(page, MAP); return { x, y }; };
  const width = (w: number) => pl.evaluate((e, w) => { e.style.width = `${w}px`; }, w);
  type Mark = { key: string; at: [number, number]; seen: boolean; free: boolean };
  /** What a click can take next, and where the player is: where on the page, and whether that is in view, and not under a button. */
  const next = async (): Promise<Mark[]> => {
    await atRest(page, MAP);
    await measure(where, []);
    return pic.evaluate((e) => {
      const m = (window as any).sendit.planner.chainUi.where.map, f = m.frame(), b = e.getBoundingClientRect(), s = (v: number) => -1 / Math.sqrt(v);
      const { x: X, y: Y } = f.view, A = f.look.axes, inside = (v: number, [lo, hi]: number[]) => v >= lo && v <= hi;
      return m.layers.points.filter((p: any) => (p.under || (p.takes && p.shape !== 'badge')) && inside(p.orbit.rp, A.x) && inside(p.orbit.ra, A.y)).map((p: any) => {
        const [x, y] = [s(p.orbit.rp), s(p.orbit.ra)];
        const at = [b.left + f.l + ((x - X[0]) / (X[1] - X[0])) * (f.r - f.l), b.top + f.b - ((y - Y[0]) / (Y[1] - Y[0])) * (f.b - f.t)];
        const seen = inside(x, X) && inside(y, Y);
        return { key: p.key, at, seen, free: seen && e.contains(document.elementFromPoint(at[0], at[1])) };
      });
    });
  };
  const earths = async () => (await next()).filter((p) => p.key.startsWith('body:earth'));
  const apart = (all: Mark[]) => Math.min(...all.slice(1).map((p, i) => Math.hypot(p.at[0] - all[i].at[0], p.at[1] - all[i].at[1])));

  // To Jupiter, fast: the Earth is met again on many orbits there, close together on the map.
  await pl.getByRole('button', { name: 'Explore', exact: true }).click();
  await pl.getByRole('button', { name: /^Enlarge/ }).click();
  const [{ at: [jx, jy] }] = await measure(where, ['.pl-target[data-body="jupiter"]']);
  await page.mouse.click(jx - 200, jy - 30);
  await pl.getByRole('group', { name: 'Steps so far' }).getByRole('button', { name: 'Jupiter' }).click();
  await expect(trail).toHaveText(['Earth', 'Jupiter']);
  await page.mouse.move(2, 2);
  await page.screenshot({ path: `${SHOTS}/5c-explore-many-large.png` });
  await pl.getByRole('button', { name: /^Smaller/ }).click();
  const far = await earths();
  expect(far.length).toBeGreaterThan(5);
  await page.screenshot({ path: `${SHOTS}/5d-explore-many.png` });
  const mid = far[Math.floor(far.length / 2)].at.map(Math.round) as [number, number];
  await zoomAt(page, MAP, mid, 14);
  await page.mouse.move(2, 2);
  const near = await earths();
  await page.screenshot({ path: `${SHOTS}/5e-explore-many-zoomed.png` });
  console.log(`Earth's diamonds: ${far.length}, nearest two ${apart(far).toFixed(1)} px apart, zoomed ${apart(near).toFixed(1)}`);
  expect(apart(near)).toBeGreaterThan(4 * apart(far));

  // A box begun and ended on marks, and moving along from a mark, are no steps. Nor is the click that ends them.
  const closer = await view();
  const drag = async (from: [number, number], to: [number, number]) => {
    await page.mouse.move(...from);
    await page.mouse.down();
    await page.mouse.move(...to, { steps: 6 });
  };
  const free = near.filter((p) => p.free);
  expect(free.length).toBeGreaterThan(1);
  const [a, b] = [free[0].at, free[free.length - 1].at];
  await drag([a[0], a[1] + 60], b);
  await expect(where.locator('.pl-zoom-box')).toBeVisible();
  await page.mouse.up();
  await atRest(page, MAP);
  expect(await view()).not.toEqual(closer);
  await expect(trail).toHaveText(['Earth', 'Jupiter']);
  await out.click();
  await atRest(page, MAP);
  await page.keyboard.down('Shift');
  await drag(a, [a[0] + 25, a[1] + 10]);
  await page.mouse.up();
  await page.keyboard.up('Shift');
  await atRest(page, MAP);
  expect(await view()).not.toEqual(closer);
  await expect(trail).toHaveText(['Earth', 'Jupiter']);
  await out.click();
  await atRest(page, MAP);
  expect(await view()).toEqual(closer);
  await expect(trail).toHaveText(['Earth', 'Jupiter']);

  // Zoomed, a click takes the one of them that is under it.
  const way = (await earths()).filter((p) => p.free).pop()!;
  await page.mouse.move(...way.at);
  await expect(text).toContainText('Click to go to Earth');
  const orbit = /[\d.]+ × [\d.]+ AU/.exec((await text.textContent())!)![0];
  await page.mouse.click(...way.at);
  await page.mouse.move(2, 2);
  await expect(trail).toHaveText(['Earth', 'Jupiter', 'Earth']);
  // What comes next was not all in view: now it is.
  expect((await next()).filter((p) => !p.seen)).toEqual([]);
  // And no more of the map than that takes.
  expect((await mapView(page, MAP)).zoom[0]).toBeGreaterThan(2);
  await page.screenshot({ path: `${SHOTS}/5f-explore-next.png` });
  const taken = await page.evaluate(() => { const { rp, ra } = (window as any).sendit.planner.chainUi.explorer.tour.steps[1].orbit; return [rp, ra].map((v) => (v / 149597870700).toFixed(2)).join(' × '); });
  expect(`${taken} AU`).toBe(orbit);

  // When what comes next is in view, the map stays as it is. (Zoomed about the middle of what is there before and after a return.)
  await reset.click();
  await atRest(page, MAP);
  // (All of it is in view: there is nowhere to move it to, and that is no zoom.)
  const [{ at: whole }] = await measure(where, ['.pl-where-pic']);
  await page.keyboard.down('Shift');
  await drag(whole, [whole[0] + 25, whole[1] + 10]);
  await page.mouse.up();
  await page.keyboard.up('Shift');
  await expect(reset).toBeHidden();
  await width(1310);
  await trail.first().click();
  await page.mouse.click(...(await next()).find((p) => p.key === 'body:venus')!.at);
  await expect(trail).toHaveText(['Earth', 'Venus']);
  const back = async () => (await next()).find((p) => p.key === 'return:1:1')!.at;
  const before = await next();
  await page.mouse.click(...(await back()));
  await expect(trail).toHaveText(['Earth', 'Venus', '1:1 Venus']);
  const both = [...before, ...(await next())].map((p) => p.at);
  await pl.getByRole('button', { name: 'Step back' }).click();
  await zoomAt(page, MAP, [0, 1].map((k) => Math.round((Math.min(...both.map((p) => p[k])) + Math.max(...both.map((p) => p[k]))) / 2)) as [number, number], 2);
  const was = await view();
  await expect(reset).toBeVisible();
  await page.mouse.click(...(await back()));
  await expect(trail).toHaveText(['Earth', 'Venus', '1:1 Venus']);
  expect((await next()).every((p) => p.seen)).toBe(true);
  expect(await view()).toEqual(was);
  // Another planet to begin from, out of view: it comes into view.
  await pl.locator('select[title="Body to explore from"]').selectOption('jupiter');
  expect((await next()).filter((p) => !p.seen)).toEqual([]);

  // The buttons for it are clear of the others at any width, small and enlarged, and the planet to begin from can be read.
  await atRest(page, MAP);
  await zoomAt(page, MAP, (await next())[0].at.map(Math.round) as [number, number], 4);
  await expect(reset).toBeVisible();
  for (const large of [false, true]) {
    if (large) await pl.getByRole('button', { name: /^Enlarge/ }).click();
    const wrong = await pl.evaluate((root) => {
      const out: string[] = [];
      const style = document.head.appendChild(document.createElement('style'));
      for (const font of ['letter-spacing: 0', 'letter-spacing: 0.7px', 'font-family: Verdana, "DejaVu Sans"']) for (const w of [340, 400, 460, 720, 984, 1310, 1387]) {
        style.textContent = `.planner .pl-where :not(svg, svg *) { ${font} !important; }`;
        root.style.width = `${w}px`;
        const shown = (q: string) => [...root.querySelectorAll<HTMLElement>(q)].filter((e) => e.getClientRects().length).map((e) => ({ name: e.className || e.textContent!, r: e.getBoundingClientRect() }));
        const zoom = shown('.pl-where .pl-plot-zoom > *'), all = [...zoom, ...shown('.pl-where-head > :not(.pl-plot-zoom), .pl-explore-foot > *, .pl-view-tabs button, .pl-where-pic')], head = root.querySelector('.pl-where > .pl-where-head')!.getBoundingClientRect();
        if (zoom.length < 1) out.push(`${w} ${font}: no zoom buttons`);
        zoom.forEach(({ name, r }, i) => {
          if (r.left < head.left || r.right > head.right || r.top < head.top || r.bottom > head.bottom) out.push(`${w} ${font}: ${name} leaves its row`);
          for (const o of all.slice(i + 1)) if (Math.min(r.right, o.r.right) - Math.max(r.left, o.r.left) > 0.5 && Math.min(r.bottom, o.r.bottom) - Math.max(r.top, o.r.top) > 0.5) out.push(`${w} ${font}: ${name} is on ${o.name}`);
        });
      }
      style.remove();
      root.style.width = '1310px';
      return out;
    });
    expect(wrong).toEqual([]);
  }
  await pl.getByRole('button', { name: /^Smaller/ }).click();
  await pl.evaluate((e) => Object.assign(e.style, { width: '984px', height: '620px' }));
  await expect.poll(() => pic.evaluate((e) => (e as HTMLElement).offsetWidth)).toBeLessThan(240);
  const readable = (title: string) => expect.poll(() => pl.locator(`select[title="${title}"]`).evaluate((e: HTMLSelectElement) => {
    const c = document.createElement('canvas').getContext('2d')!, s = getComputedStyle(e);
    c.font = `${s.fontWeight} ${s.fontSize} ${s.fontFamily}`;
    const room = e.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight);
    return [...e.options].map((o) => o.text).filter((t) => c.measureText(t).width > room + 0.5);
  })).toEqual([]);
  await readable('Body to explore from');
  await pl.getByRole('button', { name: 'Explore', exact: true }).click();
  await readable('Pass to look at');
  // The map is as large either way, enlarged in a narrow window too.
  await pl.evaluate((e) => Object.assign(e.style, { width: '460px', height: '740px' }));
  await pl.getByRole('button', { name: /^Enlarge/ }).click();
  await measure(where, []);
  const plain = await pic.boundingBox();
  await pl.getByRole('button', { name: 'Explore', exact: true }).click();
  await measure(where, []);
  expect(await pic.boundingBox()).toEqual(plain);
  expect(errors).toEqual([]);
});

test('exploring for longer than there are planet positions: the map says so at once, and Find dates when nothing can fit', async ({ page }) => {
  const { pl, errors } = await graph(page);
  const text = pl.locator('.pl-where-text .pl-room > :last-child');
  const status = pl.locator('.pl-chain-status');
  const trail = pl.getByRole('group', { name: 'Steps so far' }).locator('button, b');
  /** Have the positions end so many years after the mission starts, and say which date that is. */
  const endAfter = (years: number) => page.evaluate((y) => {
    const { sendit } = window as any, ui = sendit.planner.chainUi;
    ui.range = { ...ui.range, to: ui.host.plan().epoch + y * 365.25 * 86400 };
    return ui.view.date(ui.range.to) as string;
  }, years);
  const far = await endAfter(30);
  await pl.getByRole('button', { name: 'Explore', exact: true }).click();
  await pl.getByRole('button', { name: /^Enlarge/ }).click();
  const names = ['Earth'];
  for (const name of ['Jupiter', 'Saturn', 'Uranus', 'Neptune']) {
    const [{ at }] = await measure(pl.locator('.pl-where'), [`.pl-target[data-body="${name.toLowerCase()}"]`]);
    await page.mouse.move(...at);
    await expect(text).toContainText(name);
    await page.mouse.click(...at);
    await page.mouse.move(2, 2);
    await expect(trail).toHaveText([...names, name]);
    names.push(name);
    // To Saturn there is time.
    if (name === 'Saturn') await expect(text).not.toContainText('positions end');
  }
  await expect(text).toContainText(`Planet positions end ${far}`);
  await expect(text).toContainText(/This ends \d{4}-\d\d-\d\d: only faster ways fit/);
  await page.screenshot({ path: `${SHOTS}/5g-explore-long.png` });
  await pl.getByRole('button', { name: /^Smaller/ }).click();
  const cut = await text.evaluate((e) => e.scrollWidth - e.clientWidth);
  expect(cut).toBeLessThanOrEqual(0);
  await page.screenshot({ path: `${SHOTS}/5h-explore-long-small.png` });

  // Not even the fastest fit: no search, and no advice that would not help.
  const near = await endAfter(4);
  await pl.getByRole('button', { name: 'Find dates' }).click();
  await expect(status).toHaveAttribute('data-search', 'none');
  await expect(status).toContainText(/As explored it takes [\d.]+ years, and even the fastest flights/);
  await expect(status).toContainText(`planet positions do, on ${near}`);
  await expect(text).toContainText('go back a step, or leave earlier');
  await expect(text).not.toContainText('wider');
  await expect(trail).toHaveText(names);
  expect(errors).toEqual([]);
});
