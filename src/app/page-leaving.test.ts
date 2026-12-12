import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STAY_MS, onPageLeaving, pageLeaving, pageLifecycle } from './page-leaving';
import { coreReports, reportCore } from './core-report';

describe('page leaving (#104)', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { pageLifecycle('pageshow'); vi.useRealTimers(); });

  it('is set from beforeunload, when the browser cuts the loads off, not only from pagehide', () => {
    expect(pageLeaving()).toBe(false);
    pageLifecycle('beforeunload');
    expect(pageLeaving()).toBe(true);
    pageLifecycle('pagehide');
    vi.advanceTimersByTime(10 * STAY_MS);
    expect(pageLeaving()).toBe(true); // pagehide: for good, until the page is shown again
    pageLifecycle('pageshow');
    expect(pageLeaving()).toBe(false);
  });

  it('clears itself when the navigation did not happen', () => {
    pageLifecycle('beforeunload');
    vi.advanceTimersByTime(STAY_MS - 1);
    expect(pageLeaving()).toBe(true);
    vi.advanceTimersByTime(1);
    expect(pageLeaving()).toBe(false);
  });

  it('tells its listeners once per leaving', () => {
    let n = 0;
    onPageLeaving(() => n++);
    pageLifecycle('beforeunload');
    pageLifecycle('pagehide');
    expect(n).toBe(1);
    pageLifecycle('pageshow');
    pageLifecycle('pagehide');
    expect(n).toBe(2);
  });

  it('no core report is made for a failure after the page started being left', () => {
    const before = { sent: coreReports.sent, dropped: coreReports.dropped, recent: coreReports.recent.length };
    pageLifecycle('beforeunload');
    reportCore({ surface: 'replay', missionId: 'm', field: 'the physics engine (Rust core) did not load: Load failed' });
    pageLifecycle('pagehide');
    reportCore({ surface: 'pool', missionId: null, field: 'the physics engine (Rust core) did not load: Load failed' });
    expect({ sent: coreReports.sent, dropped: coreReports.dropped, recent: coreReports.recent.length }).toEqual(before);
    // The same failure in a page that is staying is reported (it was not marked as seen while leaving).
    pageLifecycle('pageshow');
    reportCore({ surface: 'replay', missionId: 'm', field: 'the physics engine (Rust core) did not load: Load failed' });
    expect(coreReports.sent).toBe(before.sent + 1);
  });
});
