/** Opening the app's windows (src/app/tools.ts) the way a player does: by their buttons in the toolbar. */
import { expect, type Locator, type Page } from '@playwright/test';

export type WindowId = 'mission' | 'launch' | 'vehicle' | 'burn' | 'planner' | 'readouts' | 'orbit' | 'target' | 'results' | 'map';

export const toolButton = (page: Page, id: WindowId): Locator => page.locator(`.toolbar [data-window="${id}"]`);
export const windowOf = (page: Page, id: WindowId): Locator => page.locator(`.float-win[data-panel="${id}"]`);

/** Open a window, or bring it to front if another one covers it. */
export async function openWindow(page: Page, id: WindowId): Promise<Locator> {
  const win = windowOf(page, id);
  const onTop = () => win.evaluateAll((all) => {
    const me = all[0];
    if (!me || me.classList.contains('collapsed')) return false;
    const r = me.getBoundingClientRect(), z = Number((me as HTMLElement).style.zIndex);
    return ![...document.querySelectorAll<HTMLElement>('.float-win')].some((o) => {
      const q = o.getBoundingClientRect();
      return o !== me && Number(o.style.zIndex) > z && q.left < r.right && r.left < q.right && q.top < r.bottom && r.top < q.bottom;
    });
  });
  if (!(await onTop())) await toolButton(page, id).click();
  await expect(win).toBeVisible();
  return win;
}

export async function closeWindow(page: Page, id: WindowId): Promise<void> {
  const win = windowOf(page, id);
  if (await win.count()) await win.locator('.fw-close').click();
  await expect(win).toHaveCount(0);
}

/** Unfold a part of a window by its title. */
export async function unfold(root: Locator, title: string | RegExp): Promise<void> {
  const f = root.locator('details').filter({ has: root.page().locator('summary').filter({ hasText: title }) }).first();
  if (!(await f.evaluate((d: HTMLDetailsElement) => d.open))) await f.locator('summary').first().click();
}

/** Every window open and unfolded (for audits of all the text there is), or none. */
export async function allWindows(page: Page, open: boolean): Promise<void> {
  await page.evaluate((on) => {
    const { layout } = (window as any).sendit;
    for (const k of layout.windows.keys()) if (on) layout.openWindow(k); else layout.windows.get(k).close();
    if (on) for (const d of document.querySelectorAll<HTMLDetailsElement>('.float-win details')) d.open = true;
  }, open);
}

/** The window a control is in, for helpers that are given a selector. */
const HOME: readonly [RegExp, WindowId][] = [
  [/delta-v|met-input|node-/, 'burn'],
  [/S\d |[Ss]pacecraft|vehicle/, 'vehicle'],
  [/azimuth|inclination|Launch site|flight starts|orbit is about|altitude, km|parking|Flight duration/, 'launch'],
  [/mission-select/, 'mission'],
  [/frame-kind|-sel\b|#show-/, 'map'],
];

/** Bring the control into view: open its window unless it shows already (in a window that nothing covers). */
export async function reveal(page: Page, selector: string): Promise<Locator> {
  const i = page.locator(selector).first();
  const home = HOME.find(([re]) => re.test(selector))?.[1];
  if (home) await openWindow(page, home);
  if (home === 'map' && !(await i.isVisible())) await i.evaluate((e) => { for (let f = e.closest('details'); f; f = f.parentElement?.closest('details') ?? null) f.open = true; });
  return i;
}
