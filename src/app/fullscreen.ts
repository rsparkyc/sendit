/**
 * Full-screen mode (#79). Where the Fullscreen API exists (desktop browsers, Android Chrome) a topbar button
 * and the F key put the whole page full screen; the button follows `fullscreenchange`, since Esc or the
 * system can leave full screen on their own. iPhone Safari has no element full screen: the button is
 * hidden there, and a one-time dismissible hint suggests Add to Home Screen instead (the web app manifest
 * and apple-mobile-web-app-capable make the installed app open without browser UI).
 */
import { el } from './dom';

// ---------------------------------------------------------------------------
// Detection (pure: unit-tested in fullscreen.test.ts)

export interface PlatformInfo {
  userAgent: string;
  /** navigator.platform ('MacIntel' on iPadOS 13+, which reports a desktop UA). */
  platform: string;
  maxTouchPoints: number;
  /** Launched from the home screen: navigator.standalone or display-mode fullscreen / standalone. */
  standalone: boolean;
}

export function isIOS(p: PlatformInfo): boolean {
  if (/iPhone|iPad|iPod/.test(p.userAgent)) return true;
  return p.platform === 'MacIntel' && p.maxTouchPoints > 1; // iPadOS asking for the desktop site
}

/** Safari itself, not Chrome / Firefox / Edge / in-app browsers on iOS (only Safari can Add to Home Screen as a web app, pre-iOS 16.4). */
export function isIOSSafari(p: PlatformInfo): boolean {
  if (!isIOS(p)) return false;
  if (/CriOS|FxiOS|EdgiOS|OPiOS|OPT\/|YaBrowser|DuckDuckGo|GSA\/|FBAN|FBAV|Instagram|Line\//.test(p.userAgent)) return false;
  return /Safari\//.test(p.userAgent) || p.platform === 'MacIntel';
}

export const HINT_KEY = 'sendit.a2hsHint';

/** The Add to Home Screen hint: iOS Safari, not already installed, no element full screen, and never shown before. */
export function shouldShowInstallHint(p: PlatformInfo, fullscreenSupported: boolean, seen: string | null): boolean {
  return !fullscreenSupported && !p.standalone && seen === null && isIOSSafari(p);
}

// ---------------------------------------------------------------------------
// Fullscreen API with the webkit-prefixed fallback (Safari on iPad before 16.4)

type WkDoc = Document & {
  webkitFullscreenEnabled?: boolean;
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
};
type WkEl = HTMLElement & { webkitRequestFullscreen?: () => Promise<void> | void };

export function fullscreenSupported(doc: Document = document): boolean {
  const d = doc as WkDoc;
  const root = doc.documentElement as WkEl;
  return (d.fullscreenEnabled === true && typeof root.requestFullscreen === 'function') ||
    (d.webkitFullscreenEnabled === true && typeof root.webkitRequestFullscreen === 'function');
}

export function isFullscreen(doc: Document = document): boolean {
  const d = doc as WkDoc;
  return !!(d.fullscreenElement ?? d.webkitFullscreenElement);
}

async function enter(doc: Document): Promise<void> {
  const root = doc.documentElement as WkEl;
  if (typeof root.requestFullscreen === 'function') await root.requestFullscreen({ navigationUI: 'hide' });
  else await root.webkitRequestFullscreen?.();
  // Not used: navigator.keyboard.lock() (locking Esc would turn "Esc leaves full screen" into a long press,
  // and no other key the app uses is taken by the browser) and screen.orientation.lock() (the app works in
  // both orientations; forcing one would only get in the way).
}

async function exit(doc: Document): Promise<void> {
  const d = doc as WkDoc;
  if (typeof d.exitFullscreen === 'function') await d.exitFullscreen();
  else await d.webkitExitFullscreen?.();
}

export async function toggleFullscreen(doc: Document = document): Promise<void> {
  try {
    if (isFullscreen(doc)) await exit(doc);
    else await enter(doc);
  } catch {
    // Refused (no user gesture, policy, iframe without allowfullscreen): the button just stays as it was.
  }
}

// ---------------------------------------------------------------------------
// UI

const ICON_ENTER = '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>';
const ICON_EXIT = '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M6 2v4H2M14 6h-4V2M10 14v-4h4M2 10h4v4" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>';

/** The topbar button, or null where the API is missing (iPhone). Kept in step with `fullscreenchange`. */
export function createFullscreenButton(doc: Document = document): HTMLButtonElement | null {
  if (!fullscreenSupported(doc)) return null;
  const b = el('button', { className: 'btn tb-btn tb-fullscreen', type: 'button' }) as HTMLButtonElement;
  b.id = 'fullscreen-toggle';
  const sync = (): void => {
    const on = isFullscreen(doc);
    b.innerHTML = on ? ICON_EXIT : ICON_ENTER;
    b.setAttribute('aria-pressed', String(on));
    b.setAttribute('aria-label', on ? 'Exit full screen' : 'Full screen');
    b.title = on ? 'Exit full screen (F or Esc)' : 'Full screen (F)';
    doc.documentElement.classList.toggle('is-fullscreen', on);
  };
  b.onclick = () => { void toggleFullscreen(doc); };
  doc.addEventListener('fullscreenchange', sync);
  doc.addEventListener('webkitfullscreenchange', sync);
  sync();
  return b;
}

export function platformInfo(): PlatformInfo {
  const nav = navigator as Navigator & { standalone?: boolean };
  const mm = (q: string): boolean => typeof matchMedia === 'function' && matchMedia(q).matches;
  return {
    userAgent: nav.userAgent,
    platform: nav.platform ?? '',
    maxTouchPoints: nav.maxTouchPoints ?? 0,
    standalone: nav.standalone === true || mm('(display-mode: standalone)') || mm('(display-mode: fullscreen)'),
  };
}

function readSeen(): string | null {
  try { return localStorage.getItem(HINT_KEY); } catch { return '1'; } // no storage: don't nag every visit
}

/**
 * Shows the Add to Home Screen hint once on iOS Safari; it is marked seen as soon as it appears. It sits just
 * under the topbar (over the map, clear of the bottom sheet's tabs) and goes on the first touch anywhere else.
 */
export function maybeShowInstallHint(root: HTMLElement, below?: HTMLElement, p: PlatformInfo = platformInfo(), doc: Document = document): HTMLElement | null {
  if (!shouldShowInstallHint(p, fullscreenSupported(doc), readSeen())) return null;
  try { localStorage.setItem(HINT_KEY, '1'); } catch { /* ignore */ }
  const close = el('button', { className: 'btn a2hs-close', type: 'button', textContent: '×', ariaLabel: 'Dismiss' });
  const hint = el('div', { className: 'a2hs-hint', role: 'note' },
    el('span', { textContent: 'For full screen, tap Share, then Add to Home Screen.' }), close);
  hint.id = 'a2hs-hint';
  const place = (): void => { if (below) hint.style.top = `${Math.round(below.getBoundingClientRect().bottom + 8)}px`; };
  const ro = below && typeof ResizeObserver === 'function' ? new ResizeObserver(place) : null;
  const outside = (e: Event): void => { if (!hint.contains(e.target as Node)) remove(); };
  const remove = (): void => { hint.remove(); ro?.disconnect(); doc.removeEventListener('pointerdown', outside, true); };
  close.onclick = remove;
  doc.addEventListener('pointerdown', outside, true);
  root.append(hint);
  place();
  if (below) ro?.observe(below);
  return hint;
}
