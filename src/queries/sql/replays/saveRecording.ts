import { gzipSync } from 'node:zlib';
import clickhouse from '@/lib/clickhouse';
import { uuid } from '@/lib/crypto';
import { CLICKHOUSE, PRISMA, runQuery } from '@/lib/db';
import kafka from '@/lib/kafka';
import prisma from '@/lib/prisma';
import { isOverReplayVisitLimit, type ReplayVisitLimits } from '@/lib/replay-limits';
import { getReplayUsage } from './getReplayUsage';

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
  /** Per-visit limits to enforce after the insert. */
  limits?: ReplayVisitLimits;
}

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
  const compressed = gzipSync(raw);
  const id = uuid();
  const size = rawSize ?? raw.length;

  await prisma.client.sessionReplay.create({
    data: {
      id,
      websiteId,
      sessionId,
      visitId,
      chunkIndex,
      events: compressed as any,
      eventCount,
      hasInteraction,
      rawSize: size,
      startedAt,
      endedAt,
    },
  });

  if (!limits || (limits.maxChunks <= 0 && limits.maxBytes <= 0)) {
    return true;
  }

  // Concurrent uploads can all pass the caller's check, so recount after the insert and remove
  // this chunk if the visit is now over. Each chunk is counted after it is committed, so the last
  // count sees every chunk that stays, and the chunks that stay are within the limits.
  const usage = await getReplayUsage(websiteId, visitId, { primary: true });
  const others = { chunks: usage.chunks - 1, bytes: usage.bytes - size };

  if (isOverReplayVisitLimit(others, size, limits)) {
    await prisma.client.sessionReplay.deleteMany({ where: { id } });

    return false;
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
