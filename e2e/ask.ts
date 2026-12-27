/** Answering the app's own questions (src/app/ask-dialog.ts). */
import { expect, type Locator, type Page } from '@playwright/test';

export const question = (page: Page): Locator => page.locator('dialog.ask');

/** Wait for the question, answer it with its action or Cancel, and return its title. */
export async function answer(page: Page, yes: boolean): Promise<string> {
  const q = question(page);
  await expect(q).toBeVisible();
  const title = (await q.locator('h2').textContent()) ?? '';
  await (yes ? q.locator('.ui-btn.primary') : q.getByRole('button', { name: 'Cancel' })).click();
  await expect(q).toHaveCount(0);
  return title;
}
