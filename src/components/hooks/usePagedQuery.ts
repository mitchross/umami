import type { UseQueryOptions, UseQueryResult } from '@tanstack/react-query';
import { getPageSizeValue, parsePageSizeOption } from '@/lib/paging';
import type { PageResult } from '@/lib/types';
import { useApi } from './useApi';
import { useNavigation } from './useNavigation';

export function usePagedQuery<TData = any, TError = Error>({
  queryKey,
  queryFn,
  ...options
}: Omit<
  UseQueryOptions<PageResult<TData>, TError, PageResult<TData>, readonly unknown[]>,
  'queryFn' | 'queryKey'
> & {
  queryKey: readonly unknown[];
  queryFn: (params?: object) => Promise<PageResult<TData>> | PageResult<TData>;
}): UseQueryResult<PageResult<TData>, TError> {
  const {
    query: { page, search, orderBy, sortDescending, pageSize: pageSizeParam },
  } = useNavigation();
  const { useQuery } = useApi();
  // Unknown values are dropped so the API never sees them.
  const pageSize = getPageSizeValue(parsePageSizeOption(pageSizeParam));

  return useQuery<PageResult<TData>, TError>({
    queryKey: [...queryKey, page, search, orderBy, sortDescending, pageSize] as const,
    queryFn: () =>
      queryFn({ page, search, orderBy, sortDescending, ...(pageSize ? { pageSize } : {}) }),
    ...options,
  });
}
