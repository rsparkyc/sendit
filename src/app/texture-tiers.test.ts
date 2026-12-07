import { describe, expect, it } from 'vitest';
import { type TierSpec, PHONE_TOP_PX, cloudTier, cloudsEnabled, deviceCaps, gpuBudget, remoteTiers, shouldCancel, wantedTier, widthCap } from './texture-tiers';

const tiers: TierSpec[] = [
  { width: 512, url: 'lo', remote: false },
  { width: 2048, url: 'hi', remote: false },
  { width: 4096, url: 'r4', remote: true },
  { width: 8192, url: 'r8', remote: true },
];
const desktop = deviceCaps(16384, 0, 1440, 8);
const desktopNoMem = deviceCaps(16384, 0, 1440, undefined); // Safari/Firefox: no deviceMemory
const phone = deviceCaps(8192, 5, 390, undefined); // iPhone: no deviceMemory
const bigPhone = deviceCaps(8192, 5, 412, 8);
const lowMem = deviceCaps(8192, 5, 360, 1);
const smallGpu = deviceCaps(4096, 0, 1440, 8);

describe('on-screen size', () => {
  it('wants nothing below the minimum radius', () => {
    expect(wantedTier(tiers, desktop, 3, true)).toBe(-1);
    expect(wantedTier(tiers, desktop, NaN, true)).toBe(-1);
  });
  it('picks the smallest tier sharp enough for the radius', () => {
    expect(wantedTier(tiers, desktop, 50, true)).toBe(0); // 2 pi 50 = 314 <= 512
    expect(wantedTier(tiers, desktop, 300, true)).toBe(1); // 1885
    expect(wantedTier(tiers, desktop, 600, true)).toBe(2); // 3770
    expect(wantedTier(tiers, desktop, 1200, true)).toBe(3); // 7540
    expect(wantedTier(tiers, desktop, 1e5, true)).toBe(3); // nothing sharp enough: the largest
    expect(wantedTier(tiers, desktop, Infinity, true)).toBe(3); // camera inside the body
  });
  it('asks for one texel per device pixel: Earth half the height of a retina 1440x900 screen streams 4096', () => {
    // 225 CSS px radius at pixel ratio 2 = 450 device px: 2 pi 450 = 2827 > 2048.
    expect(wantedTier(tiers, deviceCaps(16384, 0, 1440, 8, 2), 450, true)).toBe(2);
    expect(wantedTier(tiers, desktop, 225, true)).toBe(1); // the same view at pixel ratio 1
  });
  it('wants only the base tier when the body is out of view', () => {
    expect(wantedTier(tiers, desktop, 5000, false)).toBe(0);
  });
});

describe('device caps', () => {
  it('never exceeds MAX_TEXTURE_SIZE', () => {
    expect(wantedTier(tiers, smallGpu, 5000, true)).toBe(2);
    expect(widthCap(smallGpu)).toBe(4096);
  });
  it('desktop without deviceMemory may take the top tier', () => {
    expect(wantedTier(tiers, desktopNoMem, 5000, true)).toBe(3);
  });
  it('phone with unknown memory stops at 4096 however close', () => {
    expect(widthCap(phone)).toBe(4096);
    expect(wantedTier(tiers, phone, 1e5, true)).toBe(2);
  });
  it('phone with enough memory takes the top tier only up close', () => {
    expect(wantedTier(tiers, bigPhone, 1300, true)).toBe(2);
    expect(wantedTier(tiers, bigPhone, PHONE_TOP_PX, true)).toBe(3);
  });
  it('the phone top-tier gate counts CSS pixels, whatever the pixel ratio', () => {
    const dense = deviceCaps(8192, 5, 412, 8, 3);
    expect(wantedTier(tiers, dense, 3 * 1300, true)).toBe(2);
    expect(wantedTier(tiers, dense, 3 * PHONE_TOP_PX, true)).toBe(3);
  });
  it('low-memory device never streams', () => {
    expect(widthCap(lowMem)).toBe(2048);
    expect(wantedTier(tiers, lowMem, 1e5, true)).toBe(1);
  });
  it('phones get a smaller GPU budget', () => {
    expect(gpuBudget(phone)).toBeLessThan(gpuBudget(bigPhone));
    expect(gpuBudget(bigPhone)).toBeLessThan(gpuBudget(desktop));
    // A 4096 map (with mipmaps) fits the smallest phone budget.
    expect((4096 * 2048 * 4 * 4) / 3).toBeLessThan(gpuBudget(phone));
  });
  it('classifies phones by touch and screen size', () => {
    expect(deviceCaps(8192, 5, 390, 4).phone).toBe(true);
    expect(deviceCaps(8192, 5, 1024, 4).phone).toBe(false); // tablet / touch laptop
    expect(deviceCaps(8192, 0, 390, 4).phone).toBe(false);
  });
});

