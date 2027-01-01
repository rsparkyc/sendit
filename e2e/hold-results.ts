/**
 * Hold the replay worker's results back from the page, so that what is shown between an edit and its flight can be looked at
 * whatever the machine's speed (a frame that takes long lets the edited plan's flight arrive before the next one).
 */
import type { Page } from '@playwright/test';

/** Before the page is opened: from then on results (first looks and whole flights) wait while they are held. */
export async function installHold(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const hold = { on: false, previews: false, waiting: [] as (() => void)[], release() { this.on = false; for (const f of this.waiting.splice(0)) f(); }, one() { this.waiting.shift()!(); }, all() { for (const f of this.waiting.splice(0)) f(); } };
    (window as any).__hold = hold;
    const setter = Object.getOwnPropertyDescriptor(Worker.prototype, 'onmessage')!.set!;
    window.Worker = class extends Worker {
      set onmessage(f: (e: MessageEvent) => void) {
        setter.call(this, (e: MessageEvent) => {
          if (hold.on && ((e.data?.type === 'result' && 'preview' in e.data) || (hold.previews && e.data?.type === 'preview'))) hold.waiting.push(() => f(e));
          else f(e);
        });
      }
    };
  });
}

/** `previews`: those of a drag (the slices of an edit's flight) too, not only full flights. */
export const holdResults = (page: Page, previews = false): Promise<void> => page.evaluate((previews) => { Object.assign((window as any).__hold, { on: true, previews }); }, previews);
/** Give the page the results held, in order, and hold no more. */
export const releaseResults = (page: Page): Promise<void> => page.evaluate(() => (window as any).__hold.release());
/** Wait for the next result held, give the page that one, and go on holding: the first look at a long flight comes before the whole of it. */
export async function releaseOne(page: Page): Promise<void> {
  await page.waitForFunction(() => (window as any).__hold.waiting.length > 0, null, { timeout: 60_000 });
  await page.evaluate(() => (window as any).__hold.one());
}
/** Give the page all that is held by now, at once, and go on holding. */
export const releaseHeld = (page: Page): Promise<void> => page.evaluate(() => (window as any).__hold.all());

/**
 * The same for planet positions: before the page is opened. From `holdPositions` on, the chunks the workers build wait, as on a slow
 * computer or connection, until `releasePositions` hands them over.
 */
export async function installPositionsHold(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const hold = { on: false, waiting: [] as (() => void)[], release() { this.on = false; for (const f of this.waiting.splice(0)) f(); } };
    (window as any).__positions = hold;
    const setter = Object.getOwnPropertyDescriptor(Worker.prototype, 'onmessage')!.set!;
    window.Worker = class extends Worker {
      set onmessage(f: (e: MessageEvent) => void) {
        // (With `done` let through, the page would ask for the chunk again.)
        setter.call(this, (e: MessageEvent) => {
          if (hold.on && (e.data?.type === 'chunk' || e.data?.type === 'done')) hold.waiting.push(() => f(e));
          else f(e);
        });
      }
    };
  });
}
export const holdPositions = (page: Page): Promise<void> => page.evaluate(() => { (window as any).__positions.on = true; });
export const releasePositions = (page: Page): Promise<void> => page.evaluate(() => (window as any).__positions.release());
