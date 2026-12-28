/** A − or + of the app's step controls (src/app/tuner.ts) held down with the mouse. */
import { expect, type Locator } from '@playwright/test';

/** Longer than any wait between two repeats (450 ms before the first, less from then on). */
const REST_MS = 1000;

/**
 * With the mouse down on `button`: wait until its value has changed `steps` times more, and fail as soon as the hold
 * has stopped.
 *
 * How long the steps take is not part of it. Each one has the flight and the map worked out anew, which keeps the page
 * of a CI runner (it draws in software) busy for about a second; there, "so far within 5 s" failed holds that went on
 * as they should. So the wait is by the page's own timers: one of REST_MS set after a step fires after the app's timer
 * for the next step, which is due sooner, however late a busy page gets to either. No step by then: the hold is over.
 */
export async function repeats(button: Locator, steps: number): Promise<void> {
  const made = await button.evaluate((b, { steps, rest }) => new Promise<number>((done) => {
    const input = b.closest('.ui-step')!.querySelector('input')!;
    let n = 0, was = input.value, quiet = 0;
    /** Count a change; it starts the wait for the next one over. */
    const look = (): boolean => {
      if (input.value === was) return false;
      was = input.value;
      n++;
      clearTimeout(quiet);
      if (n < steps) quiet = window.setTimeout(over, rest);
      return true;
    };
    const over = () => { if (!look()) end(); };
    const every = window.setInterval(() => { look(); if (n >= steps) end(); }, 20);
    const end = () => { clearInterval(every); clearTimeout(quiet); done(n); };
    quiet = window.setTimeout(over, rest);
  }), { steps, rest: REST_MS });
  expect(made, 'steps made by the held button before it stopped').toBe(steps);
}
