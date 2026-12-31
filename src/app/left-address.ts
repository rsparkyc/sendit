/**
 * The address a page was left at (#426).
 *
 * The address bar holds the flight (share.ts) and comes before the save when a page opens, but it is written a moment
 * after a change, and only now and then while the clock runs. Writing it once more as the page is left is too late: the
 * browser keeps the address it had (Chromium ignores the write). A reload then opened the flight as it was before the last
 * change (a burn half fired was back at its ignition). So a page left with its address behind notes that address and the
 * one it should have in the tab's own storage, and the page a reload (or going back) opens at the old one moves on to the new.
 *
 * Which address is the old one depends on the way back. A reload opens the address the page had when the reload started
 * (`beforeunload`), whatever is written while the server is answering: a second or more of a running clock. Going back
 * opens the last one written (at `pagehide`). So both are noted. The one at `beforeunload` needs no expiry, however slow
 * the server: if nothing comes of that navigation, the next one replaces it, and until then it is only an address this
 * page has had.
 *
 * Any other way to an address, such as a link pasted or followed, opens exactly what the link says.
 */
export const LEFT_KEY = 'sendit.left';

type Kept = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** The page is left: it may be opened again at any address of `from`, and should be at `to`. */
export function noteLeft(store: Kept, from: readonly string[], to: string): void {
  const behind = from.filter((a) => a !== to);
  if (behind.length === 0) store.removeItem(LEFT_KEY);
  else store.setItem(LEFT_KEY, JSON.stringify([...behind, to]));
}

/** The hash to open for a page loaded at `hash` by a navigation of `type` (PerformanceNavigationTiming). The note is used once. */
export function takeLeft(store: Kept, hash: string, type: string | undefined): string {
  const text = store.getItem(LEFT_KEY);
  store.removeItem(LEFT_KEY);
  if (!text || (type !== 'reload' && type !== 'back_forward')) return hash;
  try {
    const v: unknown = JSON.parse(text);
    if (!Array.isArray(v)) return hash;
    const to: unknown = v.pop();
    return typeof to === 'string' && v.includes(hash) ? to : hash;
  } catch {
    return hash;
  }
}
