import { describe, expect, it } from 'vitest';
import { browserFamily, coreReportBody, coreReports, reportCore } from './core-report';
import { coreMode, DEFAULT_CORE_MODE } from './core-flag';

describe('core-report', () => {
  it('sends the engine family, never the user agent', () => {
    expect(browserFamily('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1')).toBe('webkit');
    expect(browserFamily('Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36')).toBe('chromium');
    expect(browserFamily('Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0')).toBe('firefox');
    expect(browserFamily('curl/8')).toBe('other');
  });

  it('bounds and cleans the free text', () => {
    const b = coreReportBody({ kind: 'mismatch', mode: 'shadow', surface: 'replay', missionId: 'leo-1', digest: '0123456789abcdef', field: `é${'x'.repeat(300)}` }, 'Firefox/1');
    expect(b.field).toHaveLength(200);
    expect(b.field.startsWith('?x')).toBe(true);
    expect(Object.keys(b).sort()).toEqual(['browser', 'digest', 'field', 'kind', 'missionId', 'mode', 'surface']);
  });

  it('reports each distinct problem once, at most five per page', () => {
    for (let i = 0; i < 8; i++) for (let j = 0; j < 2; j++) reportCore({ kind: 'error', mode: 'on', surface: 'pool', missionId: null, digest: null, field: `e${i}` });
    expect({ sent: coreReports.sent, dropped: coreReports.dropped }).toEqual({ sent: 5, dropped: 3 });
  });

  it('the flag defaults to off outside production builds', () => {
    expect(DEFAULT_CORE_MODE).toBe(import.meta.env.PROD ? 'shadow' : 'off');
    expect(coreMode()).toBe(DEFAULT_CORE_MODE);
  });
});
