import { DEFAULT_PAGE_SIZE, MAX_PAGING_RESULTS } from './constants';

export const PAGE_SIZE_OPTIONS = ['20', '50', '100', 'all'] as const;

export type PageSizeOption = (typeof PAGE_SIZE_OPTIONS)[number];

// 'All' asks for the same 10,000 rows the count queries are capped at.
export const ALL_PAGE_SIZE = MAX_PAGING_RESULTS;

export function parsePageSizeOption(value: unknown): PageSizeOption | undefined {
  return PAGE_SIZE_OPTIONS.find(option => option === value);
}

export function getPageSizeValue(option?: PageSizeOption): number | undefined {
  if (!option) {
    return undefined;
  }

  return option === 'all' ? ALL_PAGE_SIZE : Number(option);
}

export function getPageSizeOption(pageSize: unknown): PageSizeOption {
  const size = Number(pageSize);

  if (size >= ALL_PAGE_SIZE) {
    return 'all';
  }

  return parsePageSizeOption(String(size)) ?? (String(DEFAULT_PAGE_SIZE) as PageSizeOption);
}
