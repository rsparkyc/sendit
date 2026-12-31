/** Exploring on the Tisserand Graph of the Flyby chain tab: a tour made up by clicking, with no destination, then dates for it. */
import { expect, test, type Locator, type Page } from './test';
import { measure } from './orbit-map';
import { toolButton } from './windows';

const SHOTS = 'test-results/planner';
test.skip(({ browserName }) => browserName === 'firefox', 'Firefox: the planner flows run in Chromium and WebKit');
test.describe.configure({ lock: 'planner' });

const stops = (pl: Locator) => pl.locator('.pl-stop').evaluateAll((rows) => rows.map((r) => [r.querySelector('select')!.value, r.querySelector<HTMLInputElement>('.ui-time input')!.value].join(' ')));

/** The Flyby chain tab on its Tisserand Graph, with room; the errors the page had. */
async function graph(page: Page): Promise<{ pl: Locator; errors: string[] }> {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.setViewportSize({ width: 1440, height: 950 });
  await page.goto('http://localhost:4173/');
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
