/** What a map of orbits says while it waits (pass-map.ts OrbitMap `wait`): it stands in the readout's place. */
import type { Locator } from './test';

/**
 * Each of `texts` on the map: what its words lie over, or what moves as they come. Empty: nothing. `get` is the OrbitMap, by its
 * names from `sendit.planner` on. (All in one go, so that nothing else the app does comes between.)
 */
export const noteTrouble = (where: Locator, get: string[], texts: string[]): Promise<string[]> => where.evaluate((root, { get, texts }) => {
  const map = get.reduce((o, k) => o[k], (window as any).sendit.planner);
  const out: string[] = [];
  const parts = [...root.querySelectorAll<HTMLElement>('.pl-where-head > *, .pl-where-pic, .pl-where-text, .pl-where-leg > *')];
  const places = () => parts.map((e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].join(); });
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
    if (places().join(' ') !== was.join(' ')) out.push(`moves what is around it: ${text}`);
  }
  map.wait('');
  if (places().join(' ') !== was.join(' ')) out.push('does not go back');
  return out;
}, { get, texts });
