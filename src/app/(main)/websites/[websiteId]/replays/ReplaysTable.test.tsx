import { describe, expect, test, vi } from 'vitest';
import { render, screen } from '@/test/render';
import { ReplaysTable } from './ReplaysTable';

const push = vi.fn();

vi.mock('@/components/hooks', () => ({
  useConfig: () => ({
    distinctIdLinkLabel: 'Pit',
    distinctIdLinkUrl: 'https://pit.example/?v={id}',
  }),
  useFormat: () => ({ formatValue: (value: string) => value }),
  useMessages: () => ({
    t: (value: string) => value,
    labels: new Proxy(
      {},
      { get: (_, key) => (key === 'distinctId' ? 'Distinct ID' : String(key)) },
    ),
  }),
  useNavigation: () => ({
    router: { push },
    updateParams: (params: Record<string, string>) => `?${new URLSearchParams(params)}`,
  }),
}));

vi.mock('./ReplayThumbnail', () => ({ ReplayThumbnail: () => null }));
vi.mock('@/components/common/DateDistance', () => ({ DateDistance: () => null }));

const row = {
  id: 'visit-1',
  sessionId: 'session-1',
  entryUrl: 'example.com/',
  createdAt: '2026-01-01T00:00:00Z',
};

describe('ReplaysTable distinct ID column', () => {
  test('shows the distinct ID with its external link', async () => {
    const { user } = render(
      <ReplaysTable websiteId="website-1" data={[{ ...row, distinctIds: ['user 42'] }]} />,
    );

    expect(screen.getByText('Distinct ID')).toBeInTheDocument();
    expect(screen.getByText('user 42')).toBeInTheDocument();

    const link = screen.getByRole('link', { name: 'Pit' });
    expect(link).toHaveAttribute('href', 'https://pit.example/?v=user%2042');

    link.addEventListener('click', e => e.preventDefault());
    await user.click(link);
    expect(push).not.toHaveBeenCalled();
  });

  test('clicking the link does not select the row', async () => {
    const onSelectionChange = vi.fn();
    const { user } = render(
      <ReplaysTable
        websiteId="website-1"
        data={[{ ...row, distinctIds: ['user 42'] }]}
        selectionMode="multiple"
        onSelectionChange={onSelectionChange}
      />,
    );

    const link = screen.getByRole('link', { name: 'Pit' });
    link.addEventListener('click', e => e.preventDefault());
    await user.click(link);
    expect(onSelectionChange).not.toHaveBeenCalled();

    await user.click(screen.getByText('user 42').closest('td') as HTMLElement);
    expect(onSelectionChange).toHaveBeenCalled();
  });

  test('lists linked IDs without a link when there is more than one', () => {
    render(<ReplaysTable websiteId="website-1" data={[{ ...row, distinctIds: ['a', 'b'] }]} />);

    expect(screen.getByText('a, b')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Pit' })).not.toBeInTheDocument();
  });

  test('shows a dash when the session has no distinct ID', () => {
    render(<ReplaysTable websiteId="website-1" data={[{ ...row, distinctIds: [] }]} />);

    expect(screen.queryByRole('link', { name: 'Pit' })).not.toBeInTheDocument();
    expect(screen.getByText('—')).toBeInTheDocument();
  });
});
