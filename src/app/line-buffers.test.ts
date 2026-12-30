import { expect, it } from 'vitest';
import { LineBuffers } from './line-buffers';

/** Write `line` as a drag does: only what is not there yet. */
function write(b: LineBuffers, line: number[], same: number): { out: Float64Array; has: number } {
  const x = b.next(line.length, same);
  for (let i = x.has; i < line.length; i++) x.out[i] = line[i];
  return x;
}

it('writes the part before the burn once per buffer, and every line is whole', () => {
  const b = new LineBuffers();
  const has: number[] = [];
  for (let k = 0; k < 10; k++) {
    const line = [1, 2, 3, 4, ...Array.from({ length: 3 + (k % 3) }, (_, i) => 100 * k + i)];
    const x = write(b, line, 4);
    expect(Array.from(x.out)).toEqual(line);
    has.push(x.has);
  }
  expect(has.slice(0, 4)).toEqual([0, 0, 0, 0]);
  expect(has[9]).toBe(4);
});

it('takes less for granted once less is the same, and leaves the lines just before alone', () => {
  const b = new LineBuffers();
  for (let k = 0; k < 5; k++) write(b, [1, 2, 3, 4, k], 4);
  const lines = [5, 6, 7, 8].map((k) => ({ line: [1, 2, k, k, k], x: write(b, [1, 2, k, k, k], 2) }));
  for (const { line, x } of lines) expect(Array.from(x.out)).toEqual(line);
  expect(Array.from(write(b, [1, 2, 9, 9, 9], 2).out)).toEqual([1, 2, 9, 9, 9]);
  expect(Array.from(lines[1].x.out)).toEqual([1, 2, 6, 6, 6]);
});

it('lets go of the memory at the end', () => {
  const b = new LineBuffers();
  const last = write(b, [1, 2, 3], 2).out;
  b.clear();
  for (let k = 0; k < 9; k++) write(b, [7, 8, 9], 2);
  expect(Array.from(last)).toEqual([1, 2, 3]);
});
