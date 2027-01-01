/** What a field says under it (src/app/part-field.ts), for messages that go away by themselves. */
import { expect, type Locator } from '@playwright/test';

/** Longer than a word that comes and goes at once; the app shows one for 5 s. */
const STAYS_MS = 500;

/**
 * Watch the message `said` of a field from now on. The function returned checks that the last one, once it was there,
 * matched `text`, stayed, and (`left`) was there with the focus gone from the field.
 *
 * A word about an entry that was taken goes away after 5 s. A slow runner once took longer than that to look at the
 * field's value first, and the message had gone (#407). So the page itself notes the message as it comes and goes.
 */
export async function hear(said: Locator): Promise<(text: string | RegExp, what?: string, left?: boolean) => Promise<void>> {
  const heard = await said.evaluateHandle((e) => {
    const input = e.parentElement!.querySelector('input')!;
    const last = { text: '', left: false, from: 0, to: null as number | null };
    // (Called once the event that brought the message is dealt with: after Enter, the field has let go of the focus.)
    new MutationObserver(() => {
      const text = e.textContent!.replace(/\s+/g, ' ').trim();
      if (text) Object.assign(last, { text, left: document.activeElement !== input, from: performance.now(), to: null });
      else last.to ??= performance.now();
    }).observe(e, { childList: true, characterData: true, subtree: true });
    return last;
  });
  return async (text, what = 'said', left = false) => {
    // (Seen gone, or for long enough: what is still there may be about to go.)
    const now = () => heard.evaluate((x, stays) => ({ text: x.text, left: x.left, stayed: x.text !== '' && (x.to ?? performance.now()) - x.from >= stays }), STAYS_MS);
    await expect.poll(now, what).toEqual({ text: typeof text === 'string' ? expect.stringContaining(text) : expect.stringMatching(text), left: left || expect.any(Boolean), stayed: true });
    await heard.dispose();
  };
}
