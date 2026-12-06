import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  DEFAULT_REPLAY_RETENTION_DAYS,
  getReplayRetentionDays,
  getReplayVisitLimits,
  isOverReplayVisitLimit,
} from './replay-limits';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('getReplayVisitLimits', () => {
  test('defaults to 1000 chunks and 50 MB', () => {
    vi.stubEnv('REPLAY_MAX_VISIT_CHUNKS', '');
    vi.stubEnv('REPLAY_MAX_VISIT_MB', '');

    expect(getReplayVisitLimits()).toEqual({ maxChunks: 1000, maxBytes: 50_000_000 });
  });

  test('reads overrides, including 0 to turn a limit off', () => {
    vi.stubEnv('REPLAY_MAX_VISIT_CHUNKS', '0');
    vi.stubEnv('REPLAY_MAX_VISIT_MB', '2.5');

    expect(getReplayVisitLimits()).toEqual({ maxChunks: 0, maxBytes: 2_500_000 });
  });

  test('ignores invalid values', () => {
    vi.stubEnv('REPLAY_MAX_VISIT_CHUNKS', 'lots');
    vi.stubEnv('REPLAY_MAX_VISIT_MB', '-1');

    expect(getReplayVisitLimits()).toEqual({ maxChunks: 1000, maxBytes: 50_000_000 });
  });
});

describe('getReplayRetentionDays', () => {
  test('defaults to 30 days and accepts 0', () => {
    vi.stubEnv('REPLAY_RETENTION_DAYS', '');
    expect(getReplayRetentionDays()).toBe(DEFAULT_REPLAY_RETENTION_DAYS);

    vi.stubEnv('REPLAY_RETENTION_DAYS', '0');
    expect(getReplayRetentionDays()).toBe(0);
  });
});

describe('isOverReplayVisitLimit', () => {
  const limits = { maxChunks: 3, maxBytes: 100 };

  test('allows chunks under both limits', () => {
    expect(isOverReplayVisitLimit({ chunks: 2, bytes: 50 }, 50, limits)).toBe(false);
  });

  test('drops a chunk once the visit has the maximum number of chunks', () => {
    expect(isOverReplayVisitLimit({ chunks: 3, bytes: 0 }, 1, limits)).toBe(true);
  });

  test('drops a chunk that would take the visit past the byte limit', () => {
    expect(isOverReplayVisitLimit({ chunks: 0, bytes: 60 }, 41, limits)).toBe(true);
  });

  test('a limit of 0 is off', () => {
    expect(
      isOverReplayVisitLimit({ chunks: 10_000, bytes: 1e12 }, 1, { maxChunks: 0, maxBytes: 0 }),
    ).toBe(false);
  });
});
