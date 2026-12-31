import { expect, it } from 'vitest';
import { LEFT_KEY, noteLeft, takeLeft } from './left-address';

function tab() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
}

it('a reload, or going back, at an address left behind opens the one it should have been, once', () => {
  for (const type of ['reload', 'back_forward']) {
    const s = tab();
    noteLeft(s, ['#old'], '#new');
    expect(takeLeft(s, '#old', type)).toBe('#new');
    expect(takeLeft(s, '#old', type)).toBe('#old');
  }
});

it('an address written while the page was being left: the one before it and it both open the new one', () => {
  for (const [hash, type] of [['#start', 'reload'], ['#written', 'back_forward']] as const) {
    const s = tab();
    noteLeft(s, ['#start', '#written'], '#new');
    expect(takeLeft(s, hash, type)).toBe('#new');
  }
  // Written, and up to date as the page was left: a reload still opens the one before.
  const s = tab();
  noteLeft(s, ['#start', '#new'], '#new');
  expect(takeLeft(s, '#start', 'reload')).toBe('#new');
});

it('a link opens what it says: one followed, or another address', () => {
  for (const [hash, type] of [['#old', 'navigate'], ['#older', 'navigate'], ['#old', undefined], ['#other', 'reload']] as const) {
    const s = tab();
    noteLeft(s, ['#older', '#old'], '#new');
    expect(takeLeft(s, hash, type)).toBe(hash);
    expect(s.getItem(LEFT_KEY)).toBeNull();
  }
});

it('an address that is not behind leaves no note, and a broken one is ignored', () => {
  const s = tab();
  for (const from of [['#b'], ['#b', '#b'], []]) {
    noteLeft(s, ['#a'], '#b');
    noteLeft(s, from, '#b');
    expect(s.getItem(LEFT_KEY)).toBeNull();
  }
  for (const bad of ['{', '3', '[]', '["#a"]', '["#a",1]']) {
    s.setItem(LEFT_KEY, bad);
    expect(takeLeft(s, '#a', 'reload')).toBe('#a');
  }
});
