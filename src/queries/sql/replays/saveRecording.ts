import { gzipSync } from 'node:zlib';
import clickhouse from '@/lib/clickhouse';
import { uuid } from '@/lib/crypto';
import { CLICKHOUSE, PRISMA, runQuery } from '@/lib/db';
import kafka from '@/lib/kafka';
import prisma, { getSchema } from '@/lib/prisma';
import { isOverReplayVisitLimit, type ReplayVisitLimits } from '@/lib/replay-limits';

export interface SaveRecordingArgs {
  websiteId: string;
  sessionId: string;
  visitId: string;
  chunkIndex: number;
  events: any[];
  eventCount: number;
  hasInteraction?: boolean;
  /** Uncompressed JSON size of `events` in bytes. */
  rawSize?: number;
  startedAt: Date;
  endedAt: Date;
  /** Per-visit limits, checked again inside the insert's transaction. */
  limits?: ReplayVisitLimits;
}

class ReplayLimitError extends Error {}

/** Returns false when the chunk was not kept because the visit is over its limits. */
export async function saveRecording(args: SaveRecordingArgs): Promise<boolean> {
  return runQuery({
    [PRISMA]: () => relationalQuery(args),
    [CLICKHOUSE]: () => clickhouseQuery(args),
  });
}

async function relationalQuery({
  websiteId,
  sessionId,
  visitId,
  chunkIndex,
  events,
  eventCount,
  hasInteraction,
  rawSize,
  startedAt,
  endedAt,
  limits,
}: SaveRecordingArgs) {
  const raw = Buffer.from(JSON.stringify(events), 'utf-8');
  const size = rawSize ?? raw.length;
  const data = {
    id: uuid(),
    websiteId,
    sessionId,
    visitId,
    chunkIndex,
    events: gzipSync(raw) as any,
    eventCount,
    hasInteraction,
    rawSize: size,
    startedAt,
    endedAt,
  };

  if (!limits || (limits.maxChunks <= 0 && limits.maxBytes <= 0)) {
    await prisma.client.sessionReplay.create({ data });

    return true;
  }

  // Concurrent uploads can all pass the caller's check, so recount inside the insert's transaction.
  // The per-visit lock makes each recount see every chunk committed before it; over the limit, the
  // transaction rolls back and the chunk is not kept.
  const transaction = prisma.transaction as <T>(input: (tx: any) => Promise<T>) => Promise<T>;

  try {
    await transaction(async tx => {
      await tx.sessionReplay.create({ data });
      await tx.$executeRaw`select pg_advisory_xact_lock(hashtextextended(${visitId}, 0))`;

      const schema = getSchema();

      if (schema) {
        await tx.$executeRawUnsafe(`set local search_path to "${schema}"`);
      }

      // Same accounting as getReplayUsage: chunks saved before raw_size existed count their
      // compressed size.
      const [usage] = await tx.$queryRaw`
        select
          count(*)::int as "chunks",
          coalesce(sum(coalesce(raw_size, octet_length(events))), 0)::float8 as "bytes"
        from session_replay
        where website_id = ${websiteId}::uuid
          and visit_id = ${visitId}::uuid
      `;
      const others = {
        chunks: Number(usage?.chunks ?? 0) - 1,
        bytes: Number(usage?.bytes ?? 0) - size,
      };

      if (isOverReplayVisitLimit(others, size, limits)) {
        throw new ReplayLimitError();
      }
    });
  } catch (e) {
    if (e instanceof ReplayLimitError) {
      return false;
    }

    throw e;
  }

  return true;
}

async function clickhouseQuery({
  websiteId,
  sessionId,
  visitId,
  chunkIndex,
  events,
  eventCount,
  startedAt,
  endedAt,
}: SaveRecordingArgs) {
  const { insert, getUTCString } = clickhouse;
  const { sendMessage } = kafka;

  const message = {
    replay_id: uuid(),
    website_id: websiteId,
    session_id: sessionId,
    visit_id: visitId,
    chunk_index: chunkIndex,
    events: JSON.stringify(events),
    event_count: eventCount,
    started_at: getUTCString(startedAt),
    ended_at: getUTCString(endedAt),
  };

  if (kafka.enabled) {
    await sendMessage('session_replay', message);
  } else {
    await insert('session_replay', [message]);
  }

  return true;
}
