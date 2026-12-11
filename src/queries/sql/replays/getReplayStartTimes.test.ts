import { beforeEach, describe, expect, test, vi } from 'vitest';
import { getReplayStartTimes } from './getReplayStartTimes';

const { prismaRawQueryMock, clickhouseRawQueryMock, db } = vi.hoisted(() => ({
  prismaRawQueryMock: vi.fn(),
  clickhouseRawQueryMock: vi.fn(),
  db: { current: 'prisma' },
}));

vi.mock('@/lib/prisma', () => ({ default: { rawQuery: prismaRawQueryMock } }));
vi.mock('@/lib/clickhouse', () => ({ default: { rawQuery: clickhouseRawQueryMock } }));
vi.mock('@/lib/db', () => ({
  PRISMA: 'prisma',
  CLICKHOUSE: 'clickhouse',
  runQuery: (queries: Record<string, () => unknown>) => queries[db.current](),
}));

describe('getReplayStartTimes', () => {
  beforeEach(() => {
    db.current = 'prisma';
    prismaRawQueryMock.mockReset();
    clickhouseRawQueryMock.mockReset();
  });

  test('skips the query when there are no visits', async () => {
    expect(await getReplayStartTimes('website-1', [])).toEqual({});
    expect(prismaRawQueryMock).not.toHaveBeenCalled();
  });

  test('maps each visit to its earliest chunk start', async () => {
    const startedAt = new Date('2026-12-10T19:30:00Z');
    prismaRawQueryMock.mockResolvedValue([{ visitId: 'visit-1', startedAt }]);

    expect(await getReplayStartTimes('website-1', ['visit-1', 'visit-2'])).toEqual({
      'visit-1': startedAt,
    });

    const [sql, params] = prismaRawQueryMock.mock.calls[0];
    expect(sql).toContain('min(sr.started_at)');
    expect(params).toEqual({ websiteId: 'website-1', visitIds: ['visit-1', 'visit-2'] });
  });

  test('uses the ClickHouse query when ClickHouse is enabled', async () => {
    db.current = 'clickhouse';
    clickhouseRawQueryMock.mockResolvedValue([
      { visitId: 'visit-1', startedAt: '2026-12-10 19:30:00.000000' },
    ]);

    expect(await getReplayStartTimes('website-1', ['visit-1'])).toEqual({
      'visit-1': '2026-12-10 19:30:00.000000',
    });
    expect(clickhouseRawQueryMock.mock.calls[0][0]).toContain('min(started_at)');
    expect(prismaRawQueryMock).not.toHaveBeenCalled();
  });
});
