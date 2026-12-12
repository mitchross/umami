import clickhouse from '@/lib/clickhouse';
import { CLICKHOUSE, PRISMA, runQuery } from '@/lib/db';
import prisma from '@/lib/prisma';
import type { PageResult, QueryFilters, SessionReplaySummary } from '@/lib/types';

const FUNCTION_NAME = 'getSessionReplays';

// Each key is a select alias; only these reach the SQL, so orderBy is never raw input.
export const REPLAY_SORT_KEYS = [
  'entryUrl',
  'pageCount',
  'startedAt',
  'duration',
  'eventCount',
  'country',
  'browser',
  'os',
  'device',
  'createdAt',
] as const;

function getOrderQuery(filters: QueryFilters, quote: (alias: string) => string) {
  const { orderBy, sortDescending } = filters;
  const key = REPLAY_SORT_KEYS.find(k => k === orderBy);
  const latest = `${quote('createdAt')} desc`;

  if (!key) {
    return `order by ${latest}`;
  }

  return `order by ${quote(key)} ${sortDescending ? 'desc' : 'asc'} nulls last, ${latest}`;
}

export function getSessionReplays(
  ...args: [websiteId: string, filters: QueryFilters, sessionId?: string]
): Promise<PageResult<SessionReplaySummary[]>> {
  return runQuery({
    [PRISMA]: () => relationalQuery(...args),
    [CLICKHOUSE]: () => clickhouseQuery(...args),
  });
}

async function relationalQuery(websiteId: string, filters: QueryFilters, sessionId?: string) {
  const { pagedRawQuery, parseFilters } = prisma;
  const { search, minDuration } = filters;
  const minDurationMs = minDuration && minDuration > 0 ? minDuration * 1000 : undefined;
  const { filterQuery, cohortQuery, queryParams, joinSessionQuery } = parseFilters({
    ...filters,
    websiteId,
    search: search ? `%${search}%` : undefined,
  });

  const joinQuery =
    filterQuery || cohortQuery
      ? `join (select distinct website_event.website_id, website_event.session_id, website_event.visit_id
               from website_event
               ${joinSessionQuery}
               ${cohortQuery}
               where website_event.website_id = {{websiteId::uuid}}
                  and website_event.created_at between {{startDate}} and {{endDate}}
                  ${filterQuery}) website_event
        on website_event.website_id = sr.website_id
          and website_event.session_id = sr.session_id
          and website_event.visit_id = sr.visit_id`
      : '';

  const sessionFilter = sessionId ? 'and sr.session_id = {{sessionId::uuid}}' : '';

  const searchQuery = search
    ? `and (session.distinct_id ilike {{search}}
           or session.city ilike {{search}}
           or session.browser ilike {{search}}
           or session.os ilike {{search}}
           or session.device ilike {{search}}
           or exists (select 1 from website_event we
                      where we.website_id = sr.website_id
                        and we.visit_id = sr.visit_id
                        and we.url_path ilike {{search}}))`
    : '';

  // Hide visits where every chunk is known to have no human input; null (older rows) counts as unknown and stays.
  const havingQuery = `having bool_or(coalesce(sr.has_interaction, true))
    ${minDurationMs ? 'and extract(epoch from max(sr.ended_at) - min(sr.started_at)) * 1000 >= {{minDurationMs}}' : ''}`;

  return pagedRawQuery(
    `
    select
      sr.visit_id as "id",
      sr.session_id as "sessionId",
      sr.website_id as "websiteId",
      session.browser,
      session.os,
      session.device,
      session.country,
      session.city,
      sum(sr.event_count) as "eventCount",
      count(sr.replay_id) as "chunkCount",
      min(sr.started_at) as "startedAt",
      max(sr.ended_at) as "endedAt",
      (extract(epoch from max(sr.ended_at) - min(sr.started_at)) * 1000)::bigint as "duration",
      max(sr.created_at) as "createdAt",
      (select concat(we.hostname, we.url_path) from website_event we
        where we.website_id = sr.website_id and we.visit_id = sr.visit_id and we.event_type = 1
        order by we.created_at limit 1) as "entryUrl",
      (select count(*) from website_event we
        where we.website_id = sr.website_id and we.visit_id = sr.visit_id and we.event_type = 1)::int as "pageCount"
    from session_replay sr
    join session on session.session_id = sr.session_id
      and session.website_id = sr.website_id
    ${joinQuery}
    where sr.website_id = {{websiteId::uuid}}
      and sr.created_at between {{startDate}} and {{endDate}}
    ${sessionFilter}
    ${searchQuery}
    group by sr.visit_id,
      sr.session_id,
      sr.website_id,
      session.browser,
      session.os,
      session.device,
      session.country,
      session.city
    ${havingQuery}
    ${getOrderQuery(filters, alias => `"${alias}"`)}
    `,
    { ...queryParams, sessionId, minDurationMs },
    // The query orders itself; pagedRawQuery would append a second order by.
    { ...filters, orderBy: undefined },
    FUNCTION_NAME,
  );
}