describe('cancellation', () => {
  it('keeps a fetch the body still wants', () => {
    expect(shouldCancel(tiers, desktop, 3, 1200, true)).toBe(false);
  });
  it('keeps it within the hysteresis band', () => {
    // 600 px wants tier 2 on its own (3770 <= 4096), but 600 * 1.5 = 900 px still wants tier 3 (5655).
    expect(wantedTier(tiers, desktop, 600, true)).toBe(2);
    expect(shouldCancel(tiers, desktop, 3, 600, true)).toBe(false);
  });
  it('cancels once the camera has moved well away', () => {
    expect(shouldCancel(tiers, desktop, 3, 300, true)).toBe(true);
    expect(shouldCancel(tiers, desktop, 2, 100, true)).toBe(true);
  });
  it('cancels a streamed tier when the body leaves the view, not a bundled one', () => {
    expect(shouldCancel(tiers, desktop, 3, 5000, false)).toBe(true);
    expect(shouldCancel(tiers, desktop, 1, 5000, false)).toBe(false);
  });
  it('cancels the top tier on a phone that zooms back out', () => {
    expect(shouldCancel(tiers, bigPhone, 3, PHONE_TOP_PX, true)).toBe(false);
    expect(shouldCancel(tiers, bigPhone, 3, 800, true)).toBe(true);
  });
});

describe('manifest', () => {
  it('lists streamed tiers ascending, or none without a manifest', () => {
    const r = remoteTiers('earth', '/');
    for (let i = 1; i < r.length; i++) expect(r[i].width).toBeGreaterThan(r[i - 1].width);
    for (const t of r) {
      expect(t.remote).toBe(true);
      expect(t.url).toMatch(/^\/textures\/earth-\d+\.[0-9a-f]{12}\.webp$/);
    }
    expect(remoteTiers('no-such-body')).toEqual([]);
  });
});

describe('cloud layer', () => {
  const clouds: TierSpec[] = [
    { width: 1024, url: 'c1', remote: false },
    { width: 2048, url: 'c2', remote: true },
  ];
  it('shows nothing until Earth has a day map', () => {
    expect(cloudTier(clouds, desktop, 0, true)).toBe(-1);
  });
  it('keeps the bundled tier under a narrow day map, and until the page is idle', () => {
    expect(cloudTier(clouds, desktop, 512, true)).toBe(0);
    expect(cloudTier(clouds, desktop, 2048, false)).toBe(0);
  });
  it('streams the wider tier on a desktop once the day map is that wide', () => {
    expect(cloudTier(clouds, desktop, 2048, true)).toBe(1);
    expect(cloudTier(clouds, desktopNoMem, 8192, true)).toBe(1);
  });
  it('phones keep the bundled tier', () => {
    expect(cloudTier(clouds, phone, 4096, true)).toBe(0);
    expect(cloudTier(clouds, bigPhone, 8192, true)).toBe(0);
  });
  it('low-memory devices get no clouds at all', () => {
    expect(cloudsEnabled(lowMem)).toBe(false);
    expect(cloudTier(clouds, lowMem, 2048, true)).toBe(-1);
    expect(cloudsEnabled(phone)).toBe(true);
  });
  it('respects the device width cap', () => {
    expect(cloudTier(clouds, deviceCaps(1024, 0, 1440, 8), 2048, true)).toBe(0);
  });
  it('wants nothing without tiers', () => {
    expect(cloudTier([], desktop, 2048, true)).toBe(-1);
  });
});
