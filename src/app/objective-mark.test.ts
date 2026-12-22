import { describe, expect, it } from 'vitest';
import { objectiveMark } from './objective-mark';

const v = (complete: boolean, projected: boolean, confirming: boolean) => ({ complete, projected, confirming });
const show = (ok: boolean | undefined, x: ReturnType<typeof v> | null) => { const m = objectiveMark(ok, x); return `${m.text} ${m.title}${m.dim ? ' (dim)' : ''}`; };

describe('the mark of an objective', () => {
  it('is a check only for what has been flown and is known', () => {
    expect(show(true, v(true, false, false))).toBe('✓ Met');
    expect(show(true, v(false, false, false))).toBe('✓ Met'); // over and known, though another objective failed
    expect(show(false, v(false, false, false))).toBe('✗ Not met');
  });
  it('is a blue dot, or a dimmed cross, while projected', () => {
    expect(show(true, v(false, true, false))).toBe('● Projected to be met');
    expect(show(false, v(false, true, false))).toBe('✗ Not met as planned (dim)');
  });
  it('is a check for a goal that is done already, whatever is still ahead; a miss is not', () => {
    expect(objectiveMark(true, v(false, true, false), true)).toMatchObject({ cls: 'ok', text: '✓', title: 'Met' });
    expect(objectiveMark(false, v(false, true, false), true)).toMatchObject({ cls: 'no', dim: true });
  });
  it('stays a dot while tracking has yet to confirm it, and claims nothing without a verdict', () => {
    expect(show(true, v(false, true, true))).toBe('● Projected to be met');
    expect(show(true, null)).toBe('● Projected to be met');
    expect(show(undefined, null)).toBe('… Computing');
  });
});
