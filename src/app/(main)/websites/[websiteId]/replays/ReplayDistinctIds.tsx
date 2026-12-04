import { DistinctIdLink } from '@/components/common/DistinctIdLink';

export function ReplayDistinctIds({ distinctIds }: { distinctIds?: string[] }) {
  if (!distinctIds?.length) {
    return '—';
  }

  return (
    <span>
      <span
        title={distinctIds.join(', ')}
        style={{ fontFamily: 'monospace', fontSize: '12px', overflowWrap: 'anywhere' }}
      >
        {distinctIds.join(', ')}
      </span>
      {/* Same rule as the session profile: link only when the visit has a single ID. */}
      <DistinctIdLink distinctId={distinctIds.length === 1 ? distinctIds[0] : undefined} />
    </span>
  );
}
