import { beforeEach, describe, expect, test, vi } from 'vitest';
import { getSessionReplays } from './getSessionReplays';

const { pagedRawQueryMock, clickhousePagedRawQueryMock, db } = vi.hoisted(() => ({
  pagedRawQueryMock: vi.fn(),
  clickhousePagedRawQueryMock: vi.fn(),
  db: { current: 'prisma' },
}));

vi.mock('@/lib/prisma', () => ({
  default: {
    pagedRawQuery: pagedRawQueryMock,
    parseFilters: () => ({
      filterQuery: '',
      cohortQuery: '',
      queryParams: {},
      joinSessionQuery: '',
    }),
  },
}));
vi.mock('@/lib/clickhouse', () => ({
  default: {
    pagedRawQuery: clickhousePagedRawQueryMock,
    parseFilters: () => ({ filterQuery: '', cohortQuery: '', queryParams: {} }),
  },
}));
vi.mock('@/lib/db', () => ({
  PRISMA: 'prisma',
  CLICKHOUSE: 'clickhouse',
  runQuery: (queries: Record<string, () => unknown>) => queries[db.current](),
}));

describe('getSessionReplays', () => {
  beforeEach(() => {
    db.current = 'prisma';
    pagedRawQueryMock.mockReset();
    pagedRawQueryMock.mockResolvedValue({ data: [], count: 0 });
    clickhousePagedRawQueryMock.mockReset();
    clickhousePagedRawQueryMock.mockResolvedValue({ data: [], count: 0 });
  });

  test('hides visits whose chunks are all known to have no human input', async () => {
    await getSessionReplays('website-1', {} as any);

    const sql = pagedRawQueryMock.mock.calls[0][0] as string;

    expect(sql).toMatch(/having bool_or\(coalesce\(sr\.has_interaction, true\)\)/);
    expect(sql).not.toContain('{{minDurationMs}}');
  });

  test('keeps the minimum duration filter alongside the interaction filter', async () => {
    await getSessionReplays('website-1', { minDuration: 5 } as any);

    const [sql, params] = pagedRawQueryMock.mock.calls[0];

    expect(sql).toMatch(/having bool_or\(coalesce\(sr\.has_interaction, true\)\)\s+and extract/);
    expect(params.minDurationMs).toBe(5000);
  });

  describe('sorting', () => {
    test('orders by newest recording when no sort is given', async () => {
      await getSessionReplays('website-1', {} as any);

      const [sql, , filters] = pagedRawQueryMock.mock.calls[0];

      expect(sql).toMatch(/order by "createdAt" desc\s*$/);
      expect(filters.orderBy).toBeUndefined();
    });

    test('orders by an allowed column, then newest recording', async () => {
      await getSessionReplays('website-1', { orderBy: 'duration', sortDescending: true } as any);

      const [sql, , filters] = pagedRawQueryMock.mock.calls[0];

      expect(sql).toContain('order by "duration" desc nulls last, "createdAt" desc');
      // pagedRawQuery would append a second order by.
      expect(filters.orderBy).toBeUndefined();
    });

    test('ignores a column that is not in the allow list', async () => {
      await getSessionReplays('website-1', { orderBy: '1; drop table session' } as any);

      const sql: string = pagedRawQueryMock.mock.calls[0][0];

      expect(sql).not.toContain('drop table');
      expect(sql).toMatch(/order by "createdAt" desc\s*$/);
    });

    test('uses unquoted aliases on clickhouse', async () => {
      db.current = 'clickhouse';
      await getSessionReplays('website-1', { orderBy: 'browser' } as any);

      const [sql, , filters] = clickhousePagedRawQueryMock.mock.calls[0];

      expect(sql).toContain('order by browser asc nulls last, createdAt desc');
      expect(filters.orderBy).toBeUndefined();
    });
  });

  describe('clickhouse entry page lookup', () => {
    const pagesSubquery = () => {
      const sql: string = clickhousePagedRawQueryMock.mock.calls[0][0];
      return sql.slice(sql.indexOf('argMin(concat(hostname, url_path)'), sql.indexOf(') pages'));
    };

    beforeEach(() => {
      db.current = 'clickhouse';
    });

    test('keeps the entry URL and page count columns', async () => {
      await getSessionReplays('website-1', {} as any);

      const sql: string = clickhousePagedRawQueryMock.mock.calls[0][0];

      expect(sql).toContain('argMin(concat(hostname, url_path), created_at) as entryUrl');
      expect(sql).toContain('count() as pageCount');
      expect(sql).toContain('any(pages.entryUrl) as entryUrl');
      expect(sql).toContain('toInt32(any(pages.pageCount)) as pageCount');
    });

    test('looks back one day before the date range for the entry pageview', async () => {
      await getSessionReplays('website-1', {} as any);

      const subquery = pagesSubquery();
      const pageviewFilter = subquery.slice(0, subquery.indexOf('visit_id in ('));

      expect(pageviewFilter).toContain('website_id = {websiteId:UUID}');
      expect(pageviewFilter).toContain('event_type = 1');
      expect(pageviewFilter).toContain('created_at >= {startDate:DateTime64} - interval 1 day');
      expect(pageviewFilter).not.toContain('between {startDate:DateTime64}');
    });

    test('limits the entry page lookup to visits with a replay in the date range', async () => {
      await getSessionReplays('website-1', {} as any);

      const subquery = pagesSubquery();
      const replayedVisits = subquery.slice(subquery.indexOf('visit_id in ('));

      expect(replayedVisits).toContain('from session_replay');
      expect(replayedVisits).toContain('website_id = {websiteId:UUID}');
      expect(replayedVisits).toContain(
        'created_at between {startDate:DateTime64} and {endDate:DateTime64}',
      );
    });
  });
});
