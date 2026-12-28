/**
 * The production build of the site with a mission that has variants (test/fixtures/mission-variants.json, on
 * geo-from-leo), for the specs about the variant picker: built with the site's own configuration and served on a
 * free port. The variant gets the mission's own sites and limits, and the core has never heard of it, so it flies
 * but is not evaluated: a real variant is solved and in the core's data.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Plugin } from 'vite';

const ROOT = resolve(import.meta.dirname, '..');
export const VARIANTS = JSON.parse(readFileSync(resolve(ROOT, 'test/fixtures/mission-variants.json'), 'utf8')) as { id?: string; title: string; version?: number }[];

/** The core's module: built here, or the one in the site build (what CI's UI jobs have). */
function coreModule(): Uint8Array {
  for (const dir of ['public/core', 'dist/assets'].map((d) => resolve(ROOT, d))) {
    const f = existsSync(dir) && readdirSync(dir).find((n) => /^sendit_core(-[\w-]+)?\.wasm$/.test(n));
    if (f) return readFileSync(resolve(dir, f));
  }
  throw new Error('no Rust core module: sh core/scripts/build-web.sh');
}

function withVariants(): Plugin {
  return {
    name: 'fixture-variants',
    enforce: 'pre',
    load(id) {
      const file = id.split('?')[0];
      if (file.endsWith('/data/missions/geo-from-leo.json')) return JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), variants: VARIANTS });
      if (file.endsWith('/mission/campaign-sites.ts')) {
        const source = readFileSync(file, 'utf8');
        const rows = /^ {2}'geo-from-leo': \[\n[\s\S]*?\n {2}\],\n/m.exec(source)![0];
        return source.replace(rows, () => rows + VARIANTS.filter((v) => v.id).map((v) => rows.replace("'geo-from-leo'", `'geo-from-leo.${v.id}'`)).join(''));
      }
      // Before the site's own plugin, which looks only in public/core.
      if (id === '\0virtual:core-wasm') return `export const simd = null; export const scalar = import.meta.ROLLUP_FILE_URL_${this.emitFile({ type: 'asset', name: 'sendit_core.wasm', source: coreModule() })};`;
      return null;
    },
  };
}

/** Build and serve it; `name` keeps the builds of specs that run side by side apart. */
export async function variantSite(name: string): Promise<{ url: string; close(): Promise<void> }> {
  const outDir = resolve(import.meta.dirname, '.dist-node', name);
  const { build, preview } = await import('vite');
  await build({
    root: ROOT,
    configFile: resolve(ROOT, 'vite.config.ts'),
    logLevel: 'warn',
    plugins: [withVariants()],
    worker: { plugins: () => [withVariants()] },
    build: { outDir, emptyOutDir: true },
  });
  // 4273, or the next free port. (4190, for one, is on the list of ports browsers refuse.)
  const server = await preview({ root: ROOT, configFile: false, logLevel: 'warn', build: { outDir }, preview: { port: 4273 } });
  const url = server.resolvedUrls!.local[0].replace(/\/$/, '');
  return { url, close: () => server.close() };
}
