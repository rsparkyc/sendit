/**
 * Hold the replay worker's results back from the page, so that what is shown between an edit and its flight can be looked at
 * whatever the machine's speed (a frame that takes long lets the edited plan's flight arrive before the next one).
 */
import type { Page } from '@playwright/test';

/** Before the page is opened: from then on results (first looks and whole flights) wait while they are held. */
export async function installHold(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const hold = { on: false, waiting: [] as (() => void)[], release() { this.on = false; for (const f of this.waiting.splice(0)) f(); } };
    (window as any).__hold = hold;
    const setter = Object.getOwnPropertyDescriptor(Worker.prototype, 'onmessage')!.set!;
    window.Worker = class extends Worker {
      set onmessage(f: (e: MessageEvent) => void) {
        setter.call(this, (e: MessageEvent) => {
          if (hold.on && e.data?.type === 'result' && 'preview' in e.data) hold.waiting.push(() => f(e));
          else f(e);
        });
      }
    };
  });
}

export const holdResults = (page: Page): Promise<void> => page.evaluate(() => { (window as any).__hold.on = true; });
/** Give the page the results held, in order, and hold no more. */
export const releaseResults = (page: Page): Promise<void> => page.evaluate(() => (window as any).__hold.release());
