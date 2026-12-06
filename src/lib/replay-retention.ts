import { serializeError } from 'serialize-error';
import { isRelationalOnly } from '@/lib/db';
import prisma from '@/lib/prisma';
import { getReplayRetentionDays } from '@/lib/replay-limits';

const BATCH_SIZE = 5000;
// Bounds one run; anything left is picked up by the next run.
const MAX_BATCHES_PER_RUN = 100;
const FIRST_RUN_DELAY_MS = 5 * 60 * 1000;
const RUN_INTERVAL_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Deletes replay chunks stored more than `days` days ago, including chunks hidden from the list
 * because they have no human input. Visits saved in the replay list are kept.
 */
export async function deleteExpiredReplays(days: number, now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - days * DAY_MS);
  let total = 0;

  for (let batch = 0; batch < MAX_BATCHES_PER_RUN; batch++) {
    const [row] = await prisma.writeRawQuery(
      `
      with deleted as (
        delete from session_replay
        where replay_id in (
          select r.replay_id
          from session_replay r
          where r.created_at < {{cutoff::timestamptz}}
            and not exists (
              select 1
              from session_replay_saved s
              where s.website_id = r.website_id
                and s.visit_id = r.visit_id
            )
          limit {{batchSize}}
        )
        returning 1
      )
      select count(*)::int as "count" from deleted
      `,
      { cutoff, batchSize: BATCH_SIZE },
      'deleteExpiredReplays',
    );

    const deleted = Number(row?.count ?? 0);

    total += deleted;

    if (deleted < BATCH_SIZE) {
      break;
    }
  }

  return total;
}

let started = false;
let running = false;

async function runRetention(days: number) {
  if (running) return;

  running = true;

  try {
    const deleted = await deleteExpiredReplays(days);

    if (deleted > 0) {
      // eslint-disable-next-line no-console
      console.log(`Replay retention: deleted ${deleted} chunks older than ${days} days.`);
    }
  } catch (e) {
    // eslint-disable-next-line no-console
    console.log('Replay retention failed', serializeError(e));
  } finally {
    running = false;
  }
}

/** Starts the hourly replay cleanup. Postgres only; REPLAY_RETENTION_DAYS=0 turns it off. */
export function startReplayRetention(): boolean {
  const days = getReplayRetentionDays();

  if (started || !(days > 0) || !isRelationalOnly()) {
    return false;
  }

  started = true;
  setTimeout(() => runRetention(days), FIRST_RUN_DELAY_MS).unref?.();
  setInterval(() => runRetention(days), RUN_INTERVAL_MS).unref?.();

  return true;
}
