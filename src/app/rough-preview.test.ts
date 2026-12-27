import { expect, it } from 'vitest';
import { DEFAULT_PREVIEW, roughPreview } from './rough-preview';

it('is degree 20 at the plan\'s tolerance unless the address asks for something else', () => {
  expect(DEFAULT_PREVIEW).toEqual({ degree: 20, rtol: 0 });
  expect(['', '?x=1', '?preview=', '?preview=1', '?preview=51', '?preview=20,1e-3', '?preview=on'].map(roughPreview)).toEqual(Array(7).fill(DEFAULT_PREVIEW));
  expect(roughPreview('?preview=off')).toBeNull();
  expect(roughPreview('?preview=50')).toEqual({ degree: 50, rtol: 0 });
  expect(roughPreview('?a=b&preview=16,1e-9')).toEqual({ degree: 16, rtol: 1e-9 });
});
