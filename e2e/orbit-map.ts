/** The map of orbits (pass-map.ts OrbitMap, `.pl-where`: the Tisserand Graph and the tour of moons) as the specs measure it. */
import { expect, type Locator, type Page } from './test';

export interface Spot {
  /** Its box, px of the page. */
  left: number; top: number; width: number; height: number;
  /** Its middle in whole pixels, as a mouse is: WebKit on Linux cuts 56.999998 down to 56, and another dot can be 0.8 px away. */
  at: [number, number];
  data: Record<string, string | undefined>;
}

/**
 * Where these are, once the picture stays as it is for three frames: the first that matches each of `parts`, or with `last` the last.
 *
 * All of it in one go in the page, never found first and measured then: the map draws all its marks anew whenever its size changes,
 * and that is a frame after what changed it (a window made larger, or words of the footer that take another line): a dot found before
 * that frame was no longer in the page when it was measured, on a slow runner. The wait is for frames, however long each one takes.
 */
export const measure = (where: Locator, parts: string[], last = false): Promise<Spot[]> => where.evaluate(async (root, { parts, last }) => {
  const frame = () => new Promise((r) => requestAnimationFrame(r));
  const look = () => {
    const r = root.querySelector('.pl-where-pic')!.getBoundingClientRect(), svg = root.querySelector('svg.pl-overlay');
    return [r.left, r.top, r.width, r.height, svg?.getAttribute('width'), svg?.getAttribute('height'), svg?.querySelectorAll('*').length].join();
  };
  for (let was = look(), same = 0; same < 3;) {
    await frame();
    const now = look();
    same = now === was ? same + 1 : 0;
    was = now;
  }
  return parts.map((q) => {
    const all = root.querySelectorAll<HTMLElement | SVGElement>(q), e = all[last ? all.length - 1 : 0];
    if (!e) throw new Error(`not on the map: ${q}`);
    const { left, top, width, height } = e.getBoundingClientRect();
    return { left, top, width, height, at: [Math.round(left + width / 2), Math.round(top + height / 2)] as [number, number], data: { ...e.dataset } };
  });
}, { parts, last });

/**
 * Each of `texts` as what the map says while it waits (`wait`), in the readout's place: what its words lie over, or what moves as they
 * come. Empty: nothing. `get` is the OrbitMap, by its names from `sendit.planner` on.
 */
export async function noteTrouble(where: Locator, get: string[], texts: string[]): Promise<string[]> {
  await measure(where, []);
  // (All in one go, so that nothing else the app does comes between.)
  return where.evaluate((root, { get, texts }) => {
    const map = get.reduce((o, k) => o[k], (window as any).sendit.planner);
    const out: string[] = [];
    const parts = [...root.querySelectorAll<HTMLElement>('.pl-where-head > *, .pl-where-pic, .pl-where-text, .pl-where-leg > *')];
    const places = () => parts.map((e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].join(); }).join(' ');
    const was = places(), r = document.createRange();
    for (const text of texts) {
      map.wait(text);
      const note = root.querySelector<HTMLElement>('.pl-map-note')!, all = root.getBoundingClientRect();
      r.selectNodeContents(note);
      const n = r.getBoundingClientRect();
      if (n.height < 5 || note.textContent !== text) out.push(`not shown: ${text}`);
      if (n.left < all.left || n.right > all.right || n.bottom > all.bottom) out.push(`leaves the map: ${text}`);
      for (const e of parts) {
        const b = e.getBoundingClientRect();
        const over = Math.min(b.right, n.right) - Math.max(b.left, n.left) > 0.5 && Math.min(b.bottom, n.bottom) - Math.max(b.top, n.top) > 0.5;
        if (over && getComputedStyle(e).visibility !== 'hidden') out.push(`over ${e.className || e.title || e.textContent}: ${text}`);
      }
      if (places() !== was) out.push(`moves what is around it: ${text}`);
    }
    map.wait('');
    if (places() !== was) out.push('does not go back');
    return out;
  }, { get, texts });
}

/** A real wheel, with the pointer over the middle of `main`, which scrolls. Until it stays where it glides to. */
export async function wheelOver(main: Locator, dy: number): Promise<void> {
  const b = (await main.boundingBox())!, was = await main.evaluate((e) => e.scrollTop);
  await main.page().mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await main.page().mouse.wheel(0, dy);
  await expect.poll(() => main.evaluate((e) => e.scrollTop)).not.toBe(was);
  await main.evaluate((e) => new Promise<void>((done) => {
    let [last, still] = [e.scrollTop, 0];
    const look = () => { still = e.scrollTop === last ? still + 1 : 0; last = e.scrollTop; if (still > 5) done(); else requestAnimationFrame(look); };
    requestAnimationFrame(look);
  }));
}

/** What scrolls by itself within `main`. */
export const scrollersIn = (main: Locator): Promise<string[]> => main.evaluate((e) => [...e.querySelectorAll('*')].filter((c) => !c.closest('select, svg') && /auto|scroll/.test(getComputedStyle(c).overflowY) && c.scrollHeight > c.clientHeight + 1).map((c) => String(c.className)));

