import { beforeEach, describe, expect, test, vi } from 'vitest';
import { saveRecording } from './saveRecording';

const { createMock, deleteManyMock, getReplayUsageMock } = vi.hoisted(() => ({
  createMock: vi.fn(),
  deleteManyMock: vi.fn(),
  getReplayUsageMock: vi.fn(),
}));

vi.mock('@/lib/prisma', () => ({
  default: { client: { sessionReplay: { create: createMock, deleteMany: deleteManyMock } } },
}));
vi.mock('@/lib/clickhouse', () => ({ default: {} }));
vi.mock('@/lib/kafka', () => ({ default: {} }));
vi.mock('@/lib/db', () => ({
  PRISMA: 'prisma',
  CLICKHOUSE: 'clickhouse',
  runQuery: (queries: Record<string, () => unknown>) => queries.prisma(),
}));
vi.mock('./getReplayUsage', () => ({ getReplayUsage: getReplayUsageMock }));

const events = [{ type: 3, timestamp: 1 }];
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

describe('saveRecording', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    createMock.mockResolvedValue({});
  });

  test('stores the uncompressed size', async () => {
    expect(await saveRecording(args)).toBe(true);
    expect(createMock.mock.calls[0][0].data.rawSize).toBe(JSON.stringify(events).length);
    expect(getReplayUsageMock).not.toHaveBeenCalled();
  });

  test('keeps the chunk when the recount is within the limits', async () => {
    getReplayUsageMock.mockResolvedValue({ chunks: 2, bytes: 500 });

    expect(await saveRecording({ ...args, limits })).toBe(true);
    expect(getReplayUsageMock).toHaveBeenCalledWith('w', 'v', { primary: true });
    expect(deleteManyMock).not.toHaveBeenCalled();
  });

  test('removes the chunk when a concurrent upload took the visit over', async () => {
    getReplayUsageMock.mockResolvedValue({ chunks: 3, bytes: 500 });

    expect(await saveRecording({ ...args, limits })).toBe(false);

    const { id } = createMock.mock.calls[0][0].data;

    expect(deleteManyMock).toHaveBeenCalledWith({ where: { id } });
  });

  test('removes the chunk when the recount is over the byte limit', async () => {
    getReplayUsageMock.mockResolvedValue({ chunks: 1, bytes: 1001 });

    expect(await saveRecording({ ...args, limits })).toBe(false);
    expect(deleteManyMock).toHaveBeenCalled();
  });
});
