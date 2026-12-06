import { beforeEach, describe, expect, test, vi } from 'vitest';
import { saveRecording } from './saveRecording';

const { createMock, executeRawMock, queryRawMock, transactionMock, committed } = vi.hoisted(() => ({
  createMock: vi.fn(),
  executeRawMock: vi.fn(),
  queryRawMock: vi.fn(),
  transactionMock: vi.fn(),
  committed: { current: false },
}));

const tx = {
  sessionReplay: { create: createMock },
  $executeRaw: executeRawMock,
  $executeRawUnsafe: vi.fn(),
  $queryRaw: queryRawMock,
};

vi.mock('@/lib/prisma', () => ({
  default: { client: { sessionReplay: { create: createMock } }, transaction: transactionMock },
  getSchema: () => undefined,
}));
vi.mock('@/lib/clickhouse', () => ({ default: {} }));
vi.mock('@/lib/kafka', () => ({ default: {} }));
vi.mock('@/lib/db', () => ({
  PRISMA: 'prisma',
  CLICKHOUSE: 'clickhouse',
  runQuery: (queries: Record<string, () => unknown>) => queries.prisma(),
}));

const events = [{ type: 3, timestamp: 1 }];
const size = JSON.stringify(events).length;
const args = {
  websiteId: 'w',
  sessionId: 's',
  visitId: 'v',
  chunkIndex: 1,
  events,
  eventCount: 1,
  startedAt: new Date(0),
  endedAt: new Date(0),
};
const limits = { maxChunks: 2, maxBytes: 1000 };

function usage(chunks: number, bytes: number) {
  queryRawMock.mockResolvedValue([{ chunks, bytes }]);
}

describe('saveRecording', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    committed.current = false;
    createMock.mockResolvedValue({});
    // Commits only when the callback resolves, like a real transaction.
    transactionMock.mockImplementation(async (fn: (t: typeof tx) => Promise<unknown>) => {
      const result = await fn(tx);
      committed.current = true;
      return result;
    });
  });

  test('stores the uncompressed size without a transaction when limits are off', async () => {
    expect(await saveRecording(args)).toBe(true);
    expect(createMock.mock.calls[0][0].data.rawSize).toBe(size);
    expect(transactionMock).not.toHaveBeenCalled();
  });

  test('recounts under a per-visit lock after the insert and commits within the limits', async () => {
    usage(2, 500);

    expect(await saveRecording({ ...args, limits })).toBe(true);
    expect(committed.current).toBe(true);
    expect(createMock.mock.invocationCallOrder[0]).toBeLessThan(
      executeRawMock.mock.invocationCallOrder[0],
    );
    expect(executeRawMock.mock.invocationCallOrder[0]).toBeLessThan(
      queryRawMock.mock.invocationCallOrder[0],
    );
    expect(executeRawMock.mock.calls[0][0].join('?')).toContain('pg_advisory_xact_lock');
    expect(executeRawMock.mock.calls[0][1]).toBe('v');
    // Legacy chunks without raw_size count their compressed size, as in the pre-check.
    expect(queryRawMock.mock.calls[0][0].join('?')).toContain(
      'coalesce(raw_size, octet_length(events))',
    );
  });

  test('rolls back when a concurrent upload took the visit past the chunk limit', async () => {
    usage(3, 500);

    expect(await saveRecording({ ...args, limits })).toBe(false);
    expect(committed.current).toBe(false);
  });

  test('rolls back when the visit is past the byte limit', async () => {
    usage(1, 1000 + size);

    expect(await saveRecording({ ...args, limits })).toBe(false);
    expect(committed.current).toBe(false);
  });

  test('rethrows database errors so the chunk is not reported as dropped', async () => {
    queryRawMock.mockRejectedValue(new Error('connection lost'));

    await expect(saveRecording({ ...args, limits })).rejects.toThrow('connection lost');
    expect(committed.current).toBe(false);
  });
});
