import { expect, it } from 'vitest';
import { roughPreview } from './rough-preview';

it('is off unless the address asks for it, with a degree and maybe a tolerance', () => {
  expect(['', '?x=1', '?preview=', '?preview=1', '?preview=51', '?preview=20,1e-3', '?preview=on'].map(roughPreview)).toEqual(Array(7).fill(null));
  expect(roughPreview('?preview=20')).toEqual({ degree: 20, rtol: 0 });
  expect(roughPreview('?a=b&preview=16,1e-9')).toEqual({ degree: 16, rtol: 1e-9 });
});
