/** Full-screen platform detection and when the Add to Home Screen hint shows (#79). */
import { describe, expect, it } from 'vitest';
import { isIOS, isIOSSafari, shouldShowInstallHint, type PlatformInfo } from './fullscreen';
import { matchBinding } from './shortcuts';

const UA = {
  iphoneSafari: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
  iphoneChrome: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/126.0.6478.54 Mobile/15E148 Safari/604.1',
  iphoneFirefox: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/127.0 Mobile/15E148 Safari/605.1.15',
  iphoneFacebook: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/470.0]',
  ipadDesktop: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
  macSafari: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
  android: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
  desktopChrome: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
};
const p = (userAgent: string, o: Partial<PlatformInfo> = {}): PlatformInfo => ({
  userAgent, platform: /iPhone/.test(userAgent) ? 'iPhone' : /Macintosh/.test(userAgent) ? 'MacIntel' : 'Linux', maxTouchPoints: /iPhone|Android/.test(userAgent) ? 5 : 0, standalone: false, ...o,
});

describe('platform detection', () => {
  it('iOS: iPhone UAs and iPadOS reporting a Mac UA with touch', () => {
    expect(isIOS(p(UA.iphoneSafari))).toBe(true);
    expect(isIOS(p(UA.iphoneChrome))).toBe(true);
    expect(isIOS(p(UA.ipadDesktop, { maxTouchPoints: 5 }))).toBe(true);
    expect(isIOS(p(UA.macSafari))).toBe(false);
    expect(isIOS(p(UA.android))).toBe(false);
    expect(isIOS(p(UA.desktopChrome))).toBe(false);
  });
  it('iOS Safari only: not Chrome, Firefox or in-app browsers on iOS', () => {
    expect(isIOSSafari(p(UA.iphoneSafari))).toBe(true);
    expect(isIOSSafari(p(UA.ipadDesktop, { maxTouchPoints: 5 }))).toBe(true);
    expect(isIOSSafari(p(UA.iphoneChrome))).toBe(false);
    expect(isIOSSafari(p(UA.iphoneFirefox))).toBe(false);
    expect(isIOSSafari(p(UA.iphoneFacebook))).toBe(false);
    expect(isIOSSafari(p(UA.macSafari))).toBe(false);
  });
});

describe('Add to Home Screen hint', () => {
  it('shows on iPhone Safari without the Fullscreen API, once', () => {
    expect(shouldShowInstallHint(p(UA.iphoneSafari), false, null)).toBe(true);
    expect(shouldShowInstallHint(p(UA.iphoneSafari), false, '1')).toBe(false); // seen before
  });
  it('not when installed, when full screen works, or anywhere but iOS Safari', () => {
    expect(shouldShowInstallHint(p(UA.iphoneSafari, { standalone: true }), false, null)).toBe(false);
    expect(shouldShowInstallHint(p(UA.ipadDesktop, { maxTouchPoints: 5 }), true, null)).toBe(false); // iPad has the API
    expect(shouldShowInstallHint(p(UA.iphoneChrome), false, null)).toBe(false);
    expect(shouldShowInstallHint(p(UA.android), true, null)).toBe(false);
    expect(shouldShowInstallHint(p(UA.desktopChrome), true, null)).toBe(false);
    expect(shouldShowInstallHint(p(UA.macSafari), true, null)).toBe(false);
  });
});

describe('F key', () => {
  const f = { code: 'KeyF', key: 'f', shiftKey: false, altKey: false, ctrlKey: false, metaKey: false };
  it('F toggles full screen; Ctrl / ⌘+F stays the browser find', () => {
    expect(matchBinding(f, { node: false, picked: false })?.id).toBe('fullscreen');
    expect(matchBinding(f, { node: true, picked: false })?.id).toBe('fullscreen');
    expect(matchBinding({ ...f, metaKey: true }, { node: false, picked: false })).toBeNull();
    expect(matchBinding({ ...f, ctrlKey: true }, { node: false, picked: false })).toBeNull();
  });
});
