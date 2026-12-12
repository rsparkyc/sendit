/**
 * Whether the page is being left (a navigation or reload has started).
 *
 * A browser cancels the page's loads when a navigation starts, before `pagehide`: in WebKit the order is
 * `beforeunload`, then every fetch in flight (the page's and its workers') rejects with "Load failed", then
 * `pagehide`. Those rejections are not failures of the game: without this flag a worker whose checkpoint
 * fetch was cut off reported "the physics engine (Rust core) did not load" (console, banner and a
 * core-report to the server) from a page the player had already left, and a texture whose download finished
 * in that moment started decoding in a document that can no longer load anything (#104).
 *
 * So the flag is set at `beforeunload`, the first sign of leaving. A navigation may still not happen (a
 * download link, a canceled prompt), and then nothing else is fired: the flag clears itself STAY_MS later.
 * `pagehide` sets it for good; `pageshow` (a page restored from the back/forward cache) clears it. What is
 * done while it is set must therefore be undoable: skip a report, abort a fetch that is asked for again.
 */
export const STAY_MS = 10_000;

let leaving = false;
let stay: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

export function pageLeaving(): boolean {
  return leaving;
}

/** Call `fn` each time the page starts being left. */
export function onPageLeaving(fn: () => void): void {
  listeners.add(fn);
}

function set(on: boolean, forGood: boolean): void {
  if (stay !== null) clearTimeout(stay);
  stay = on && !forGood ? setTimeout(() => set(false, false), STAY_MS) : null;
  if (on === leaving) return;
  leaving = on;
  if (on) for (const fn of listeners) fn();
}

/** The page's lifecycle events, by name (`window` calls this; tests call it directly). */
export function pageLifecycle(event: 'beforeunload' | 'pagehide' | 'pageshow'): void {
  if (event === 'pageshow') set(false, false);
  else set(true, event === 'pagehide');
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  for (const name of ['beforeunload', 'pagehide', 'pageshow'] as const) window.addEventListener(name, () => pageLifecycle(name));
}
