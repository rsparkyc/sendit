/**
 * Build stamp: the commit and time this bundle was built (injected by vite.config.ts `define`), shown in the
 * "?" dialog's footer so the owner can tell which deploy is loaded. UI only: never feeds physics or replays.
 */
import { el } from './dom';

export interface BuildInfo { sha: string; time: string; run: string }

export const BUILD: BuildInfo = { sha: __BUILD_SHA__, time: __BUILD_TIME__, run: __BUILD_RUN__ };

const REPO = 'https://github.com/rsparkyc/sendit';

/** "2026-12-07T18:43:12.000Z" -> "2026-12-07 18:43Z"; anything else is returned as is. */
export function formatBuildTime(iso: string): string {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(iso);
  return m ? `${m[1]} ${m[2]}Z` : iso;
}

/** "build 071e727 · 2026-12-07 18:43Z" (with " · run 42" from CI); the SHA links to its commit unless "dev". */
export function buildStamp(info: BuildInfo = BUILD): HTMLElement {
  const isSha = /^[0-9a-f]{7,40}$/.test(info.sha);
  const sha = isSha
    ? el('a', { href: `${REPO}/commit/${info.sha}`, target: '_blank', rel: 'noopener', textContent: info.sha.slice(0, 7), title: 'This build\'s commit on GitHub' })
    : el('span', { textContent: info.sha });
  const rest = ` · ${formatBuildTime(info.time)}${info.run ? ` · run ${info.run}` : ''}`;
  return el('p', { className: 'build-stamp', id: 'build-stamp' }, 'build ', sha, rest);
}
