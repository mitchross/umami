// Limits on stored session replays. Each can be set by an environment variable; 0 turns it off.

export const DEFAULT_REPLAY_MAX_VISIT_CHUNKS = 1000;
export const DEFAULT_REPLAY_MAX_VISIT_MB = 50;
export const DEFAULT_REPLAY_RETENTION_DAYS = 30;

/**
 * The first-frame thumbnail needs only the first few chunks of a visit. The recorder splits large
 * snapshots into chunks of up to 500 KB, so 10 covers a 5 MB first page.
 */
export const REPLAY_THUMBNAIL_MAX_CHUNKS = 10;

function readLimit(name: string, fallback: number): number {
  const value = process.env[name]?.trim();

  if (!value) {
    return fallback;
  }

  const parsed = Number(value);

  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

export interface ReplayVisitLimits {
  maxChunks: number;
  maxBytes: number;
}

export function getReplayVisitLimits(): ReplayVisitLimits {
  return {
    maxChunks: Math.floor(readLimit('REPLAY_MAX_VISIT_CHUNKS', DEFAULT_REPLAY_MAX_VISIT_CHUNKS)),
    maxBytes: Math.floor(readLimit('REPLAY_MAX_VISIT_MB', DEFAULT_REPLAY_MAX_VISIT_MB) * 1_000_000),
  };
}

export function getReplayRetentionDays(): number {
  return readLimit('REPLAY_RETENTION_DAYS', DEFAULT_REPLAY_RETENTION_DAYS);
}

/** True when storing one more chunk of `size` bytes would take the visit past a limit. */
export function isOverReplayVisitLimit(
  usage: { chunks: number; bytes: number },
  size: number,
  { maxChunks, maxBytes }: ReplayVisitLimits,
): boolean {
  return (
    (maxChunks > 0 && usage.chunks >= maxChunks) || (maxBytes > 0 && usage.bytes + size > maxBytes)
  );
}
