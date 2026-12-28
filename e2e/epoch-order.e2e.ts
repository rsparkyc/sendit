/** Every time on the page is of the plan it shows as soon as the liftoff time has changed (#261), not only once something else changes. */
import { expect, test, type Page } from './test';
import { holdResults, installHold, releaseResults } from './hold-results';
import { allWindows } from './windows';

const BASE = 'http://localhost:4173';
test.skip(({ browserName }) => browserName !== 'chromium', 'UI spec runs in Chromium');
test.use({ viewport: { width: 1600, height: 1000 } });

const settled = (page: Page) => page.waitForFunction(() => {
  const s = (window as any).sendit?.store.get();
  return s && s.replay && s.replay.plan === s.plan && s.replayStatus === 'idle' && s.replay.preview === null && s.loadingTarget === null;
}, null, { timeout: 120_000 });

/** Every text and tooltip with a calendar time in it, hidden ones too. */
const dates = (page: Page): Promise<string[]> => page.evaluate(() => {
  const out: string[] = [], date = /\d{4}-\d\d-\d\d/;
  for (const e of document.querySelectorAll<HTMLElement>('body *')) {
    const at = `${e.tagName}.${e.className} in ${e.closest('[data-panel]')?.getAttribute('data-panel') ?? '-'}`;
    for (const a of ['title', 'aria-label', 'aria-valuetext', 'value']) {
      const v = a === 'value' ? (e as HTMLInputElement).value : e.getAttribute(a);
      if (typeof v === 'string' && date.test(v)) out.push(`${at} ${a}: ${v}`);
    }
    for (const n of e.childNodes) if (n.nodeType === 3 && date.test(n.nodeValue!)) out.push(`${at}: ${n.nodeValue}`);
  }
  return out;
});
const frames = (page: Page) => page.evaluate(async () => { for (let k = 0; k < 4; k++) await new Promise(requestAnimationFrame); });

test('the liftoff time changed: every date on the page is of the new one', async ({ page }) => {
  await installHold(page);
  await page.goto(`${BASE}/`);
  await settled(page);
  await page.evaluate(() => {
    const { editor, setTimeMode } = (window as any).sendit;
    editor.selectMission('sandbox');
    editor.addNode(4000, { kind: 'orbital', body: 'earth' }, [3100, 0, 0]);
    setTimeMode('utc');
  });
  await settled(page);
  await allWindows(page, true);
  await frames(page);
  await holdResults(page);
  await page.evaluate(() => {
    const { editor, store } = (window as any).sendit;
    const [time, azimuthDeg, altitudeM] = store.get().plan.start.params;
    editor.setLaunch({ site: store.get().plan.start.site, time: time + 6 * 3600, azimuthDeg, altitudeM });
  });
  await frames(page);
  /** What it says now, and what it says once every time is written anew with nothing else changed. */
  const compare = async (what: string, of: (all: string[]) => string[]) => {
    const now = of(await dates(page));
    await page.evaluate(() => { const { setTimeMode } = (window as any).sendit; setTimeMode('met'); setTimeMode('utc'); });
    await frames(page);
    expect(now.length).toBeGreaterThan(5);
    expect.soft(now, what).toEqual(of(await dates(page)));
  };
  // (The list of events is of the flight before, at its own dates, until the new one is there.)
  await compare('before the new flight is there', (all) => all.filter((x) => !x.startsWith('SPAN.emet')));
  await releaseResults(page);
  await settled(page);
  await frames(page);
  await compare('with the new flight', (all) => all);
});
