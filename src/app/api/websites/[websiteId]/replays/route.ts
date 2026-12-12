import { z } from 'zod';
import { isRelationalOnly } from '@/lib/db';
import { getQueryFilters, parseRequest } from '@/lib/request';
import { json, unauthorized } from '@/lib/response';
import {
  filterParams,
  pagingParams,
  replayParams,
  searchParams,
  sortingParams,
  withDateRange,
} from '@/lib/schema';
import { canDeleteWebsite, canViewAuthenticatedWebsite } from '@/permissions';
import { getReplayDistinctIds, getSessionReplays, REPLAY_SORT_KEYS } from '@/queries/sql';

export async function GET(
  request: Request,
  { params }: { params: Promise<{ websiteId: string }> },
) {
  const schema = withDateRange({
    ...filterParams,
    ...replayParams,
    ...pagingParams,
    ...searchParams,
    ...sortingParams,
    orderBy: z.enum(REPLAY_SORT_KEYS).optional(),
  });

  const { auth, query, error } = await parseRequest(request, schema);

  if (error) {
    return error();
  }

  const { websiteId } = await params;

  if (!(await canViewAuthenticatedWebsite(auth, websiteId))) {
    return unauthorized();
  }

  const filters = await getQueryFilters(query, websiteId);

  const data = await getSessionReplays(websiteId, filters);
  const distinctIds = await getReplayDistinctIds(
    websiteId,
    data.data.map(({ id }) => id),
  );

  const canDelete = isRelationalOnly() && (await canDeleteWebsite(auth, websiteId));

  return json({
    ...data,
    canDelete,
    data: data.data.map(row => ({ ...row, distinctIds: distinctIds[row.id] })),
  });
}
