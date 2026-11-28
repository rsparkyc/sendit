/**
 * Rust core telemetry: a shadow-mode mismatch or a core error is posted to the
 * leaderboard server's POST /api/leaderboard/core-report, which logs it to
 * CloudWatch (the read function's log group, `"msg":"core-report"`). No
 * personal data: the kind, the flag mode, which part of the app, the mission
 * id, the TypeScript flight digest, the browser engine family and the first
 * difference (or the error message), truncated. Only production builds send;
 * at most MAX_REPORTS distinct reports per page load (the server rate-limits
 * per address too). Every report is counted (window.sendit.coreReports) and
 * was already logged with console.warn by the caller.
 */
import type { CoreReport } from '../leaderboard/api';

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

export function reportCore(r: Omit<CoreReport, 'browser'>): void {
  const body = coreReportBody(r, globalThis.navigator?.userAgent ?? '');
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
