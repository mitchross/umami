import { renderHook } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';

const nav: { query: Record<string, any> } = { query: {} };
const useQuery = vi.fn((options: any) => options);

vi.mock('./useNavigation', () => ({
  useNavigation: () => nav,
}));

vi.mock('./useApi', () => ({
  useApi: () => ({ useQuery }),
}));

import { usePagedQuery } from './usePagedQuery';

function setup(query: Record<string, any>) {
  nav.query = query;
  const queryFn = vi.fn();
  renderHook(() => usePagedQuery({ queryKey: ['replays'], queryFn }));
  const options: any = useQuery.mock.lastCall?.[0];
  options.queryFn();

  return { queryKey: options.queryKey, params: queryFn.mock.lastCall?.[0] };
}

beforeEach(() => {
  useQuery.mockClear();
});

test('passes the chosen page size to the API and the query key', () => {
  const { queryKey, params } = setup({ page: '1', pageSize: '50' });

  expect(params).toEqual(expect.objectContaining({ page: '1', pageSize: 50 }));
  expect(queryKey).toContain(50);
});

test('maps All to the paging cap', () => {
  const { params } = setup({ pageSize: 'all' });

  expect(params.pageSize).toBe(10000);
});

test('sends no page size by default or for unknown values', () => {
  expect(setup({}).params).not.toHaveProperty('pageSize');
  expect(setup({ pageSize: '7' }).params).not.toHaveProperty('pageSize');
  expect(setup({ pageSize: 'abc' }).params).not.toHaveProperty('pageSize');
});
