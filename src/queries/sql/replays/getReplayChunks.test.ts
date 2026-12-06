import { beforeEach, describe, expect, test, vi } from 'vitest';
import { getReplayChunks } from './getReplayChunks';

const { rawQueryMock, clickhouseRawQueryMock, db } = vi.hoisted(() => ({
  rawQueryMock: vi.fn(),
  clickhouseRawQueryMock: vi.fn(),
  db: { current: 'prisma' },
}));

vi.mock('@/lib/prisma', () => ({ default: { rawQuery: rawQueryMock } }));
vi.mock('@/lib/clickhouse', () => ({ default: { rawQuery: clickhouseRawQueryMock } }));
vi.mock('@/lib/db', () => ({
  PRISMA: 'prisma',
  CLICKHOUSE: 'clickhouse',
  runQuery: (queries: Record<string, () => unknown>) => queries[db.current](),
}));

describe('getReplayChunks limit', () => {
  beforeEach(() => {
    db.current = 'prisma';
    rawQueryMock.mockReset().mockResolvedValue([]);
    clickhouseRawQueryMock.mockReset().mockResolvedValue([]);
  });

  test('has no limit by default', async () => {
    await getReplayChunks('w', 'v');

    expect(rawQueryMock.mock.calls[0][0]).not.toMatch(/\blimit\b/);
  });

  test('limits the earliest chunks in postgres', async () => {
    await getReplayChunks('w', 'v', { limit: 20 });

    const [sql, params] = rawQueryMock.mock.calls[0];

    expect(sql).toMatch(/order by chunk_index asc\s+limit \{\{limit\}\}/);
    expect(params.limit).toBe(20);
  });

  test('limits the earliest chunks in clickhouse', async () => {
    db.current = 'clickhouse';
    await getReplayChunks('w', 'v', { limit: 20 });

    const [sql, params] = clickhouseRawQueryMock.mock.calls[0];

    expect(sql).toMatch(/order by chunk_index asc\s+limit \{limit:UInt32\}/);
    expect(params.limit).toBe(20);
  });
});
