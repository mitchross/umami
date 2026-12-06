import clickhouse from '@/lib/clickhouse';
import { CLICKHOUSE, PRISMA, runQuery } from '@/lib/db';
import prisma from '@/lib/prisma';

const FUNCTION_NAME = 'getReplayUsage';

export interface ReplayUsage {
  chunks: number;
  /** Uncompressed JSON bytes of the visit's stored chunks. */
  bytes: number;
}

export async function getReplayUsage(websiteId: string, visitId: string): Promise<ReplayUsage> {
  return runQuery({
    [PRISMA]: () => relationalQuery(websiteId, visitId),
    [CLICKHOUSE]: () => clickhouseQuery(websiteId, visitId),
  });
}

async function relationalQuery(websiteId: string, visitId: string): Promise<ReplayUsage> {
  const { rawQuery } = prisma;

  // Chunks saved before raw_size existed count their compressed size.
  const [row] = await rawQuery(
    `
    select
      count(*)::int as "chunks",
      coalesce(sum(coalesce(raw_size, octet_length(events))), 0)::float8 as "bytes"
    from session_replay
    where website_id = {{websiteId::uuid}}
      and visit_id = {{visitId::uuid}}
    `,
    { websiteId, visitId },
    FUNCTION_NAME,
  );

  return { chunks: Number(row?.chunks ?? 0), bytes: Number(row?.bytes ?? 0) };
}

async function clickhouseQuery(websiteId: string, visitId: string): Promise<ReplayUsage> {
  const { rawQuery } = clickhouse;

  const [row] = await rawQuery<{ chunks: number | string; bytes: number | string }[]>(
    `
    select
      count() as chunks,
      sum(length(events)) as bytes
    from session_replay
    prewhere website_id = {websiteId:UUID}
      and visit_id = {visitId:UUID}
    `,
    { websiteId, visitId },
    FUNCTION_NAME,
  );

  return { chunks: Number(row?.chunks ?? 0), bytes: Number(row?.bytes ?? 0) };
}
