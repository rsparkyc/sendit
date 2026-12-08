import { describe, expect, it } from 'vitest';
import { BUILD, formatBuildTime } from './build-info';

describe('build stamp', () => {
  it('formats the ISO build time as minutes UTC', () => {
    expect(formatBuildTime('2026-12-07T18:43:12.345Z')).toBe('2026-12-07 18:43Z');
    expect(formatBuildTime('unknown')).toBe('unknown');
  });
  it('is injected by vite define', () => {
    expect(BUILD.sha).toMatch(/^([0-9a-f]{7}|dev)$/);
    expect(formatBuildTime(BUILD.time)).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}Z$/);
  });
});