async function clickhouseQuery(websiteId: string, filters: QueryFilters, sessionId?: string) {
  const { pagedRawQuery, parseFilters } = clickhouse;
  const { search, minDuration } = filters;
  const minDurationMs = minDuration && minDuration > 0 ? minDuration * 1000 : undefined;
  const { queryParams, cohortQuery, filterQuery } = parseFilters({
    ...filters,
    websiteId,
  });

  const sessionFilter = sessionId ? 'and session_replay.session_id = {sessionId:UUID}' : '';

  const searchQuery = search
    ? `and ((positionCaseInsensitive(distinct_id, {search:String}) > 0)
           or (positionCaseInsensitive(city, {search:String}) > 0)
           or (positionCaseInsensitive(browser, {search:String}) > 0)
           or (positionCaseInsensitive(os, {search:String}) > 0)
           or (positionCaseInsensitive(device, {search:String}) > 0)
           or (positionCaseInsensitive(url_path, {search:String}) > 0))`
    : '';

  const havingQuery = minDurationMs
    ? `having toInt64(toUnixTimestamp64Milli(max(session_replay.ended_at)) - toUnixTimestamp64Milli(min(session_replay.started_at))) >= {minDurationMs:Int64}`
    : '';

  return pagedRawQuery(
    // The pages subquery looks back a day so visits that began before the range keep their
    // entry page, and only scans visits that have a replay in the range.
    `
    select
      session_replay.visit_id as id,
      session_replay.session_id as sessionId,
      session_replay.website_id as websiteId,
      website_event.browser,
      website_event.os,
      website_event.device,
      website_event.country,
      website_event.city,
      sum(session_replay.event_count) as eventCount,
      count(session_replay.replay_id) as chunkCount,
      min(session_replay.started_at) as startedAt,
      max(session_replay.ended_at) as endedAt,
      toInt64(toUnixTimestamp64Milli(max(session_replay.ended_at)) - toUnixTimestamp64Milli(min(session_replay.started_at))) as duration,
      max(session_replay.created_at) as createdAt,
      any(pages.entryUrl) as entryUrl,
      toInt32(any(pages.pageCount)) as pageCount
    from session_replay
    left join (
      select visit_id,
        argMin(concat(hostname, url_path), created_at) as entryUrl,
        count() as pageCount
      from website_event
      where website_id = {websiteId:UUID}
        and event_type = 1
        and created_at >= {startDate:DateTime64} - interval 1 day
        and visit_id in (
          select visit_id
          from session_replay
          where website_id = {websiteId:UUID}
            and created_at between {startDate:DateTime64} and {endDate:DateTime64}
        )
      group by visit_id
    ) pages
    on pages.visit_id = session_replay.visit_id
    join (
      select distinct website_id, session_id, visit_id, browser, os, device, country, city
      from website_event
      ${cohortQuery}
      where website_id = {websiteId:UUID}
        and created_at between {startDate:DateTime64} and {endDate:DateTime64}
        ${filterQuery}
        ${searchQuery}
    ) website_event
    on website_event.session_id = session_replay.session_id
      and website_event.website_id = session_replay.website_id
      and website_event.visit_id = session_replay.visit_id
    where session_replay.website_id = {websiteId:UUID}
        and session_replay.created_at between {startDate:DateTime64} and {endDate:DateTime64}
    ${sessionFilter}
    group by session_replay.visit_id, session_replay.session_id, session_replay.website_id, website_event.browser, website_event.os, website_event.device, website_event.country, website_event.city
    ${havingQuery}
    ${getOrderQuery(filters, alias => alias)}
    `,
    { ...queryParams, sessionId, minDurationMs },
    { ...filters, orderBy: undefined },
    FUNCTION_NAME,
  );
}
