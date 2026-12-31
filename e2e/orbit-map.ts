/** The map of orbits (pass-map.ts OrbitMap, `.pl-where`: the Tisserand Graph and the tour of moons) as the specs measure it. */
import { expect, type Locator } from './test';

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
 * and that is a frame after what changed it. When a search ends its progress bar goes and the map gets 12 px higher: a dot found before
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

/**
 * Notes, in every frame, where the enlarged map's tab (`main`) is scrolled to and how high the map is, until `noted` is asked for:
 * all that was seen, each once. `bar`: the bar of a search that takes a while was seen; `off`: how far it was from the tab's end, over which it lies.
 */
export function noteScroll(main: Locator): Promise<void> {
  return main.evaluate((e) => {
    const seen = (window as any).scrollSeen = { tops: new Set<number>(), maps: new Set<number>(), off: new Set<number>(), bar: false };
    const strip = e.querySelector<HTMLElement>(':scope > .pl-strip')!, bars = [...document.querySelectorAll<HTMLElement>('.pl-progress')];
    const look = () => {
      if ((window as any).scrollSeen !== seen) return;
      seen.tops.add(e.scrollTop);
      seen.maps.add(strip.offsetHeight);
      for (const b of bars) if (b.offsetHeight > 0) {
        seen.bar = true;
        const [p, q] = [b.getBoundingClientRect(), e.getBoundingClientRect()];
        seen.off.add(Math.round(Math.max(Math.abs(p.bottom - q.bottom), Math.abs(p.left - q.left), Math.abs(p.right - q.right))));
      }
      requestAnimationFrame(look);
    };
    look();
  });
}

export function noted(main: Locator): Promise<{ tops: number[]; maps: number[]; off: number[]; bar: boolean }> {
  return main.evaluate(() => {
    const { tops, maps, off, bar } = (window as any).scrollSeen;
    (window as any).scrollSeen = null;
    return { tops: [...tops], maps: [...maps], off: [...off], bar };
  });
}
