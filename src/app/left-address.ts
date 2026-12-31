/**
 * The address a page was left at (#426).
 *
 * The address bar holds the flight (share.ts) and comes before the save when a page opens, but it is written a moment
 * after a change, and only now and then while the clock runs. The page writes it once more as it is left, and that is too
 * late for a reload: the browser has already taken the address it will load. The page then opened the flight as it was
 * before the last change (a burn half fired was back at its ignition). So a page that changes its address while it is
 * left notes both in the tab's own storage, and the page a reload (or going back) opens at the old one moves on to the new.
 *
 * Any other way to an address, such as a link pasted or followed, opens exactly what the link says.
 */
export const LEFT_KEY = 'sendit.left';

type Kept = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** The page is left: it was at hash `from` and has now written `to`. */
export function noteLeft(store: Kept, from: string, to: string): void {
  if (from === to) store.removeItem(LEFT_KEY);
  else store.setItem(LEFT_KEY, JSON.stringify([from, to]));
}

/** The hash to open for a page loaded at `hash` by a navigation of `type` (PerformanceNavigationTiming). The note is used once. */
export function takeLeft(store: Kept, hash: string, type: string | undefined): string {
  const text = store.getItem(LEFT_KEY);
  store.removeItem(LEFT_KEY);
  if (!text || (type !== 'reload' && type !== 'back_forward')) return hash;
  try {
    const v: unknown = JSON.parse(text);
    return Array.isArray(v) && v[0] === hash && typeof v[1] === 'string' ? v[1] : hash;
  } catch {
    return hash;
  }
}
