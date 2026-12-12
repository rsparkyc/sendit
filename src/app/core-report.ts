/**
 * Rust core telemetry: a core error (load or run) is posted to the
 * leaderboard server's POST /api/leaderboard/core-report, which logs it to
 * CloudWatch (the read function's log group, `"msg":"core-report"`). No
 * personal data: which part of the app, the mission id, the browser engine
 * family and the error message, truncated. Only production builds send;
 * at most MAX_REPORTS distinct reports per page load (the server rate-limits
 * per address too). Every report is counted (window.sendit.coreReports) and
 * was already logged with console.warn by the caller. Nothing is reported from a
 * page that is being left (page-leaving.ts).
 */
import type { CoreReport } from '../leaderboard/api';
import { pageLeaving } from './page-leaving';

const MAX_REPORTS = 5;
const MAX_FIELD = 200;

/** Engine family from the user agent (never the UA string itself). */
export function browserFamily(ua: string): CoreReport['browser'] {
  if (/Firefox\//.test(ua)) return 'firefox';
  if (/Chrome\/|Chromium\/|CriOS\/|Edg\//.test(ua)) return 'chromium';
  if (/AppleWebKit\//.test(ua)) return 'webkit';
  return 'other';
}

const seen = new Set<string>();
export const coreReports = { sent: 0, dropped: 0, recent: [] as CoreReport[] };

const clean = (s: string, n: number) => s.replace(/[^\x20-\x7e]/g, '?').slice(0, n);

/** The report as sent: printable ASCII, bounded lengths (the server checks the same). */
export function coreReportBody(r: Omit<CoreReport, 'browser'>, ua: string): CoreReport {
  return {
    kind: r.kind,
    mode: r.mode,
    surface: r.surface,
    missionId: r.missionId === null ? null : clean(r.missionId, 64),
    digest: r.digest === null ? null : clean(r.digest, 32),
    browser: browserFamily(ua),
    field: clean(r.field, MAX_FIELD),
  };
}

export function reportCore(r: Pick<CoreReport, 'surface' | 'missionId' | 'field'>): void {
  // A page being left has its loads cut off by the browser: what fails then is not a core error (page-leaving.ts).
  if (pageLeaving()) return;
  const body = coreReportBody({ kind: 'error', mode: 'on', digest: null, ...r }, globalThis.navigator?.userAgent ?? '');
  const key = `${body.kind}|${body.surface}|${body.missionId}|${body.field}`;
  if (seen.has(key)) return;
  seen.add(key);
  if (coreReports.sent >= MAX_REPORTS) {
    coreReports.dropped++;
    return;
  }
  coreReports.sent++;
  coreReports.recent.push(body);
  if (!import.meta.env.PROD) return;
  try {
    void fetch('/api/leaderboard/core-report', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), keepalive: true }).catch(() => {});
  } catch { /* telemetry never breaks the game */ }
}
