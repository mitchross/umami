import { expect, test, vi } from 'vitest';
import { render, screen } from '@/test/render';
import { DistinctIdLink } from './DistinctIdLink';

const mockUseConfig = vi.fn();

vi.mock('@/components/hooks', () => ({
  useConfig: () => mockUseConfig(),
}));

test('renders nothing when no link URL is configured', () => {
  mockUseConfig.mockReturnValue({});
  render(<DistinctIdLink distinctId="abc" />);

  expect(screen.queryByRole('link')).not.toBeInTheDocument();
});

test('renders nothing without a distinct ID or without the {id} placeholder', () => {
  mockUseConfig.mockReturnValue({ distinctIdLinkUrl: 'https://tool.example/?visitor={id}' });
  render(<DistinctIdLink />);
  expect(screen.queryByRole('link')).not.toBeInTheDocument();

  mockUseConfig.mockReturnValue({ distinctIdLinkUrl: 'https://tool.example/' });
  render(<DistinctIdLink distinctId="abc" />);
  expect(screen.queryByRole('link')).not.toBeInTheDocument();
});

test('links to the configured URL with the encoded distinct ID', () => {
  mockUseConfig.mockReturnValue({
    distinctIdLinkLabel: 'Pit',
    distinctIdLinkUrl: 'https://tool.example/?visitor={id}',
  });
  render(<DistinctIdLink distinctId="a b" />);

  const link = screen.getByRole('link', { name: 'Pit' });
  expect(link).toHaveAttribute('href', 'https://tool.example/?visitor=a%20b');
  expect(link).toHaveAttribute('target', '_blank');
});
