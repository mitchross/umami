import clickhouse from '@/lib/clickhouse';
import { CLICKHOUSE, PRISMA, runQuery } from '@/lib/db';
import prisma from '@/lib/prisma';

const FUNCTION_NAME = 'getReplayStartTimes';

/** Returns when each replay (by visit ID) started. Replays without chunks are left out. */
export async function getReplayStartTimes(
  websiteId: string,
  visitIds: string[],
): Promise<Record<string, string | Date>> {
  if (!visitIds.length) {
    return {};
  }

  const rows: { visitId: string; startedAt: string | Date }[] = await runQuery({
    [PRISMA]: () => relationalQuery(websiteId, visitIds),
    [CLICKHOUSE]: () => clickhouseQuery(websiteId, visitIds),
  });

  return Object.fromEntries(rows.map(({ visitId, startedAt }) => [visitId, startedAt]));
}

async function relationalQuery(websiteId: string, visitIds: string[]) {
  const { rawQuery } = prisma;

  return rawQuery(
    `
    select sr.visit_id as "visitId", min(sr.started_at) as "startedAt"
    from session_replay sr
    where sr.website_id = {{websiteId::uuid}}
      and sr.visit_id = any({{visitIds}}::uuid[])
    group by sr.visit_id
    `,
    { websiteId, visitIds },
    FUNCTION_NAME,
  );
}

async function clickhouseQuery(websiteId: string, visitIds: string[]) {
  const { rawQuery } = clickhouse;

  return rawQuery(
    `
    select visit_id as visitId, min(started_at) as startedAt
    from session_replay
    where website_id = {websiteId:UUID}
      and visit_id in {visitIds:Array(UUID)}
    group by visit_id
    `,
    { websiteId, visitIds },
    FUNCTION_NAME,
  );
}
