/** Every body has its bundled surface maps (src/assets/planets), at the widths body-visuals.ts expects. */
import { describe, expect, it } from 'vitest';
import { HI_1024 } from './body-visuals';
import { BODIES } from './physics';

const FS = 'node:fs'; // not a literal: the app's tsconfig has no Node types
const { readFileSync, existsSync } = (await import(/* @vite-ignore */ FS)) as { readFileSync(p: URL): Uint8Array; existsSync(p: URL): boolean };
const at = (name: string) => new URL(`../assets/planets/${name}`, import.meta.url);

/** Width and height of a lossy WebP file, which is what scripts/make-planet-textures.py writes. */
function webpSize(name: string): [number, number] {
  expect(existsSync(at(name)), `${name} is missing: see src/assets/planets/CREDITS.md`).toBe(true);
  const b = readFileSync(at(name));
  expect(String.fromCharCode(...b.slice(0, 4), ...b.slice(8, 16)), name).toBe('RIFFWEBPVP8 ');
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  return [v.getUint16(26, true) & 0x3fff, v.getUint16(28, true) & 0x3fff];
}

describe('bundled surface maps', () => {
  it.each(BODIES.map((b) => b.id))('%s has its maps', (id) => {
    // The Sun has one tier: it is unlit and loaded once the page is idle (loadSunMap).
    if (id === 'sun') {
      expect(webpSize('sun-hi.webp')).toEqual([1024, 512]);
      return;
    }
    expect(webpSize(`${id}-lo.webp`)).toEqual([512, 256]);
    const w = HI_1024.includes(id) ? 1024 : 2048;
    expect(webpSize(`${id}-hi.webp`)).toEqual([w, w / 2]);
  });

  it('credits every body in the repository and on the site', () => {
    const text = (p: string) => new TextDecoder().decode(readFileSync(at(p)));
    const [md, site] = [text('CREDITS.md'), text('../../../public/credits.html')];
    for (const { id } of BODIES) {
      const name = id[0].toUpperCase() + id.slice(1);
      expect(md, id).toContain(`\n| ${name} |`);
      expect(site, id).toContain(`<tr><td>${name}</td>`);
    }
  });
});
