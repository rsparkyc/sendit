import { describe, expect, it } from 'vitest';
import { unbroken, valueRowHtml } from './dom';

describe('a value in a row', () => {
  it('keeps each number with its unit, and breaks elsewhere', () => {
    expect(unbroken('ascent 9,036 m/s + flight 3,155 m/s = 12,191 m/s')).toBe('ascent 9,036\u00a0m/s + flight 3,155\u00a0m/s = 12,191\u00a0m/s');
    expect(unbroken('9.00 km²/s² · 0 kg used · 6,785 km alt · 59.1 s')).toBe('9.00\u00a0km²/s² · 0\u00a0kg used · 6,785\u00a0km alt · 59.1\u00a0s');
    expect(unbroken('2027-01-10 20:21:55 UTC · 3 stages · S2 Falcon 9 Block 5 upper stage')).toBe('2027-01-10 20:21:55 UTC · 3 stages · S2 Falcon 9 Block 5 upper stage');
    expect(valueRowHtml('Drag', '88 m/s')).toContain('<b>88\u00a0m/s</b>');
  });
});
