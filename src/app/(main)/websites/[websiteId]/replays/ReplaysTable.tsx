import {
  Button,
  DataColumn,
  DataTable,
  type DataTableProps,
  Icon,
  TableSelectionCheckbox,
} from '@umami/react-zen';
import { Play } from 'lucide-react';
import { useEffect } from 'react';
import { Avatar } from '@/components/common/Avatar';
import { DateDistance } from '@/components/common/DateDistance';
import Link from '@/components/common/Link';
import { SortableLabel } from '@/components/common/SortableLabel';
import { TypeIcon } from '@/components/common/TypeIcon';
import { useFormat, useMessages, useNavigation, useTimezone } from '@/components/hooks';
import { clearReplays, setReplays } from '@/store/replays';
import { ReplayDistinctIds } from './ReplayDistinctIds';
import { ReplayThumbnail } from './ReplayThumbnail';

function formatDuration(ms: number) {
  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${minutes}:${secs.toString().padStart(2, '0')}`;
}

export function ReplaysTable({ websiteId, ...props }: DataTableProps & { websiteId: string }) {
  const { t, labels } = useMessages();
  const { formatValue } = useFormat();
  const { formatTimezoneDate } = useTimezone();
  const { router, updateParams } = useNavigation();

  useEffect(() => {
    setReplays(websiteId, 'replays', props.data || []);

    return () => clearReplays(websiteId, 'replays');
  }, [websiteId, props.data]);

  // Text reads best A to Z; for numbers and dates the largest are the ones worth seeing first.
  const sortable = (key: string, label: string, defaultDirection: 'asc' | 'desc' = 'desc') => (
    <SortableLabel label={label} sortKey={key} defaultDirection={defaultDirection} />
  );

  return (
    <DataTable {...props}>
      {props.selectionMode === 'multiple' && (
        <DataColumn id="select" label={<TableSelectionCheckbox />} width="40px">
          {() => <TableSelectionCheckbox />}
        </DataColumn>
      )}
      <DataColumn id="play" label="" width="80px">
        {(row: any) => (
          <Button variant="quiet" onClick={() => router.push(updateParams({ replay: row.id }))}>
            <Icon>
              <Play />
            </Icon>
          </Button>
        )}
      </DataColumn>
      <DataColumn id="preview" label="" width="150px">
        {(row: any) => (
          <button
            type="button"
            aria-label={t(labels.view)}
            onClick={() => router.push(updateParams({ replay: row.id }))}
            style={{ all: 'unset', cursor: 'pointer' }}
          >
            <ReplayThumbnail websiteId={websiteId} replayId={row.id} startedAt={row.startedAt} />
          </button>
        )}
      </DataColumn>
      <DataColumn id="entryUrl" label={sortable('entryUrl', t(labels.entry), 'asc')} width="260px">
        {(row: any) => (
          <span
            title={row.entryUrl || ''}
            style={{
              fontFamily: 'monospace',
              fontSize: '12px',
              overflowWrap: 'anywhere',
              display: '-webkit-box',
              WebkitLineClamp: 2,
              WebkitBoxOrient: 'vertical',
              overflow: 'hidden',
            }}
          >
            {row.entryUrl || '—'}
          </span>
        )}
      </DataColumn>
      <DataColumn id="pageCount" label={sortable('pageCount', t(labels.pages))} width="70px">
        {(row: any) => row.pageCount ?? 0}
      </DataColumn>
      <DataColumn id="id" label={t(labels.session)} width="100px">
        {(row: any) => (
          <Link href={updateParams({ session: row.sessionId })}>
            <Avatar seed={row.sessionId} size={32} />
          </Link>
        )}
      </DataColumn>
      <DataColumn id="distinctIds" label={t(labels.distinctId)} width="200px">
        {(row: any) => <ReplayDistinctIds distinctIds={row.distinctIds} />}
      </DataColumn>
      <DataColumn id="startedAt" label={sortable('startedAt', t(labels.date))} width="180px">
        {(row: any) => (row.startedAt ? formatTimezoneDate(row.startedAt, 'PP p') : '—')}
      </DataColumn>
      <DataColumn id="duration" label={sortable('duration', t(labels.duration))} width="100px">
        {(row: any) => formatDuration(row.duration || 0)}
      </DataColumn>
      <DataColumn id="eventCount" label={sortable('eventCount', t(labels.actions))} width="80px" />
      <DataColumn id="location" label={sortable('country', t(labels.location), 'asc')}>
        {(row: any) => (
          <TypeIcon type="country" value={row.country}>
            {row.city ? `${row.city}, ` : ''}
            {formatValue(row.country, 'country')}
          </TypeIcon>
        )}
      </DataColumn>
      <DataColumn id="browser" label={sortable('browser', t(labels.browser), 'asc')} width="140px">
        {(row: any) => (
          <TypeIcon type="browser" value={row.browser}>
            {formatValue(row.browser, 'browser')}
          </TypeIcon>
        )}
      </DataColumn>
      <DataColumn id="os" label={sortable('os', t(labels.os), 'asc')} width="140px">
        {(row: any) => (
          <TypeIcon type="os" value={row.os}>
            {formatValue(row.os, 'os')}
          </TypeIcon>
        )}
      </DataColumn>
      <DataColumn id="device" label={sortable('device', t(labels.device), 'asc')} width="140px">
        {(row: any) => (
          <TypeIcon type="device" value={row.device}>
            {formatValue(row.device, 'device')}
          </TypeIcon>
        )}
      </DataColumn>
      <DataColumn id="createdAt" label={sortable('createdAt', t(labels.recorded))} width="160px">
        {(row: any) => <DateDistance date={new Date(row.createdAt)} />}
      </DataColumn>
    </DataTable>
  );
}
