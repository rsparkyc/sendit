import { expect, it } from 'vitest';

/** The specs' own words for what they import; types alone may come from Playwright. */
const SPECS = import.meta.glob('../../e2e/*.e2e.ts', { eager: true, query: '?raw', import: 'default' }) as Record<string, string>;
const PLAIN = /^import (?!type\b)[^;]*?\btest\b[^;]*? from '@playwright\/test'/m;

// (One that did not drew the orbits' glow all the time: a CI runner has no GPU, so each click took ten seconds or more.)
it("every browser spec takes `test` from e2e/test.ts, with the glow off and the core's errors checked, not from Playwright", () => {
  expect(Object.keys(SPECS).length).toBeGreaterThan(40);
  expect(Object.entries(SPECS).filter(([, text]) => PLAIN.test(text) || !/ from '\.\/test'/.test(text)).map(([f]) => f)).toEqual([]);
});

it('the check sees the import it is there for', () => {
  for (const s of ["import { expect, test, type Page } from '@playwright/test';", "import { test } from '@playwright/test';"]) expect(PLAIN.test(s), s).toBe(true);
  for (const s of ["import type { Page } from '@playwright/test';", "import { expect, test } from './test';"]) expect(PLAIN.test(s), s).toBe(false);
});
