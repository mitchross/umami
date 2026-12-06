import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const { writeRawQueryMock, relationalOnly } = vi.hoisted(() => ({
  writeRawQueryMock: vi.fn(),
  relationalOnly: { current: true },
}));

vi.mock('@/lib/prisma', () => ({ default: { writeRawQuery: writeRawQueryMock } }));
vi.mock('@/lib/db', () => ({ isRelationalOnly: () => relationalOnly.current }));

import { deleteExpiredReplays } from './replay-retention';

beforeEach(() => {
  writeRawQueryMock.mockReset();
  relationalOnly.current = true;
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe('deleteExpiredReplays', () => {
  test('deletes by server insert time and keeps saved replays', async () => {
    writeRawQueryMock.mockResolvedValueOnce([{ count: 3 }]);

    const deleted = await deleteExpiredReplays(30, new Date('2026-12-31T00:00:00Z'));
    const [sql, params] = writeRawQueryMock.mock.calls[0];

    expect(deleted).toBe(3);
    expect(params.cutoff).toEqual(new Date('2026-12-01T00:00:00Z'));
    expect(sql).toContain('r.created_at < {{cutoff::timestamptz}}');
    expect(sql).toContain('from session_replay_saved s');
    // Hidden chunks without human input are not exempt.
    expect(sql).not.toContain('has_interaction');
  });

  test('keeps deleting in batches until a batch is short', async () => {
    writeRawQueryMock
      .mockResolvedValueOnce([{ count: 5000 }])
      .mockResolvedValueOnce([{ count: 5000 }])
      .mockResolvedValueOnce([{ count: 12 }]);

    expect(await deleteExpiredReplays(30)).toBe(10_012);
    expect(writeRawQueryMock).toHaveBeenCalledTimes(3);
  });

  test('stops after a bounded number of batches per run', async () => {
    writeRawQueryMock.mockResolvedValue([{ count: 5000 }]);

    expect(await deleteExpiredReplays(30)).toBe(500_000);
    expect(writeRawQueryMock).toHaveBeenCalledTimes(100);
  });
});

describe('startReplayRetention', () => {
  async function load() {
    vi.resetModules();
    return import('./replay-retention');
  }

  test('does not start when REPLAY_RETENTION_DAYS is 0', async () => {
    vi.stubEnv('REPLAY_RETENTION_DAYS', '0');
    const { startReplayRetention } = await load();

    expect(startReplayRetention()).toBe(false);
  });

  test('does not start without relational storage', async () => {
    relationalOnly.current = false;
    const { startReplayRetention } = await load();

    expect(startReplayRetention()).toBe(false);
  });

  test('starts once and runs after the first delay', async () => {
    vi.useFakeTimers();
    vi.stubEnv('REPLAY_RETENTION_DAYS', '7');
    writeRawQueryMock.mockResolvedValue([{ count: 0 }]);
    const { startReplayRetention } = await load();

    expect(startReplayRetention()).toBe(true);
    expect(startReplayRetention()).toBe(false);
    expect(writeRawQueryMock).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(5 * 60 * 1000);

    expect(writeRawQueryMock).toHaveBeenCalledTimes(1);
  });
});
