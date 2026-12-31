import { expect, it } from 'vitest';
import { LEFT_KEY, noteLeft, takeLeft } from './left-address';

function tab() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
}

it('a reload, or going back, at an address left behind opens the one it should have been, once', () => {
  for (const type of ['reload', 'back_forward']) {
    const s = tab();
    noteLeft(s, '#old', '#new');
    expect(takeLeft(s, '#old', type)).toBe('#new');
    expect(takeLeft(s, '#old', type)).toBe('#old');
  }
});

it('a link opens what it says: one followed, or another address', () => {
  for (const [hash, type] of [['#old', 'navigate'], ['#old', undefined], ['#other', 'reload']] as const) {
    const s = tab();
    noteLeft(s, '#old', '#new');
    expect(takeLeft(s, hash, type)).toBe(hash);
    expect(s.getItem(LEFT_KEY)).toBeNull();
  }
});

it('an address that is not behind leaves no note, and a broken one is ignored', () => {
  const s = tab();
  noteLeft(s, '#a', '#b');
  noteLeft(s, '#b', '#b');
  expect(s.getItem(LEFT_KEY)).toBeNull();
  for (const bad of ['{', '3', '["#a"]', '["#a",1]']) {
    s.setItem(LEFT_KEY, bad);
    expect(takeLeft(s, '#a', 'reload')).toBe('#a');
  }
});
