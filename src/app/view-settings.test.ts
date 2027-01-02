import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadViewSettings, orbitsAnimated, saveViewSettings } from './view-settings';

describe('view settings', () => {
  beforeEach(() => {
    const kept = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('is on by default, off under reduced motion', () => {
    const s = loadViewSettings();
    expect(orbitsAnimated(s, false)).toBe(true);
    expect(orbitsAnimated(s, true)).toBe(false);
  });

  it('"no choice made" survives saving another setting', () => {
    const s = loadViewSettings();
    s.showAxis = true;
    saveViewSettings(s);
    const again = loadViewSettings();
    expect(again.showAxis).toBe(true);
    expect(orbitsAnimated(again, true)).toBe(false);
    expect(orbitsAnimated(again, false)).toBe(true);
  });

  it('an explicit choice wins over reduced motion, and settings saved before it existed have none', () => {
    for (const choice of ['on', 'off'] as const) {
      saveViewSettings({ ...loadViewSettings(), animateOrbits: choice });
      for (const reduced of [true, false]) expect(orbitsAnimated(loadViewSettings(), reduced)).toBe(choice === 'on');
    }
    localStorage.setItem('sendit.view.v1', '{"showAxis":true}');
    expect(loadViewSettings().animateOrbits).toBe('auto');
    localStorage.setItem('sendit.view.v1', '{"animateOrbits":"sometimes"}');
    expect(loadViewSettings().animateOrbits).toBe('auto');
  });

  it('saves power in a window without the focus unless told not to, also with settings from before', () => {
    expect(loadViewSettings().lowPowerUnfocused).toBe(true);
    for (const on of [false, true]) {
      saveViewSettings({ ...loadViewSettings(), lowPowerUnfocused: on });
      expect(loadViewSettings().lowPowerUnfocused).toBe(on);
    }
    localStorage.setItem('sendit.view.v1', '{"showAxis":true}');
    expect(loadViewSettings().lowPowerUnfocused).toBe(true);
  });

  it('the Burns list\'s countdown is kept, but only over T+', () => {
    expect(loadViewSettings().burnCountdown).toBe(false);
    saveViewSettings({ ...loadViewSettings(), burnCountdown: true });
    expect(loadViewSettings().burnCountdown).toBe(true);
    saveViewSettings({ ...loadViewSettings(), timeMode: 'utc' });
    expect(loadViewSettings().burnCountdown).toBe(false);
  });
});
