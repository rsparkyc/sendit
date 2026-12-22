/** Builds the in-process leaderboard (leaderboard-harness.ts) for a spec, and serves a page's API requests from it. */
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Page, Route } from './test';

export type Handler = (method: string, url: string, headers: Record<string, string>, body: string | undefined) => Promise<{ status: number; headers: Record<string, string>; body: string }>;
export interface Harness {
  makeLeaderboard(c: Uint8Array, o?: { variant?: string; missions?: object[]; config?: Record<string, unknown>; now?: () => number }): Handler;
}

/** `name`: the output directory under e2e/.dist-node, one per spec (specs run side by side). */
export async function buildHarness(name: string): Promise<Harness> {
  const outDir = resolve(import.meta.dirname, '.dist-node', name);
  const { build } = await import('vite');
  await build({
    configFile: false,
    root: resolve(import.meta.dirname, '..'),
    logLevel: 'warn',
    publicDir: false,
    build: { ssr: resolve(import.meta.dirname, 'leaderboard-harness.ts'), outDir, emptyOutDir: true, target: 'node22', minify: false, rollupOptions: { output: { format: 'es', entryFileNames: '[name].mjs' } } },
    ssr: { noExternal: true, target: 'node' },
  });
  return import(pathToFileURL(resolve(outDir, 'leaderboard-harness.mjs')).href);
}

/** Answer the page's leaderboard requests with `h`; the list returned grows with each ("GET /api/leaderboard/board?mission=..."). */
export async function serve(page: Page, h: Handler): Promise<string[]> {
  const seen: string[] = [];
  await page.route('**/api/leaderboard/**', async (route: Route) => {
    const r = route.request();
    const u = new URL(r.url());
    seen.push(`${r.method()} ${u.pathname}${u.search}`);
    const res = await h(r.method(), r.url(), await r.allHeaders(), r.postData() ?? undefined);
    await route.fulfill({ status: res.status, headers: res.headers, body: res.body });
  });
  return seen;
}