/** The wheel with Ctrl held, at a place of the page, until the map has come to rest (`path`: from the planner to the OrbitMap). */
export async function zoomAt(page: Page, path: string[], at: readonly [number, number], turns: number): Promise<void> {
  await page.mouse.move(...at);
  await page.keyboard.down('Control');
  for (let i = 0; i < Math.abs(turns); i++) await page.mouse.wheel(0, turns > 0 ? -100 : 100);
  await page.keyboard.up('Control');
  await atRest(page, path);
}

export const atRest = (page: Page, path: string[]) => page.waitForFunction((path) => {
  const m = path.reduce((o: any, k) => o[k], (window as any).sendit.planner);
  return !m.axes.gliding && !m.axes.gesture && m.zoomedTo === m.axes.view;
}, path);

/** What the map shows, as orbits: closest and farthest at its corners; and how many times it is zoomed across and up. */
export const mapView = (page: Page, path: string[]) => page.evaluate((path) => {
  const m = path.reduce((o: any, k) => o[k], (window as any).sendit.planner), f = m.frame();
  const { x: X, y: Y } = f.look.axes, s = (v: number) => -1 / Math.sqrt(v), { x, y } = f.view;
  return { x: [...x] as number[], y: [...y] as number[], zoom: [(s(X[1]) - s(X[0])) / (x[1] - x[0]), (s(Y[1]) - s(Y[0])) / (y[1] - y[0])], area: { l: f.l, t: f.t, r: f.r, b: f.b } };
}, path);

/**
 * The map's zoom buttons, and where the picture and what is in the row over it are. `wrong`: a button that is over the picture, meets
 * another control or leaves the row, or cannot be pressed while there is something to take back.
 */
export function zoomButtons(where: Locator): Promise<{ shown: number; places: number[][]; wrong: string[] }> {
  return where.evaluate((root) => {
    const box = (e: Element) => e.getBoundingClientRect();
    const meet = (a: DOMRect, b: DOMRect) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5;
    const head = root.querySelector('.pl-where-head')!, pic = root.querySelector('.pl-where-pic')!, wrong: string[] = [];
    const all = [...root.querySelectorAll<HTMLElement>('.pl-plot-zoom button')], rest = [...head.children].filter((e) => !e.matches('.pl-plot-zoom'));
    const on = all.filter((b) => b.offsetWidth > 0);
    if (all.length !== 2) wrong.push(`${all.length} buttons`);
    if (box(root.querySelector('.pl-plot-zoom')!).width < 40) wrong.push('no room is kept');
    for (const b of on) {
      const r = box(b), name = b.ariaLabel;
      if (r.width < 15 || r.height < 15) wrong.push(`${name} has no room`);
      if (meet(r, box(pic))) wrong.push(`${name} is over the picture`);
      if (r.right > box(root).right + 0.5 || r.left < box(root).left - 0.5) wrong.push(`${name} leaves the map`);
      for (const e of rest) if (meet(r, box(e))) wrong.push(`${name} meets ${e.textContent}`);
      if (document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2) !== b) wrong.push(`${name} is covered`);
    }
    return { shown: on.length, places: [pic, head, ...rest].map((e) => { const r = box(e); return [r.left, r.top, r.width, r.height]; }), wrong };
  });
}

/**
 * Notes, in every frame, where the enlarged map's tab (`main`) is scrolled to and how high the map and the tab are, until `noted` is asked for:
 * all that was seen, each once. `bar`: the bar of a search that takes a while was seen; `over`: how far it lay over the tab (it is in the footer).
 */
export function noteScroll(main: Locator): Promise<void> {
  return main.evaluate((e) => {
    const seen = (window as any).scrollSeen = { tops: new Set<number>(), maps: new Set<number>(), tabs: new Set<number>(), over: new Set<number>(), bar: false };
    const strip = e.querySelector<HTMLElement>(':scope > .pl-strip')!, bars = [...document.querySelectorAll<HTMLElement>('.pl-progress')];
    const look = () => {
      if ((window as any).scrollSeen !== seen) return;
      seen.tops.add(e.scrollTop);
      seen.maps.add(strip.offsetHeight);
      seen.tabs.add(e.offsetHeight);
      for (const b of bars) if (b.offsetHeight > 0) {
        seen.bar = true;
        seen.over.add(Math.max(0, Math.round(e.getBoundingClientRect().bottom - b.getBoundingClientRect().top)));
      }
      requestAnimationFrame(look);
    };
    look();
  });
}

export function noted(main: Locator): Promise<{ tops: number[]; maps: number[]; tabs: number[]; over: number[]; bar: boolean }> {
  return main.evaluate(() => {
    const { tops, maps, tabs, over, bar } = (window as any).scrollSeen;
    (window as any).scrollSeen = null;
    return { tops: [...tops], maps: [...maps], tabs: [...tabs], over: [...over], bar };
  });
}
